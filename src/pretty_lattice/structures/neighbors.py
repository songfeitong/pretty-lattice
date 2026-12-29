from __future__ import annotations

import math
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from itertools import chain, product
from types import MappingProxyType

import numpy as np
from pymatgen.core import Structure
from pymatgen.core.local_env import CrystalNN, CutOffDictNN, MinimumDistanceNN

from pretty_lattice.structures.contract import BOND_FAMILY_KEY_SEPARATOR
from pretty_lattice.structures.periodic_images import (
    CANONICAL_IMAGE_OFFSET,
    SceneSite,
    normalize_image_offset,
    site_element_symbol,
)
from pretty_lattice.structures.preview_limits import (
    DEFAULT_PREVIEW_LIMITS,
    PreviewLimitExceeded,
    PreviewLimits,
    enforce_bond_search_cost,
)
from pretty_lattice.structures.schema import (
    BondAlgorithm,
    BondCutoffRange,
    UnsupportedBondAlgorithmError,
)

# Cap subcell divisions per axis so encoded 3D bin indices always fit in signed int64.
_MAX_SUBCELLS_PER_AXIS = 1_000_000
_SQRT_3 = math.sqrt(3.0)
BOND_CUTOFF_TOLERANCE = 1e-10

# Pymatgen neighbor analyzers (e.g. CrystalNN) can raise AttributeError on disordered sites
# or TypeError on elements without radii (e.g. Og); convert those at the third-party boundary.
_PYMATGEN_ANALYZER_INCOMPATIBILITY_ERRORS = (
    ValueError,
    RuntimeError,
    ArithmeticError,
    AttributeError,
    TypeError,
    LookupError,
)


class NeighborAnalysisError(RuntimeError):
    """Raised when a third-party neighbor analyzer cannot analyze a structure."""


class _BoundedSearchStructure:
    """Lightweight Structure proxy enforcing bond-search cost limits on expanded radii."""

    def __init__(
        self,
        structure: Structure,
        *,
        limits: PreviewLimits,
        initial_checked_radius: float,
    ) -> None:
        self._structure = structure
        self._limits = limits
        self._checked_radius = initial_checked_radius
        self._cumulative_candidates = 0

    @property
    def __class__(self) -> type[Structure]:
        return self._structure.__class__

    def __len__(self) -> int:
        return len(self._structure)

    def __iter__(self):
        return iter(self._structure)

    def __getitem__(self, index):
        return self._structure[index]

    def __getattr__(self, name: str):
        return getattr(self._structure, name)

    def _enforce_radius(self, radius: float) -> None:
        numeric_radius = float(radius)
        if numeric_radius > self._checked_radius:
            enforce_neighbor_search_cost(
                self._structure,
                numeric_radius,
                custom_cutoffs=False,
                limits=self._limits,
            )
            self._checked_radius = numeric_radius

    def _record_candidates(self, count: int) -> None:
        self._cumulative_candidates += max(0, count)
        enforce_bond_search_cost(
            self._cumulative_candidates,
            custom_cutoffs=False,
            limits=self._limits,
        )

    def get_sites_in_sphere(self, pt, r: float, *args, **kwargs):
        self._enforce_radius(r)
        sites = self._structure.get_sites_in_sphere(pt, r, *args, **kwargs)
        # Exclude the center site itself when counting neighbor candidates.
        self._record_candidates(len(sites) - 1)
        return sites

    def get_neighbors(self, site, r: float, *args, **kwargs):
        self._enforce_radius(r)
        neighbors = self._structure.get_neighbors(site, r, *args, **kwargs)
        self._record_candidates(len(neighbors))
        return neighbors

    def get_all_neighbors(self, r: float, *args, **kwargs):
        self._enforce_radius(r)
        neighbors = self._structure.get_all_neighbors(r, *args, **kwargs)
        self._record_candidates(sum(len(site_neighbors) for site_neighbors in neighbors))
        return neighbors

    def get_neighbor_list(self, r: float, *args, **kwargs):
        self._enforce_radius(r)
        neighbor_list = self._structure.get_neighbor_list(r, *args, **kwargs)
        self._record_candidates(len(neighbor_list[0]))
        return neighbor_list


