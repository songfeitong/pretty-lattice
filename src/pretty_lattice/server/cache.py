from __future__ import annotations

import hashlib
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from threading import Condition
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from pymatgen.core import Structure

PREVIEW_TASK_CONCURRENCY = 1


@dataclass(frozen=True)
class StructureCacheKey:
    content_sha256: str
    filename_key: str


@dataclass(frozen=True)
class StructureCacheStats:
    hits: int
    misses: int
    parses: int


class RecentStructureCache:
    """Thread-safe cache for exactly one parsed, read-only Structure."""

    def __init__(self) -> None:
        self._condition = Condition()
        self._key: StructureCacheKey | None = None
        self._structure: Structure | None = None
        self._loading_key: StructureCacheKey | None = None
        self._hits = 0
        self._misses = 0
        self._parses = 0

    def get_or_parse(
        self,
        *,
        payload: bytes,
        filename: str,
        parser: Callable[[], Structure],
    ) -> Structure:
        key = structure_cache_key(payload, filename)
        with self._condition:
            while True:
                if key == self._key and self._structure is not None:
                    self._hits += 1
                    return self._structure
                if self._loading_key is None:
                    # Keep the previously cached structure intact until parser() succeeds.
                    self._loading_key = key
                    self._misses += 1
                    break
                self._condition.wait()

        try:
            structure = parser()
        except BaseException:
            with self._condition:
                self._loading_key = None
                self._condition.notify_all()
            raise

        with self._condition:
            self._key = key
            self._structure = structure
            self._loading_key = None
            self._parses += 1
            self._condition.notify_all()
            return structure

    def clear(self) -> None:
        with self._condition:
            while self._loading_key is not None:
                self._condition.wait()
            self._key = None
            self._structure = None
            self._hits = 0
            self._misses = 0
            self._parses = 0

    def stats(self) -> StructureCacheStats:
        with self._condition:
            return StructureCacheStats(
                hits=self._hits,
                misses=self._misses,
                parses=self._parses,
            )


def structure_cache_key(payload: bytes, filename: str) -> StructureCacheKey:
    normalized_path = filename.replace("\\", "/")
    sanitized_basename = Path(normalized_path).name.replace("@", "_")
    if sanitized_basename in {"", ".", ".."}:
        sanitized_basename = "uploaded-structure"
    return StructureCacheKey(
        content_sha256=hashlib.sha256(payload).hexdigest(),
        filename_key=sanitized_basename.casefold(),
    )
