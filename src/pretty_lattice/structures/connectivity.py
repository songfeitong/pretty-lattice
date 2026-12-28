from __future__ import annotations

import math
from collections.abc import Mapping
from dataclasses import dataclass, field

from pymatgen.core import Structure

from pretty_lattice.structures.contract import BOND_FAMILY_KEY_SEPARATOR
from pretty_lattice.structures.neighbors import (
    NeighborRecord,
    bounded_search_structure,
    cutoff_override_neighbor_records_by_site,
    enforce_neighbor_search_cost,
    neighbor_analyzer_for_bond_algorithm,
    neighbor_analyzer_search_radius,
    neighbor_records_for_site,
    vesta_neighbor_records_by_site,
)
from pretty_lattice.structures.periodic_images import (
    CANONICAL_IMAGE_OFFSET,
    AtomKey,
    AtomRecord,
    SceneSite,
    add_image_offsets,
    atom_record_cartesian_position,
    ensure_atom_record,
    subtract_image_offsets,
)
from pretty_lattice.structures.preview_limits import (
    DEFAULT_PREVIEW_LIMITS,
    PreviewLimits,
    enforce_scene_bond_limit,
)
from pretty_lattice.structures.schema import (
    BondAlgorithm,
    BondCutoffRange,
    BondFamilySpec,
    BondSpec,
    InvalidBondCutoffOverridesError,
    VisibilityDependency,
)
from pretty_lattice.structures.visibility import (
    combined_visibility_dependency_groups,
    minimal_visibility_dependency_groups,
    ordered_visibility_dependencies,
    ordered_visibility_dependency_groups,
)


@dataclass
class BondRecord:
    start_atom_key: AtomKey
    end_atom_key: AtomKey
    visibility_dependencies: set[VisibilityDependency] = field(default_factory=set)
    visibility_dependency_groups: list[frozenset[VisibilityDependency]] = field(
        default_factory=list
    )


@dataclass(frozen=True)
class ConnectivityResult:
    bonds: list[BondRecord]
    connections_by_source: dict[AtomKey, list[AtomKey]]
    element_order: dict[str, int] = field(default_factory=dict)
    family_elements: dict[str, tuple[str, str]] = field(default_factory=dict)
    family_order: list[str] = field(default_factory=list)


