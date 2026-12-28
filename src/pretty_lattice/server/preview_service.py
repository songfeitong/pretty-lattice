from __future__ import annotations

from collections.abc import Mapping
from functools import partial

from anyio import CapacityLimiter, to_thread
from pymatgen.core import Structure

from pretty_lattice.server.cache import (
    PREVIEW_TASK_CONCURRENCY,
    RecentStructureCache,
    StructureCacheKey,
    StructureCacheStats,
    structure_cache_key,
)
from pretty_lattice.structures.preview_limits import enforce_structure_atom_limit
from pretty_lattice.structures.readers import read_structure_bytes
from pretty_lattice.structures.scene_builder import build_scene_response
from pretty_lattice.structures.schema import BondCutoffRange

_PREVIEW_TASK_LIMITER = CapacityLimiter(PREVIEW_TASK_CONCURRENCY)
PREVIEW_STRUCTURE_CACHE = RecentStructureCache()
_structure_cache_key = structure_cache_key

__all__ = [
    "PREVIEW_STRUCTURE_CACHE",
    "PREVIEW_TASK_CONCURRENCY",
    "RecentStructureCache",
    "StructureCacheKey",
    "StructureCacheStats",
    "create_structure_preview",
    "structure_cache_key",
]


async def create_structure_preview(
    payload: bytes,
    *,
    filename: str,
    bond_algorithm: str | None,
    bond_cutoff_overrides: Mapping[str, BondCutoffRange] | None = None,
    include_connectivity: bool | None = None,
    cache: RecentStructureCache | None = None,
    limiter: CapacityLimiter | None = None,
) -> dict[str, object]:
    effective_cache = cache if cache is not None else PREVIEW_STRUCTURE_CACHE
    effective_limiter = limiter if limiter is not None else _PREVIEW_TASK_LIMITER
    task = partial(
        _build_structure_preview,
        payload,
        filename=filename,
        bond_algorithm=bond_algorithm,
        bond_cutoff_overrides=bond_cutoff_overrides,
        include_connectivity=include_connectivity,
        cache=effective_cache,
    )
    return await to_thread.run_sync(
        task,
        abandon_on_cancel=False,
        limiter=effective_limiter,
    )


def _build_structure_preview(
    payload: bytes,
    *,
    filename: str,
    bond_algorithm: str | None,
    bond_cutoff_overrides: Mapping[str, BondCutoffRange] | None = None,
    include_connectivity: bool | None = None,
    cache: RecentStructureCache = PREVIEW_STRUCTURE_CACHE,
) -> dict[str, object]:
    structure = cache.get_or_parse(
        payload=payload,
        filename=filename,
        parser=lambda: _read_limited_structure(payload, filename),
    )
    # Scene construction normalizes into a copy before any analysis touches the cached object.
    return build_scene_response(
        structure,
        bond_algorithm=bond_algorithm,
        bond_cutoff_overrides=bond_cutoff_overrides,
        include_connectivity=include_connectivity,
    )


def _read_limited_structure(payload: bytes, filename: str) -> Structure:
    structure = read_structure_bytes(payload, filename=filename)
    enforce_structure_atom_limit(len(structure))
    return structure
