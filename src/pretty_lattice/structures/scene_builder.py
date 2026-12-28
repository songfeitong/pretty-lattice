from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from typing import Literal

from pymatgen.core import Structure

import pretty_lattice.structures.connectivity as connectivity_module
import pretty_lattice.structures.polyhedra as polyhedra_module
from pretty_lattice.structures.neighbors import NeighborAnalysisError
from pretty_lattice.structures.normalization import normalize_structure_for_preview
from pretty_lattice.structures.periodic_images import (
    atom_record_to_spec,
    build_atom_records,
    vector3,
)
from pretty_lattice.structures.preview_limits import (
    DEFAULT_PREVIEW_LIMITS,
    PreviewLimitExceeded,
    PreviewLimits,
    enforce_scene_limits,
    enforce_structure_atom_limit,
)
from pretty_lattice.structures.schema import (
    BondAlgorithm,
    BondCutoffRange,
    CustomBondRecalculationError,
    InvalidBondCutoffOverridesError,
    SceneSpec,
    bond_algorithm_label,
    classify_structure_size,
    default_bond_algorithm_for_atom_count,
    normalize_bond_algorithm,
)
from pretty_lattice.structures.summary import (
    DEFAULT_SYMPREC,
    build_structure_summary,
    has_valid_3d_periodic_cell,
)
from pretty_lattice.structures.warning_policy import suppress_third_party_structure_warnings

ConnectivityMode = Literal["auto", "always", "never"]

# Only catch expected third-party numerical/geometry/analysis errors (including
# NeighborAnalysisError from the pymatgen analyzer boundary, QhullError < RuntimeError,
# and LinAlgError < ValueError); let internal bugs such as KeyError or TypeError surface loudly.
_ANALYSIS_FAILURE_ERRORS = (NeighborAnalysisError, ValueError, RuntimeError, ArithmeticError)


@dataclass(frozen=True)
class SceneBuildOptions:
    bond_algorithm: str | None = None
    bond_cutoff_overrides: Mapping[str, BondCutoffRange] | None = None
    connectivity: ConnectivityMode = "auto"
    include_polyhedra: bool = True
    limits: PreviewLimits | None = DEFAULT_PREVIEW_LIMITS
    symprec: float = DEFAULT_SYMPREC


def build_scene_response(
    structure: Structure,
    *,
    options: SceneBuildOptions | None = None,
    bond_algorithm: str | None = None,
    bond_cutoff_overrides: Mapping[str, BondCutoffRange] | None = None,
    include_connectivity: bool | None = None,
) -> SceneSpec:
    return build_scene_spec(
        structure,
        options=options,
        bond_algorithm=bond_algorithm,
        bond_cutoff_overrides=bond_cutoff_overrides,
        include_connectivity=include_connectivity,
    )


def build_scene_spec(
    structure: Structure,
    *,
    options: SceneBuildOptions | None = None,
    bond_algorithm: str | None = None,
    bond_cutoff_overrides: Mapping[str, BondCutoffRange] | None = None,
    include_connectivity: bool | None = None,
) -> SceneSpec:
    resolved_options = _resolve_scene_build_options(
        options=options,
        bond_algorithm=bond_algorithm,
        bond_cutoff_overrides=bond_cutoff_overrides,
        include_connectivity=include_connectivity,
    )
    with suppress_third_party_structure_warnings():
        return _build_scene_spec(structure, options=resolved_options)


def _resolve_scene_build_options(
    *,
    options: SceneBuildOptions | None,
    bond_algorithm: str | None,
    bond_cutoff_overrides: Mapping[str, BondCutoffRange] | None,
    include_connectivity: bool | None,
) -> SceneBuildOptions:
    if options is not None:
        if (
            bond_algorithm is not None
            or bond_cutoff_overrides is not None
            or include_connectivity is not None
        ):
            raise ValueError(
                "Pass either 'options' or individual scene keyword arguments, not both."
            )
        return options

    connectivity: ConnectivityMode
    if include_connectivity is True:
        connectivity = "always"
    elif include_connectivity is False:
        connectivity = "never"
    else:
        connectivity = "auto"

    return SceneBuildOptions(
        bond_algorithm=bond_algorithm,
        bond_cutoff_overrides=bond_cutoff_overrides,
        connectivity=connectivity,
    )


