from __future__ import annotations

import json
from collections import OrderedDict
from dataclasses import dataclass, field
from typing import TYPE_CHECKING

from pretty_lattice.server.cache import StructureCacheKey, structure_cache_key
from pretty_lattice.structures.preview_limits import MIB

if TYPE_CHECKING:
    from pymatgen.core import Structure

    from pretty_lattice.structures.scene_builder import SceneBuildOptions


def _scene_key(source: StructureCacheKey, options: SceneBuildOptions) -> tuple:
    cutoffs = tuple(
        (family, bounds["min"], bounds["max"])
        for family, bounds in sorted((options.bond_cutoff_overrides or {}).items())
    )
    return (
        source,
        options.bond_algorithm,
        cutoffs,
        options.connectivity,
        options.include_polyhedra,
        options.symprec,
        options.limits,  # Frozen PreviewLimits includes every threshold.
    )


@dataclass(frozen=True)
class SceneSnapshot:
    source_sha256: str
    payload: bytes = field(repr=False)
    warnings: list[dict]


class RenderCache:
    """Session-local LRUs. The session serializes access and treats hits as read-only."""

    def __init__(self, *, max_bytes: int = 32 * MIB, max_scene_bytes: int = 16 * MIB):
        self._structures: OrderedDict[StructureCacheKey, Structure] = OrderedDict()
        self._scenes: OrderedDict[tuple, SceneSnapshot] = OrderedDict()
        self._bytes = 0
        self._max_bytes = max_bytes
        self._max_scene_bytes = max_scene_bytes

    def clear(self) -> None:
        self._structures.clear()
        self._scenes.clear()
        self._bytes = 0

    def scene(self, payload: bytes, filename: str, options: SceneBuildOptions) -> SceneSnapshot:
        from pretty_lattice.structures.readers import read_structure_bytes
        from pretty_lattice.structures.scene_builder import build_scene_spec

        key = structure_cache_key(payload, filename)
        scene_key = _scene_key(key, options)
        if key in self._structures:
            self._structures.move_to_end(key)
        if scene_key in self._scenes:
            self._scenes.move_to_end(scene_key)
            return self._scenes[scene_key]

        if key not in self._structures:
            self._structures[key] = read_structure_bytes(payload, filename=filename)
            if len(self._structures) > 4:
                self._structures.popitem(last=False)
        scene = build_scene_spec(self._structures[key], options=options)
        snapshot = SceneSnapshot(
            key.content_sha256,
            json.dumps(scene, allow_nan=False, separators=(",", ":")).encode(),
            scene.get("warnings", []),
        )
        size = len(snapshot.payload)
        if size <= min(self._max_scene_bytes, self._max_bytes):
            while len(self._scenes) >= 4 or self._bytes + size > self._max_bytes:
                _, evicted = self._scenes.popitem(last=False)
                self._bytes -= len(evicted.payload)
            self._scenes[scene_key] = snapshot
            self._bytes += size
        return snapshot