def bounded_search_structure(
    structure: Structure,
    *,
    initial_radius: float,
    limits: PreviewLimits | None = DEFAULT_PREVIEW_LIMITS,
) -> Structure:
    if limits is None or type(structure) is _BoundedSearchStructure:
        return structure
    return _BoundedSearchStructure(  # type: ignore[return-value]
        structure,
        limits=limits,
        initial_checked_radius=initial_radius,
    )


@dataclass(frozen=True, slots=True)
class NeighborRecord:
    site_index: int
    image: tuple[int, int, int]


@dataclass(frozen=True)
class _CutoffConfig:
    max_distance: float
    symbol_codes: Mapping[str, int]
    unknown_symbol_code: int
    cutoff_matrix: np.ndarray


def _load_vesta_cutoff_config() -> _CutoffConfig:
    analyzer = CutOffDictNN.from_preset("vesta_2019")
    symbols = sorted(
        set(analyzer._lookup_dict).union(
            symbol
            for cutoffs_by_symbol in analyzer._lookup_dict.values()
            for symbol in cutoffs_by_symbol
        )
    )
    symbol_codes = MappingProxyType({symbol: index for index, symbol in enumerate(symbols)})
    unknown_symbol_code = len(symbols)
    values = np.zeros((len(symbols) + 1, len(symbols) + 1), dtype=float)
    for source_symbol, cutoffs_by_symbol in analyzer._lookup_dict.items():
        source_code = symbol_codes[source_symbol]
        for target_symbol, cutoff in cutoffs_by_symbol.items():
            values[source_code, symbol_codes[target_symbol]] = cutoff

    immutable_values = np.frombuffer(values.tobytes(), dtype=values.dtype).reshape(values.shape)
    return _CutoffConfig(
        max_distance=float(analyzer._max_dist),
        symbol_codes=symbol_codes,
        unknown_symbol_code=unknown_symbol_code,
        cutoff_matrix=immutable_values,
    )


_VESTA_CUTOFF_CONFIG = _load_vesta_cutoff_config()
type NeighborAnalyzer = CrystalNN | MinimumDistanceNN


def neighbor_analyzer_for_bond_algorithm(
    bond_algorithm: BondAlgorithm,
) -> NeighborAnalyzer | None:
    if bond_algorithm == "crystal-nn":
        return CrystalNN()
    if bond_algorithm == "minimum-distance":
        return MinimumDistanceNN()
    if bond_algorithm == "cut-off-dict":
        return None

    raise UnsupportedBondAlgorithmError(f"Unsupported bond algorithm '{bond_algorithm}'.")


def neighbor_analyzer_search_radius(neighbor_analyzer: NeighborAnalyzer) -> float:
    if isinstance(neighbor_analyzer, CrystalNN):
        return float(neighbor_analyzer.search_cutoff)
    return float(neighbor_analyzer.cutoff)


