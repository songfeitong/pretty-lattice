from __future__ import annotations

from dataclasses import dataclass

from pretty_lattice.structures.contract import (
    MAX_STRUCTURE_UPLOAD_BYTES,
    PREVIEW_LIMIT_ERROR_CODES,
)

MIB = 1024 * 1024

MAX_STRUCTURE_ATOMS = 25_600
MAX_SCENE_ATOMS = 64_000
MAX_SCENE_BONDS = 256_000
MAX_SCENE_POLYHEDRA = 25_600
MAX_BOND_SEARCH_CANDIDATES = MAX_SCENE_BONDS * 4
MAX_ESTIMATED_SCENE_BYTES = 80 * MIB

# Conservative estimates cover the repeated identifiers and visibility metadata in SceneSpec.
ESTIMATED_SCENE_FIXED_BYTES = 2 * 1024
ESTIMATED_BYTES_PER_SCENE_ATOM = 512
ESTIMATED_BYTES_PER_SCENE_BOND = 192
ESTIMATED_BYTES_PER_SCENE_POLYHEDRON = 1024

STRUCTURE_FILE_TOO_LARGE_MESSAGE = "File is too large to preview."


@dataclass(frozen=True)
class PreviewLimits:
    max_upload_bytes: int = MAX_STRUCTURE_UPLOAD_BYTES
    max_structure_atoms: int = MAX_STRUCTURE_ATOMS
    max_scene_atoms: int = MAX_SCENE_ATOMS
    max_scene_bonds: int = MAX_SCENE_BONDS
    max_scene_polyhedra: int = MAX_SCENE_POLYHEDRA
    max_bond_search_candidates: int = MAX_BOND_SEARCH_CANDIDATES
    max_estimated_scene_bytes: int = MAX_ESTIMATED_SCENE_BYTES


DEFAULT_PREVIEW_LIMITS = PreviewLimits()


class PreviewLimitExceeded(ValueError):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message

    def __str__(self) -> str:
        return self.message


def enforce_structure_atom_limit(
    atom_count: int,
    *,
    limits: PreviewLimits | None = DEFAULT_PREVIEW_LIMITS,
) -> None:
    if limits is None:
        return
    if atom_count > limits.max_structure_atoms:
        raise PreviewLimitExceeded(
            code=PREVIEW_LIMIT_ERROR_CODES["structureTooManyAtoms"],
            message=(
                f"Structure contains {atom_count:,} atoms; preview limit is "
                f"{limits.max_structure_atoms:,}."
            ),
        )


def enforce_scene_atom_limit(
    atom_count: int,
    *,
    limits: PreviewLimits | None = DEFAULT_PREVIEW_LIMITS,
) -> None:
    if limits is None:
        return
    _enforce_generated_count(
        count=atom_count,
        limit=limits.max_scene_atoms,
        kind="atoms",
        code=PREVIEW_LIMIT_ERROR_CODES["sceneTooManyAtoms"],
    )


def enforce_scene_bond_limit(
    bond_count: int,
    *,
    limits: PreviewLimits | None = DEFAULT_PREVIEW_LIMITS,
) -> None:
    if limits is None:
        return
    _enforce_generated_count(
        count=bond_count,
        limit=limits.max_scene_bonds,
        kind="bonds",
        code=PREVIEW_LIMIT_ERROR_CODES["sceneTooManyBonds"],
    )


def enforce_scene_polyhedron_limit(
    polyhedron_count: int,
    *,
    limits: PreviewLimits | None = DEFAULT_PREVIEW_LIMITS,
) -> None:
    if limits is None:
        return
    _enforce_generated_count(
        count=polyhedron_count,
        limit=limits.max_scene_polyhedra,
        kind="polyhedra",
        code=PREVIEW_LIMIT_ERROR_CODES["sceneTooManyPolyhedra"],
    )


def enforce_bond_search_cost(
    candidate_count: int,
    *,
    custom_cutoffs: bool = False,
    limits: PreviewLimits | None = DEFAULT_PREVIEW_LIMITS,
) -> None:
    if limits is None:
        return
    if candidate_count <= limits.max_bond_search_candidates:
        return

    if custom_cutoffs:
        raise PreviewLimitExceeded(
            code=PREVIEW_LIMIT_ERROR_CODES["bondCutoffSearchTooExpensive"],
            message=(
                "Custom bond cutoffs would require an overly expensive periodic "
                "neighbor search; reduce the maximum length or the structure size."
            ),
        )

    raise PreviewLimitExceeded(
        code=PREVIEW_LIMIT_ERROR_CODES["bondSearchTooExpensive"],
        message=(
            "Periodic neighbor search would be overly expensive for this structure; "
            "reduce the structure size or cell density."
        ),
    )


def estimated_scene_bytes(
    *,
    atom_count: int,
    bond_count: int,
    polyhedron_count: int,
) -> int:
    return (
        ESTIMATED_SCENE_FIXED_BYTES
        + atom_count * ESTIMATED_BYTES_PER_SCENE_ATOM
        + bond_count * ESTIMATED_BYTES_PER_SCENE_BOND
        + polyhedron_count * ESTIMATED_BYTES_PER_SCENE_POLYHEDRON
    )


def enforce_scene_limits(
    *,
    atom_count: int,
    bond_count: int,
    polyhedron_count: int,
    limits: PreviewLimits | None = DEFAULT_PREVIEW_LIMITS,
) -> None:
    if limits is None:
        return
    enforce_scene_atom_limit(atom_count, limits=limits)
    enforce_scene_bond_limit(bond_count, limits=limits)
    enforce_scene_polyhedron_limit(polyhedron_count, limits=limits)
    estimated_bytes = estimated_scene_bytes(
        atom_count=atom_count,
        bond_count=bond_count,
        polyhedron_count=polyhedron_count,
    )
    if estimated_bytes > limits.max_estimated_scene_bytes:
        raise PreviewLimitExceeded(
            code=PREVIEW_LIMIT_ERROR_CODES["sceneResponseTooLarge"],
            message=(
                "Generated scene is estimated to exceed the "
                f"{limits.max_estimated_scene_bytes // MIB} MiB preview response limit."
            ),
        )


def _enforce_generated_count(*, count: int, limit: int, kind: str, code: str) -> None:
    if count > limit:
        raise PreviewLimitExceeded(
            code=code,
            message=f"Generated scene contains more than {limit:,} {kind}; preview limit exceeded.",
        )
