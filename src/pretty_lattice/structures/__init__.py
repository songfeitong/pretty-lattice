"""Structure loading and scene conversion."""

from __future__ import annotations

import importlib
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from pretty_lattice.structures.preview_limits import (
        DEFAULT_PREVIEW_LIMITS,
        PreviewLimitExceeded,
        PreviewLimits,
    )
    from pretty_lattice.structures.readers import (
        StructureReadError,
        read_structure,
        read_structure_bytes,
    )
    from pretty_lattice.structures.scene_builder import (
        ConnectivityMode,
        SceneBuildOptions,
        build_scene_response,
        build_scene_spec,
    )
    from pretty_lattice.structures.schema import (
        BOND_ALGORITHM_LABELS,
        DEFAULT_BOND_ALGORITHM,
        LARGE_STRUCTURE_ATOM_COUNT,
        LARGE_STRUCTURE_BOND_ALGORITHM,
        MEDIUM_STRUCTURE_ATOM_COUNT,
        AnalysisWarningSpec,
        AtomSpec,
        BondAlgorithm,
        BondCutoffRange,
        BondFamilySpec,
        BondSpec,
        CellParametersSpec,
        CellSpec,
        CellSummarySpec,
        CustomBondRecalculationError,
        ImageReason,
        InvalidBondCutoffOverridesError,
        PolyhedronSpec,
        SceneSpec,
        StructureSummarySpec,
        SymmetrySummarySpec,
        UnsupportedBondAlgorithmError,
        VisibilityDependency,
        bond_algorithm_label,
        classify_structure_size,
        default_bond_algorithm_for_atom_count,
        normalize_bond_algorithm,
        parse_bond_cutoff_overrides,
    )
    from pretty_lattice.structures.summary import build_structure_summary, build_symmetry_summary

__all__ = [
    "AnalysisWarningSpec",
    "AtomSpec",
    "BOND_ALGORITHM_LABELS",
    "BondAlgorithm",
    "BondCutoffRange",
    "BondFamilySpec",
    "BondSpec",
    "CellParametersSpec",
    "CellSpec",
    "CellSummarySpec",
    "ConnectivityMode",
    "CustomBondRecalculationError",
    "DEFAULT_BOND_ALGORITHM",
    "DEFAULT_PREVIEW_LIMITS",
    "ImageReason",
    "InvalidBondCutoffOverridesError",
    "LARGE_STRUCTURE_ATOM_COUNT",
    "LARGE_STRUCTURE_BOND_ALGORITHM",
    "MEDIUM_STRUCTURE_ATOM_COUNT",
    "PolyhedronSpec",
    "PreviewLimitExceeded",
    "PreviewLimits",
    "SceneBuildOptions",
    "SceneSpec",
    "StructureReadError",
    "StructureSummarySpec",
    "SymmetrySummarySpec",
    "UnsupportedBondAlgorithmError",
    "VisibilityDependency",
    "bond_algorithm_label",
    "build_scene_response",
    "build_scene_spec",
    "build_structure_summary",
    "build_symmetry_summary",
    "classify_structure_size",
    "default_bond_algorithm_for_atom_count",
    "normalize_bond_algorithm",
    "parse_bond_cutoff_overrides",
    "read_structure",
    "read_structure_bytes",
]

# Lazy re-export map keeps server startup decoupled from pymatgen/scipy imports.
_EXPORTS: dict[str, str] = {
    "DEFAULT_PREVIEW_LIMITS": "pretty_lattice.structures.preview_limits",
    "PreviewLimitExceeded": "pretty_lattice.structures.preview_limits",
    "PreviewLimits": "pretty_lattice.structures.preview_limits",
    "StructureReadError": "pretty_lattice.structures.readers",
    "read_structure": "pretty_lattice.structures.readers",
    "read_structure_bytes": "pretty_lattice.structures.readers",
    "ConnectivityMode": "pretty_lattice.structures.scene_builder",
    "SceneBuildOptions": "pretty_lattice.structures.scene_builder",
    "build_scene_response": "pretty_lattice.structures.scene_builder",
    "build_scene_spec": "pretty_lattice.structures.scene_builder",
    "build_structure_summary": "pretty_lattice.structures.summary",
    "build_symmetry_summary": "pretty_lattice.structures.summary",
    "AnalysisWarningSpec": "pretty_lattice.structures.schema",
    "AtomSpec": "pretty_lattice.structures.schema",
    "BOND_ALGORITHM_LABELS": "pretty_lattice.structures.schema",
    "BondAlgorithm": "pretty_lattice.structures.schema",
    "BondCutoffRange": "pretty_lattice.structures.schema",
    "BondFamilySpec": "pretty_lattice.structures.schema",
    "BondSpec": "pretty_lattice.structures.schema",
    "CellParametersSpec": "pretty_lattice.structures.schema",
    "CellSpec": "pretty_lattice.structures.schema",
    "CellSummarySpec": "pretty_lattice.structures.schema",
    "CustomBondRecalculationError": "pretty_lattice.structures.schema",
    "DEFAULT_BOND_ALGORITHM": "pretty_lattice.structures.schema",
    "ImageReason": "pretty_lattice.structures.schema",
    "InvalidBondCutoffOverridesError": "pretty_lattice.structures.schema",
    "LARGE_STRUCTURE_ATOM_COUNT": "pretty_lattice.structures.schema",
    "LARGE_STRUCTURE_BOND_ALGORITHM": "pretty_lattice.structures.schema",
    "MEDIUM_STRUCTURE_ATOM_COUNT": "pretty_lattice.structures.schema",
    "PolyhedronSpec": "pretty_lattice.structures.schema",
    "SceneSpec": "pretty_lattice.structures.schema",
    "StructureSummarySpec": "pretty_lattice.structures.schema",
    "SymmetrySummarySpec": "pretty_lattice.structures.schema",
    "UnsupportedBondAlgorithmError": "pretty_lattice.structures.schema",
    "VisibilityDependency": "pretty_lattice.structures.schema",
    "bond_algorithm_label": "pretty_lattice.structures.schema",
    "classify_structure_size": "pretty_lattice.structures.schema",
    "default_bond_algorithm_for_atom_count": "pretty_lattice.structures.schema",
    "normalize_bond_algorithm": "pretty_lattice.structures.schema",
    "parse_bond_cutoff_overrides": "pretty_lattice.structures.schema",
}


def __getattr__(name: str) -> Any:
    module_name = _EXPORTS.get(name)
    if module_name is None:
        raise AttributeError(f"module {__name__!r} has no attribute {name!r}")
    value = getattr(importlib.import_module(module_name), name)
    globals()[name] = value
    return value