def _build_scene_spec(
    structure: Structure,
    *,
    options: SceneBuildOptions,
) -> SceneSpec:
    limits = options.limits
    enforce_structure_atom_limit(len(structure), limits=limits)
    structure = normalize_structure_for_preview(structure)
    normalized_bond_algorithm = normalize_bond_algorithm(options.bond_algorithm)
    selected_bond_algorithm = normalized_bond_algorithm or default_bond_algorithm_for_atom_count(
        len(structure)
    )
    connectivity_deferred = options.connectivity == "never" or (
        options.connectivity == "auto" and classify_structure_size(len(structure)) == "large"
    )
    cell_vectors = [vector3(vector) for vector in structure.lattice.matrix]
    can_generate_periodic_images = has_valid_3d_periodic_cell(structure)
    atom_data = build_atom_records(
        structure,
        can_generate_periodic_images=can_generate_periodic_images,
        limits=limits,
    )

    bonds = []
    bond_families = []
    polyhedra = []
    warnings = []
    if options.bond_cutoff_overrides:
        bond_failure_context = "Custom bonding recalculation"
    elif options.connectivity == "always":
        bond_failure_context = "Connectivity calculation"
    else:
        bond_failure_context = None

    if can_generate_periodic_images and not connectivity_deferred:
        boundary_source_keys = [
            key for key, atom in atom_data.atom_records.items() if "boundary" in atom.image_reasons
        ]
        try:
            connectivity = connectivity_module.build_connectivity(
                atom_records=atom_data.atom_records,
                bond_algorithm=selected_bond_algorithm,
                canonical_source_keys=atom_data.canonical_source_keys,
                boundary_source_keys=boundary_source_keys,
                sites=atom_data.sites,
                structure=structure,
                cutoff_overrides=options.bond_cutoff_overrides,
                limits=limits,
            )
        except (PreviewLimitExceeded, InvalidBondCutoffOverridesError):
            raise
        except _ANALYSIS_FAILURE_ERRORS as exc:
            warnings.append(
                _analysis_failure(
                    code="bond-analysis-failed",
                    analysis="Bond analysis",
                    bond_algorithm=selected_bond_algorithm,
                    exc=exc,
                    fatal_context=bond_failure_context,
                )
            )
        else:
            atom_index_by_key = {
                key: index for index, key in enumerate(atom_data.atom_records.keys())
            }
            try:
                bonds = connectivity_module.build_bonds(
                    atom_index_by_key=atom_index_by_key,
                    atom_records=atom_data.atom_records,
                    cell_vectors=cell_vectors,
                    connectivity=connectivity,
                )
                bond_families = connectivity_module.build_bond_families(
                    connectivity,
                    bonds,
                )
            except PreviewLimitExceeded:
                raise
            except _ANALYSIS_FAILURE_ERRORS as exc:
                warnings.append(
                    _analysis_failure(
                        code="bond-analysis-failed",
                        analysis="Bond analysis",
                        bond_algorithm=selected_bond_algorithm,
                        exc=exc,
                        fatal_context=bond_failure_context,
                    )
                )

            if options.include_polyhedra:
                try:
                    polyhedra = polyhedra_module.build_polyhedra(
                        atom_index_by_key=atom_index_by_key,
                        atom_records=atom_data.atom_records,
                        cell_vectors=cell_vectors,
                        connectivity=connectivity,
                        structure=structure,
                        limits=limits,
                    )
                except PreviewLimitExceeded:
                    raise
                except _ANALYSIS_FAILURE_ERRORS as exc:
                    warnings.append(
                        _analysis_failure(
                            code="polyhedra-analysis-failed",
                            analysis="Polyhedra analysis",
                            bond_algorithm=selected_bond_algorithm,
                            exc=exc,
                            fatal_context=None,
                        )
                    )

    enforce_scene_limits(
        atom_count=len(atom_data.atom_records),
        bond_count=len(bonds),
        polyhedron_count=len(polyhedra),
        limits=limits,
    )
    scene: SceneSpec = {
        "cell": {"vectors": cell_vectors},
        "atoms": [
            atom_record_to_spec(atom, cell_vectors) for atom in atom_data.atom_records.values()
        ],
        "bonds": bonds,
        "bondFamilies": bond_families,
        "polyhedra": polyhedra,
        "summary": build_structure_summary(structure, symprec=options.symprec),
        "connectivity": "deferred" if connectivity_deferred else "ready",
        "bondAlgorithm": selected_bond_algorithm,
    }
    if warnings:
        scene["warnings"] = warnings

    return scene


def _analysis_failure(
    *,
    code: str,
    analysis: str,
    bond_algorithm: BondAlgorithm,
    exc: Exception,
    fatal_context: str | None,
) -> dict[str, str]:
    message = f"{analysis} with {bond_algorithm_label(bond_algorithm)} failed: {exc}"
    if fatal_context is not None:
        raise CustomBondRecalculationError(f"{fatal_context} failed: {message}") from exc
    return {
        "code": code,
        "message": message,
    }
