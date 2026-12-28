from __future__ import annotations

import json
import math
from typing import Literal, NotRequired, TypedDict

from pretty_lattice.structures.contract import (
    BOND_ALGORITHM_ALIASES,
    BOND_ALGORITHM_LABELS,
    DEFAULT_BOND_ALGORITHM,
    LARGE_STRUCTURE_ATOM_COUNT,
    LARGE_STRUCTURE_BOND_ALGORITHM,
    MEDIUM_STRUCTURE_ATOM_COUNT,
    BondAlgorithm,
    ImageReason,
    VisibilityDependency,
)

__all__ = [
    "AnalysisWarningSpec",
    "AtomSpec",
    "BOND_ALGORITHM_ALIASES",
    "BOND_ALGORITHM_LABELS",
    "BondAlgorithm",
    "BondCutoffRange",
    "BondFamilySpec",
    "BondSpec",
    "CellParametersSpec",
    "CellSpec",
    "CellSummarySpec",
    "CustomBondRecalculationError",
    "DEFAULT_BOND_ALGORITHM",
    "ImageReason",
    "InvalidBondCutoffOverridesError",
    "LARGE_STRUCTURE_ATOM_COUNT",
    "LARGE_STRUCTURE_BOND_ALGORITHM",
    "MEDIUM_STRUCTURE_ATOM_COUNT",
    "PolyhedronSpec",
    "SceneSpec",
    "StructureSummarySpec",
    "SymmetrySummarySpec",
    "UnsupportedBondAlgorithmError",
    "VisibilityDependency",
    "bond_algorithm_label",
    "classify_structure_size",
    "default_bond_algorithm_for_atom_count",
    "normalize_bond_algorithm",
    "parse_bond_cutoff_overrides",
]


class UnsupportedBondAlgorithmError(ValueError):
    """Raised when a requested preview bond algorithm is not allowlisted."""


class InvalidBondCutoffOverridesError(ValueError):
    """Raised when custom family cutoff overrides are malformed or unknown."""


class CustomBondRecalculationError(RuntimeError):
    """Raised when a custom bonding recomputation cannot be completed atomically."""


class CellSpec(TypedDict):
    vectors: list[list[float]]


class CellSummarySpec(TypedDict):
    a: str
    b: str
    c: str
    alpha: str
    beta: str
    gamma: str


class CellParametersSpec(TypedDict):
    a: float
    b: float
    c: float
    alpha: float
    beta: float
    gamma: float
    volume: float


class SymmetrySummarySpec(TypedDict):
    available: bool
    spaceGroup: str | None
    spaceGroupNumber: int | None
    pointGroup: str | None
    pointGroupSchoenflies: str | None
    crystalSystem: str | None
    latticeSystem: str | None


class StructureSummarySpec(TypedDict):
    formula: str
    atomCount: int
    cell: CellSummarySpec
    parameters: CellParametersSpec
    elementCounts: dict[str, int]
    symmetry: SymmetrySummarySpec


class AtomSpec(TypedDict):
    id: str
    siteId: str
    siteIndex: int
    element: str
    position: list[float]
    fractionalPosition: list[float]
    imageOffset: list[int]
    isPeriodicImage: bool
    imageReasons: list[ImageReason]
    visibilityDependencies: list[VisibilityDependency]
    visibilityDependencyGroups: list[list[VisibilityDependency]]


class BondSpec(TypedDict):
    id: str
    relationId: str
    familyKey: str
    startSiteId: str
    startImageOffset: list[int]
    endSiteId: str
    endImageOffset: list[int]
    relativeImageOffset: list[int]
    length: float
    startAtomIndex: int
    endAtomIndex: int
    visibilityDependencies: list[VisibilityDependency]
    visibilityDependencyGroups: list[list[VisibilityDependency]]


class PolyhedronSpec(TypedDict):
    centerAtomIndex: int
    hullAtomIndices: list[int]
    faces: list[list[int]]
    visibilityDependencies: list[VisibilityDependency]
    visibilityDependencyGroups: list[list[VisibilityDependency]]


class BondFamilySpec(TypedDict):
    key: str
    elements: list[str]
    minLength: float | None
    maxLength: float | None