def build_connectivity(
    *,
    atom_records: dict[AtomKey, AtomRecord],
    bond_algorithm: BondAlgorithm,
    canonical_source_keys: list[AtomKey],
    boundary_source_keys: list[AtomKey],
    sites: list[SceneSite],
    structure: Structure,
    cutoff_overrides: Mapping[str, BondCutoffRange] | None = None,
    limits: PreviewLimits | None = DEFAULT_PREVIEW_LIMITS,
) -> ConnectivityResult:
    element_order = _element_order_for_sites(sites)
    normalized_cutoff_overrides, override_family_elements = _normalize_cutoff_overrides(
        cutoff_overrides or {},
        element_order=element_order,
    )
    base_neighbors_by_site = _base_neighbor_records_by_site(
        structure=structure,
        sites=sites,
        bond_algorithm=bond_algorithm,
        limits=limits,
    )

    if normalized_cutoff_overrides:
        base_family_keys = _base_family_keys_for_neighbors(
            base_neighbors_by_site=base_neighbors_by_site,
            sites=sites,
            element_order=element_order,
        )
        new_family_keys = normalized_cutoff_overrides.keys() - base_family_keys
        if new_family_keys:
            family_key = sorted(new_family_keys)[0]
            raise InvalidBondCutoffOverridesError(
                f"Bond family '{family_key}' does not exist in the base connectivity."
            )
        override_neighbors_by_site = cutoff_override_neighbor_records_by_site(
            structure,
            sites=sites,
            cutoff_overrides=normalized_cutoff_overrides,
            element_order=element_order,
            limits=limits,
        )
    else:
        override_neighbors_by_site = [[] for _ in structure]

    source_keys = [*canonical_source_keys, *boundary_source_keys]
    bond_records: dict[tuple[AtomKey, AtomKey], BondRecord] = {}
    connections_by_source: dict[AtomKey, list[AtomKey]] = {
        source_key: [] for source_key in source_keys
    }
    family_elements = dict(override_family_elements)

    for source_site_index, source_image_offset in source_keys:
        source_key = (source_site_index, source_image_offset)
        source_site = sites[source_site_index]
        source_is_boundary_image = source_image_offset != CANONICAL_IMAGE_OFFSET

        neighbor_records = base_neighbors_by_site[source_site_index]
        effective_neighbor_records = (
            _effective_neighbor_records(
                base_neighbors=neighbor_records,
                override_neighbors=override_neighbors_by_site[source_site_index],
                source_site=source_site,
                sites=sites,
                cutoff_overrides=normalized_cutoff_overrides,
                element_order=element_order,
            )
            if normalized_cutoff_overrides
            else neighbor_records
        )

        seen_target_keys: set[AtomKey] = set()
        source_connections = connections_by_source[source_key]
        source_atom = atom_records[source_key]
        for neighbor in effective_neighbor_records:
            target_site_index = neighbor.site_index
            target_site = sites[target_site_index]
            target_image_offset = add_image_offsets(
                add_image_offsets(
                    source_image_offset,
                    neighbor.image,
                ),
                subtract_image_offsets(
                    target_site.canonical_image_offset,
                    source_site.canonical_image_offset,
                ),
            )
            target_key = (target_site_index, target_image_offset)
            if target_key == source_key or target_key in seen_target_keys:
                continue
            seen_target_keys.add(target_key)

            family_key, family_pair = bond_family_for_elements(
                source_site.element_symbol,
                target_site.element_symbol,
                element_order=element_order,
            )
            family_elements[family_key] = family_pair

            if target_image_offset != CANONICAL_IMAGE_OFFSET:
                visibility_dependencies: tuple[VisibilityDependency, ...] = (
                    ("boundaryAtoms", "oneHopBondedAtoms")
                    if source_is_boundary_image
                    else ("oneHopBondedAtoms",)
                )
                ensure_atom_record(
                    atom_records,
                    image_offset=target_image_offset,
                    image_reasons=("bonded",),
                    site=target_site,
                    visibility_dependencies=visibility_dependencies,
                    limits=limits,
                )

            source_connections.append(target_key)

            endpoint_key = (
                (source_key, target_key) if source_key <= target_key else (target_key, source_key)
            )
            bond_record = bond_records.get(endpoint_key)
            if bond_record is None:
                if limits is not None and len(bond_records) >= limits.max_scene_bonds:
                    enforce_scene_bond_limit(limits.max_scene_bonds + 1, limits=limits)
                bond_record = BondRecord(
                    start_atom_key=source_key,
                    end_atom_key=target_key,
                )
                bond_records[endpoint_key] = bond_record

            target_atom = atom_records[target_key]
            for dependency_group in combined_visibility_dependency_groups(
                source_atom.visibility_dependency_groups,
                target_atom.visibility_dependency_groups,
            ):
                _merge_bond_visibility_dependency_group(bond_record, dependency_group)

    return ConnectivityResult(
        bonds=list(bond_records.values()),
        connections_by_source=connections_by_source,
        element_order=element_order,
        family_elements=family_elements,
        family_order=sorted(
            family_elements,
            key=lambda key: _family_sort_key(family_elements[key], element_order),
        ),
    )