def base_neighbor_records_by_site(
    *,
    structure: Structure,
    sites: Sequence[SceneSite] | None = None,
    bond_algorithm: BondAlgorithm,
    limits: PreviewLimits | None = DEFAULT_PREVIEW_LIMITS,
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


def neighbor_records_for_site(
    *,
    neighbor_analyzer: NeighborAnalyzer,
    site_index: int,
    structure: Structure,
    limits: PreviewLimits | None = None,
) -> list[NeighborRecord]:
    guarded_structure = (
        bounded_search_structure(structure, initial_radius=0.0, limits=limits)
        if limits is not None
        else structure
    )
    try:
        nn_info = neighbor_analyzer.get_nn_info(guarded_structure, site_index)
    except PreviewLimitExceeded:
        raise
    except _PYMATGEN_ANALYZER_INCOMPATIBILITY_ERRORS as exc:
        raise NeighborAnalysisError(str(exc)) from exc

    return [
        NeighborRecord(
            site_index=int(neighbor["site_index"]),
            image=normalize_image_offset(neighbor.get("image", CANONICAL_IMAGE_OFFSET)),
        )
        for neighbor in nn_info
    ]


def vesta_neighbor_records_by_site(
    structure: Structure,
    *,
    sites: Sequence[SceneSite] | None = None,
    limits: PreviewLimits | None = DEFAULT_PREVIEW_LIMITS,
) -> list[list[NeighborRecord]]:
    center_indices, target_indices, images, distances = bounded_neighbor_list(
        structure,
        _VESTA_CUTOFF_CONFIG.max_distance,
        custom_cutoffs=False,
        limits=limits,
    )
    if sites is not None:
        site_symbols = (site.element_symbol for site in sites)
    else:
        site_symbols = (site_element_symbol(site) for site in structure)

    site_codes = np.fromiter(
        (
            _VESTA_CUTOFF_CONFIG.symbol_codes.get(
                symbol,
                _VESTA_CUTOFF_CONFIG.unknown_symbol_code,
            )
            for symbol in site_symbols
        ),
        dtype=np.intp,
        count=len(structure),
    )
    accepted = (
        distances
        < _VESTA_CUTOFF_CONFIG.cutoff_matrix[site_codes[center_indices], site_codes[target_indices]]
    )
    accepted_images = np.rint(images[accepted]).astype(np.int64)

    neighbors_by_site: list[list[NeighborRecord]] = [[] for _ in structure]
    for center_index, target_index, image in zip(
        center_indices[accepted],
        target_indices[accepted],
        accepted_images,
        strict=True,
    ):
        neighbors_by_site[int(center_index)].append(
            NeighborRecord(
                site_index=int(target_index),
                image=(int(image[0]), int(image[1]), int(image[2])),
            )
        )
    return neighbors_by_site


def cutoff_override_neighbor_records_by_site(
    structure: Structure,
    *,
    sites: Sequence[SceneSite],
    cutoff_overrides: Mapping[str, BondCutoffRange],
    element_order: Mapping[str, int],
    limits: PreviewLimits | None = DEFAULT_PREVIEW_LIMITS,
) -> list[list[NeighborRecord]]:
    max_distance = max(cutoff_range["max"] for cutoff_range in cutoff_overrides.values())
    query_distance = max_distance + BOND_CUTOFF_TOLERANCE
    center_indices, target_indices, images, distances = bounded_neighbor_list(
        structure,
        query_distance,
        custom_cutoffs=True,
        limits=limits,
    )
    accepted_images = np.rint(images).astype(np.int64)
    neighbors_by_site: list[list[NeighborRecord]] = [[] for _ in structure]

    for center_index, target_index, image, distance in zip(
        center_indices,
        target_indices,
        accepted_images,
        distances,
        strict=True,
    ):
        left = sites[int(center_index)].element_symbol
        right = sites[int(target_index)].element_symbol
        family_key = _ordered_family_key(left, right, element_order=element_order)
        cutoff_range = cutoff_overrides.get(family_key)
        numeric_distance = float(distance)
        if (
            cutoff_range is None
            or numeric_distance < cutoff_range["min"] - BOND_CUTOFF_TOLERANCE
            or numeric_distance > cutoff_range["max"] + BOND_CUTOFF_TOLERANCE
        ):
            continue
        neighbors_by_site[int(center_index)].append(
            NeighborRecord(
                site_index=int(target_index),
                image=(int(image[0]), int(image[1]), int(image[2])),
            )
        )

    return neighbors_by_site


def bounded_neighbor_list(
    structure: Structure,
    max_distance: float,
    *,
    custom_cutoffs: bool = False,
    limits: PreviewLimits | None = DEFAULT_PREVIEW_LIMITS,
) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    enforce_neighbor_search_cost(
        structure,
        max_distance,
        custom_cutoffs=custom_cutoffs,
        limits=limits,
    )
    neighbor_list = structure.get_neighbor_list(max_distance)
    enforce_bond_search_cost(
        len(neighbor_list[0]),
        custom_cutoffs=custom_cutoffs,
        limits=limits,
    )
    return neighbor_list


def enforce_neighbor_search_cost(
    structure: Structure,
    max_distance: float,
    *,
    custom_cutoffs: bool = False,
    limits: PreviewLimits | None = DEFAULT_PREVIEW_LIMITS,
) -> None:
    if limits is None:
        return

    atom_count = len(structure)
    if atom_count == 0 or max_distance <= 0.0:
        return

    search_distance = max_distance + 1e-8
    reciprocal_lengths = tuple(
        float(value) for value in structure.lattice.reciprocal_lattice_crystallographic.abc
    )
    max_images = tuple(
        math.ceil(search_distance * reciprocal_length)
        for reciprocal_length in reciprocal_lengths
    )
    image_count = math.prod(2 * maximum + 1 for maximum in max_images)
    # Bound periodic image enumeration before inspecting pair density.
    enforce_bond_search_cost(
        atom_count * image_count,
        custom_cutoffs=custom_cutoffs,
        limits=limits,
    )

    upper_bound = _periodic_subcell_pair_upper_bound(
        structure,
        search_distance=search_distance,
        reciprocal_lengths=reciprocal_lengths,
        max_images=max_images,
    )
    if upper_bound <= limits.max_bond_search_candidates:
        return

    lower_bound = _same_cell_pair_lower_bound(structure, search_distance=search_distance)
    if lower_bound > limits.max_bond_search_candidates:
        enforce_bond_search_cost(
            lower_bound,
            custom_cutoffs=custom_cutoffs,
            limits=limits,
        )

    exact_count = neighbor_candidate_count(
        structure,
        max_distance,
        custom_cutoffs=custom_cutoffs,
        limits=limits,
    )
    enforce_bond_search_cost(
        exact_count,
        custom_cutoffs=custom_cutoffs,
        limits=limits,
    )


def _periodic_subcell_pair_upper_bound(
    structure: Structure,
    *,
    search_distance: float,
    reciprocal_lengths: tuple[float, float, float],
    max_images: tuple[int, int, int],
) -> int:
    """Return a guaranteed O(N log N) upper bound on directed periodic neighbor pairs.

    Each lattice axis k is subdivided into n_k slabs parallel to the cell faces so
    each slab's perpendicular Euclidean thickness is >= search_distance whenever
    n_k >= 2. Because reciprocal_lengths[k] = 1 / H_k (perpendicular plane spacing),
    this bound remains valid for arbitrarily skewed triclinic cells.
    """
    atom_count = len(structure)
    if atom_count == 0:
        return 0

    subcells_per_axis: list[int] = []
    axis_shifts: list[tuple[tuple[int, int], ...]] = []
    for reciprocal_length, max_image in zip(reciprocal_lengths, max_images, strict=True):
        scaled = search_distance * reciprocal_length
        if scaled <= 0.0:
            subcells = 1
        else:
            subcells = min(_MAX_SUBCELLS_PER_AXIS, max(1, int(math.floor(1.0 / scaled))))
        subcells_per_axis.append(subcells)
        if subcells == 1:
            axis_shifts.append(((0, 2 * max_image + 1),))
        else:
            axis_shifts.append(((-1, 1), (0, 1), (1, 1)))

    n0, n1, n2 = subcells_per_axis
    if n0 == 1 and n1 == 1 and n2 == 1:
        image_count = axis_shifts[0][0][1] * axis_shifts[1][0][1] * axis_shifts[2][0][1]
        return max(0, atom_count * atom_count * image_count - atom_count)

    dims = np.array([n0, n1, n2], dtype=np.int64)
    frac_wrapped = np.mod(np.asarray(structure.frac_coords, dtype=np.float64), 1.0)
    subcell_coords = np.mod(np.floor(frac_wrapped * dims).astype(np.int64), dims)

    stride0 = n1 * n2
    bin_ids = subcell_coords[:, 0] * stride0 + subcell_coords[:, 1] * n2 + subcell_coords[:, 2]
    unique_ids, counts = np.unique(bin_ids, return_counts=True)
    counts_i64 = counts.astype(np.int64)

    u0 = unique_ids // stride0
    rem = unique_ids % stride0
    u1 = rem // n2
    u2 = rem % n2
    last_index = len(unique_ids) - 1

    total = 0
    for d0, m0 in axis_shifts[0]:
        s0 = (u0 + d0) % n0
        for d1, m1 in axis_shifts[1]:
            s1 = (u1 + d1) % n1
            for d2, m2 in axis_shifts[2]:
                s2 = (u2 + d2) % n2
                target_ids = s0 * stride0 + s1 * n2 + s2
                indices = np.searchsorted(unique_ids, target_ids)
                clamped = np.minimum(indices, last_index)
                matched = (indices < len(unique_ids)) & (unique_ids[clamped] == target_ids)
                if np.any(matched):
                    total += int(m0 * m1 * m2) * int(
                        np.sum(counts_i64[matched] * counts_i64[clamped[matched]])
                    )

    return max(0, total - atom_count)


def _same_cell_pair_lower_bound(structure: Structure, *, search_distance: float) -> int:
    """Return a guaranteed lower bound on directed pairs within the (0,0,0) cell.

    Any two atoms falling in the same cubic bin of side search_distance / sqrt(3)
    have Euclidean distance <= search_distance.
    """
    if len(structure) <= 1 or search_distance <= 0.0:
        return 0

    bin_size = search_distance / _SQRT_3
    coords = np.asarray(structure.cart_coords, dtype=np.float64)
    bins = np.floor(coords / bin_size).astype(np.int64)
    _, counts = np.unique(bins, axis=0, return_counts=True)
    counts_i64 = counts.astype(np.int64)
    return int(np.sum(counts_i64 * (counts_i64 - 1)))


def neighbor_candidate_count(
    structure: Structure,
    max_distance: float,
    *,
    custom_cutoffs: bool = False,
    limits: PreviewLimits | None = DEFAULT_PREVIEW_LIMITS,
) -> int:
    atom_count = len(structure)
    search_distance = max_distance + 1e-8
    reciprocal_lengths = structure.lattice.reciprocal_lattice_crystallographic.abc
    max_images = tuple(
        math.ceil(search_distance * float(reciprocal_length))
        for reciprocal_length in reciprocal_lengths
    )
    image_count = math.prod(2 * maximum + 1 for maximum in max_images)
    # Bound the preflight itself before enumerating periodic targets.
    enforce_bond_search_cost(
        atom_count * image_count,
        custom_cutoffs=custom_cutoffs,
        limits=limits,
    )

    positions = [tuple(float(value) for value in position) for position in structure.cart_coords]
    center_bins: dict[tuple[int, int, int], list[int]] = {}
    for index, position in enumerate(positions):
        center_bins.setdefault(_neighbor_bin(position, search_distance), []).append(index)

    squared_distance = search_distance**2
    candidate_count = 0
    max_candidates = limits.max_bond_search_candidates if limits is not None else None
    image_ranges = tuple(range(-maximum, maximum + 1) for maximum in max_images)
    image_offsets = product(*image_ranges)
    # Dense clusters fail quickly without first walking through empty translated cells.
    ordered_image_offsets = chain(
        ((0, 0, 0),),
        (offset for offset in image_offsets if offset != (0, 0, 0)),
    )
    for image_offset in ordered_image_offsets:
        translation = tuple(
            float(value) for value in np.dot(np.asarray(image_offset), structure.lattice.matrix)
        )
        for target_index, position in enumerate(positions):
            target = (
                position[0] + translation[0],
                position[1] + translation[1],
                position[2] + translation[2],
            )
            target_bin = _neighbor_bin(target, search_distance)
            for delta in product((-1, 0, 1), repeat=3):
                neighbor_bin = (
                    target_bin[0] + delta[0],
                    target_bin[1] + delta[1],
                    target_bin[2] + delta[2],
                )
                for center_index in center_bins.get(neighbor_bin, ()):
                    if image_offset == (0, 0, 0) and center_index == target_index:
                        continue
                    center = positions[center_index]
                    if (center[0] - target[0]) ** 2 + (center[1] - target[1]) ** 2 + (
                        center[2] - target[2]
                    ) ** 2 <= squared_distance:
                        candidate_count += 1
                        if max_candidates is not None and candidate_count > max_candidates:
                            enforce_bond_search_cost(
                                candidate_count,
                                custom_cutoffs=custom_cutoffs,
                                limits=limits,
                            )

    return candidate_count


def _neighbor_bin(
    position: tuple[float, float, float],
    bin_size: float,
) -> tuple[int, int, int]:
    return (
        math.floor(position[0] / bin_size),
        math.floor(position[1] / bin_size),
        math.floor(position[2] / bin_size),
    )


def _ordered_family_key(
    left: str,
    right: str,
    *,
    element_order: Mapping[str, int],
) -> str:
    left_key = (element_order.get(left, len(element_order)), left)
    right_key = (element_order.get(right, len(element_order)), right)
    if left_key <= right_key:
        return f"{left}{BOND_FAMILY_KEY_SEPARATOR}{right}"
    return f"{right}{BOND_FAMILY_KEY_SEPARATOR}{left}"