class BondCutoffRange(TypedDict):
    min: float
    max: float


class AnalysisWarningSpec(TypedDict):
    code: str
    message: str


class SceneSpec(TypedDict):
    cell: CellSpec
    atoms: list[AtomSpec]
    bonds: list[BondSpec]
    bondFamilies: list[BondFamilySpec]
    polyhedra: list[PolyhedronSpec]
    summary: StructureSummarySpec
    connectivity: Literal["deferred", "ready"]
    bondAlgorithm: BondAlgorithm
    warnings: NotRequired[list[AnalysisWarningSpec]]


def normalize_bond_algorithm(value: str | None) -> BondAlgorithm | None:
    if value is None or value == "":
        return None

    normalized = value.strip()
    if normalized in BOND_ALGORITHM_LABELS:
        return normalized  # type: ignore[return-value]
    if normalized in BOND_ALGORITHM_ALIASES:
        return BOND_ALGORITHM_ALIASES[normalized]

    supported = ", ".join(BOND_ALGORITHM_LABELS)
    raise UnsupportedBondAlgorithmError(
        f"Unsupported bond algorithm '{value}'. Supported algorithms: {supported}."
    )


def bond_algorithm_label(bond_algorithm: BondAlgorithm) -> str:
    return BOND_ALGORITHM_LABELS[bond_algorithm]


def default_bond_algorithm_for_atom_count(atom_count: int) -> BondAlgorithm:
    if atom_count < MEDIUM_STRUCTURE_ATOM_COUNT:
        return DEFAULT_BOND_ALGORITHM

    return LARGE_STRUCTURE_BOND_ALGORITHM


def classify_structure_size(atom_count: int) -> Literal["small", "medium", "large"]:
    if atom_count < MEDIUM_STRUCTURE_ATOM_COUNT:
        return "small"
    if atom_count < LARGE_STRUCTURE_ATOM_COUNT:
        return "medium"
    return "large"


def parse_bond_cutoff_overrides(value: str | None) -> dict[str, BondCutoffRange]:
    if value is None or value == "":
        return {}

    try:
        payload = json.loads(value)
    except (json.JSONDecodeError, ValueError) as exc:
        raise InvalidBondCutoffOverridesError(
            "Bond cutoff overrides must be a JSON object."
        ) from exc

    if not isinstance(payload, dict):
        raise InvalidBondCutoffOverridesError("Bond cutoff overrides must be a JSON object.")
    if len(payload) > 1_024:
        raise InvalidBondCutoffOverridesError("Bond cutoff overrides contain too many families.")

    overrides: dict[str, BondCutoffRange] = {}
    for family_key, cutoff_range in payload.items():
        if not isinstance(family_key, str) or not family_key.strip():
            raise InvalidBondCutoffOverridesError("Each bond cutoff override needs a family key.")
        if not isinstance(cutoff_range, dict) or set(cutoff_range) != {"min", "max"}:
            raise InvalidBondCutoffOverridesError(
                f"Bond cutoff for '{family_key}' must contain min and max."
            )
        minimum = cutoff_range["min"]
        maximum = cutoff_range["max"]
        if any(
            isinstance(bound, bool) or not isinstance(bound, (int, float))
            for bound in (minimum, maximum)
        ):
            raise InvalidBondCutoffOverridesError(
                f"Bond cutoff for '{family_key}' must use numeric bounds."
            )
        try:
            numeric_minimum = float(minimum)
            numeric_maximum = float(maximum)
        except (ValueError, OverflowError) as exc:
            raise InvalidBondCutoffOverridesError(
                f"Bond cutoff for '{family_key}' must satisfy 0 <= min < max."
            ) from exc
        if (
            not math.isfinite(numeric_minimum)
            or not math.isfinite(numeric_maximum)
            or numeric_minimum < 0
            or numeric_maximum <= numeric_minimum
        ):
            raise InvalidBondCutoffOverridesError(
                f"Bond cutoff for '{family_key}' must satisfy 0 <= min < max."
            )
        overrides[family_key.strip()] = {"min": numeric_minimum, "max": numeric_maximum}

    return overrides