def build_bonds(
    *,
    atom_index_by_key: dict[AtomKey, int],
    atom_records: dict[AtomKey, AtomRecord],
    cell_vectors: list[list[float]],
    connectivity: ConnectivityResult,
) -> list[BondSpec]:
    positions_by_key = {
        key: atom_record_cartesian_position(atom, cell_vectors)
        for key, atom in atom_records.items()
    }
    bonds: list[BondSpec] = []
    for bond in connectivity.bonds:
        start_atom = atom_records.get(bond.start_atom_key)
        end_atom = atom_records.get(bond.end_atom_key)
        if start_atom is None or end_atom is None:
            continue
        start_atom, end_atom = _canonical_bond_endpoints(
            start_atom,
            end_atom,
            element_order=connectivity.element_order,
        )
        start_key = (start_atom.site.index, start_atom.image_offset)
        end_key = (end_atom.site.index, end_atom.image_offset)
        start_atom_index = atom_index_by_key.get(start_key)
        end_atom_index = atom_index_by_key.get(end_key)
        if start_atom_index is None or end_atom_index is None:
            continue

        start_offset = start_atom.image_offset
        end_offset = end_atom.image_offset
        relative_offset = subtract_image_offsets(end_offset, start_offset)
        family_key, _family_pair = bond_family_for_elements(
            start_atom.site.element_symbol,
            end_atom.site.element_symbol,
            element_order=connectivity.element_order,
        )
        length = math.dist(positions_by_key[start_key], positions_by_key[end_key])

        bonds.append(
            {
                "id": bond_instance_id(start_atom, end_atom),
                "relationId": bond_relation_id(
                    start_atom.site.site_id,
                    end_atom.site.site_id,
                    relative_offset,
                ),
                "familyKey": family_key,
                "startSiteId": start_atom.site.site_id,
                "startImageOffset": list(start_offset),
                "endSiteId": end_atom.site.site_id,
                "endImageOffset": list(end_offset),
                "relativeImageOffset": list(relative_offset),
                "length": length,
                "startAtomIndex": start_atom_index,
                "endAtomIndex": end_atom_index,
                "visibilityDependencies": ordered_visibility_dependencies(
                    bond.visibility_dependencies
                ),
                "visibilityDependencyGroups": ordered_visibility_dependency_groups(
                    bond.visibility_dependency_groups
                ),
            }
        )

    return bonds


def build_bond_families(
    connectivity: ConnectivityResult,
    bonds: list[BondSpec],
) -> list[BondFamilySpec]:
    lengths_by_family: dict[str, list[float]] = {
        family_key: [] for family_key in connectivity.family_order
    }
    for bond in bonds:
        lengths_by_family.setdefault(bond["familyKey"], []).append(bond["length"])

    return [
        {
            "key": family_key,
            "elements": list(connectivity.family_elements[family_key]),
            "minLength": min(lengths) if lengths else None,
            "maxLength": max(lengths) if lengths else None,
        }
        for family_key in connectivity.family_order
        for lengths in [lengths_by_family.get(family_key, [])]
    ]


def bond_family_for_elements(
    left: str,
    right: str,
    *,
    element_order: Mapping[str, int],
) -> tuple[str, tuple[str, str]]:
    pair = tuple(
        sorted(
            (left, right),
            key=lambda element: (element_order.get(element, len(element_order)), element),
        )
    )
    family_pair = (pair[0], pair[1])
    return f"{family_pair[0]}{BOND_FAMILY_KEY_SEPARATOR}{family_pair[1]}", family_pair


def bond_instance_id(start_atom: AtomRecord, end_atom: AtomRecord) -> str:
    return "bond:" + "--".join(
        (
            _atom_endpoint_id(start_atom.site.site_id, start_atom.image_offset),
            _atom_endpoint_id(end_atom.site.site_id, end_atom.image_offset),
        )
    )


def bond_relation_id(
    start_site_id: str,
    end_site_id: str,
    relative_offset: tuple[int, int, int],
) -> str:
    return (
        f"bond-relation:{start_site_id}--{end_site_id}@"
        f"{relative_offset[0]},{relative_offset[1]},{relative_offset[2]}"
    )


def _base_neighbor_records_by_site(
    *,
    structure: Structure,
    sites: list[SceneSite],
    bond_algorithm: BondAlgorithm,
    limits: PreviewLimits | None,
) -> list[list[NeighborRecord]]:
    neighbor_analyzer = neighbor_analyzer_for_bond_algorithm(bond_algorithm)
    if neighbor_analyzer is None:
        return vesta_neighbor_records_by_site(structure, sites=sites, limits=limits)

    initial_radius = neighbor_analyzer_search_radius(neighbor_analyzer)
    enforce_neighbor_search_cost(
        structure,
        initial_radius,
        custom_cutoffs=False,
        limits=limits,
    )
    guarded_structure = bounded_search_structure(
        structure,
        initial_radius=initial_radius,
        limits=limits,
    )
    return [
        neighbor_records_for_site(
            neighbor_analyzer=neighbor_analyzer,
            site_index=site_index,
            structure=guarded_structure,
        )
        for site_index in range(len(structure))
    ]


def _base_family_keys_for_neighbors(
    *,
    base_neighbors_by_site: list[list[NeighborRecord]],
    sites: list[SceneSite],
    element_order: Mapping[str, int],
) -> set[str]:
    base_family_keys: set[str] = set()
    for source_site_index, neighbor_records in enumerate(base_neighbors_by_site):
        source_element = sites[source_site_index].element_symbol
        for base_neighbor in neighbor_records:
            base_family_key, _ = bond_family_for_elements(
                source_element,
                sites[base_neighbor.site_index].element_symbol,
                element_order=element_order,
            )
            base_family_keys.add(base_family_key)
    return base_family_keys


def _atom_endpoint_id(site_id: str, image_offset: tuple[int, int, int]) -> str:
    return f"{site_id}@{image_offset[0]},{image_offset[1]},{image_offset[2]}"


def _canonical_bond_endpoints(
    start_atom: AtomRecord,
    end_atom: AtomRecord,
    *,
    element_order: Mapping[str, int],
) -> tuple[AtomRecord, AtomRecord]:
    def endpoint_key(atom: AtomRecord) -> tuple[int, int, tuple[int, int, int]]:
        return (
            element_order[atom.site.element_symbol],
            atom.site.index,
            atom.image_offset,
        )

    if endpoint_key(start_atom) <= endpoint_key(end_atom):
        return start_atom, end_atom
    return end_atom, start_atom


def _effective_neighbor_records(
    *,
    base_neighbors: list[NeighborRecord],
    override_neighbors: list[NeighborRecord],
    source_site: SceneSite,
    sites: list[SceneSite],
    cutoff_overrides: Mapping[str, BondCutoffRange],
    element_order: Mapping[str, int],
) -> list[NeighborRecord]:
    inherited = [
        neighbor
        for neighbor in base_neighbors
        if bond_family_for_elements(
            source_site.element_symbol,
            sites[neighbor.site_index].element_symbol,
            element_order=element_order,
        )[0]
        not in cutoff_overrides
    ]
    return [*inherited, *override_neighbors]


def _normalize_cutoff_overrides(
    cutoff_overrides: Mapping[str, BondCutoffRange],
    *,
    element_order: Mapping[str, int],
) -> tuple[dict[str, BondCutoffRange], dict[str, tuple[str, str]]]:
    normalized: dict[str, BondCutoffRange] = {}
    family_elements: dict[str, tuple[str, str]] = {}
    for supplied_key, cutoff_range in cutoff_overrides.items():
        elements = supplied_key.split(BOND_FAMILY_KEY_SEPARATOR)
        if len(elements) != 2 or any(element not in element_order for element in elements):
            raise InvalidBondCutoffOverridesError(f"Unknown bond family '{supplied_key}'.")
        family_key, family_pair = bond_family_for_elements(
            elements[0],
            elements[1],
            element_order=element_order,
        )
        try:
            minimum = float(cutoff_range["min"])
            maximum = float(cutoff_range["max"])
        except (TypeError, ValueError, OverflowError) as exc:
            raise InvalidBondCutoffOverridesError(
                f"Bond cutoff for '{supplied_key}' must satisfy 0 <= min < max."
            ) from exc
        if (
            not math.isfinite(minimum)
            or not math.isfinite(maximum)
            or minimum < 0
            or maximum <= minimum
        ):
            raise InvalidBondCutoffOverridesError(
                f"Bond cutoff for '{supplied_key}' must satisfy 0 <= min < max."
            )
        normalized[family_key] = {"min": minimum, "max": maximum}
        family_elements[family_key] = family_pair
    return normalized, family_elements


def _element_order_for_sites(sites: list[SceneSite]) -> dict[str, int]:
    order: dict[str, int] = {}
    for site in sorted(sites, key=lambda candidate: candidate.index):
        order.setdefault(site.element_symbol, len(order))
    return order


def _family_sort_key(
    family: tuple[str, str],
    element_order: Mapping[str, int],
) -> tuple[int, int, str, str]:
    return (
        element_order.get(family[0], len(element_order)),
        element_order.get(family[1], len(element_order)),
        family[0],
        family[1],
    )


def _merge_bond_visibility_dependency_group(
    record: BondRecord,
    dependency_group: frozenset[VisibilityDependency],
) -> None:
    if not dependency_group:
        return

    record.visibility_dependency_groups = minimal_visibility_dependency_groups(
        [*record.visibility_dependency_groups, dependency_group]
    )
    record.visibility_dependencies = set().union(*record.visibility_dependency_groups)
