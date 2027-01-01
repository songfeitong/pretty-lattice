"""Immutable, content-addressed mesh and texture data for RenderDocument v1."""

import hashlib
from collections.abc import Mapping
from threading import local
from typing import Annotated

from pydantic import Field

MAX_BUFFERS = 64
MAX_BUFFER_BYTES = 32 * 1024 * 1024
MAX_TOTAL_BUFFER_BYTES = 32 * 1024 * 1024
ASSET_PATTERN = r"^[0-9a-f]{64}$"
AssetId = Annotated[str, Field(pattern=ASSET_PATTERN)]
_last_validation = local()


def check_buffer_budget(assets: Mapping[str, bytes]) -> None:
    if len(assets) > MAX_BUFFERS:
        raise ValueError("At most 64 distinct buffers are allowed.")
    if not all(isinstance(data, bytes) for data in assets.values()):
        raise ValueError("Expected immutable buffer bytes.")
    if any(len(data) > MAX_BUFFER_BYTES for data in assets.values()):
        raise ValueError("Buffer exceeds 32 MiB.")
    if sum(map(len, assets.values())) > MAX_TOTAL_BUFFER_BYTES:
        raise ValueError("Total buffer size exceeds 32 MiB.")


def buffer_ids(meshes, slices) -> set[str]:
    return {item.sha256 for item in (*meshes, *slices)}


def validate_assets(meshes, slices, assets: Mapping[str, bytes]) -> None:
    required = buffer_ids(meshes, slices)
    if missing := required - assets.keys():
        raise ValueError(f"Missing buffer asset {min(missing)}. Attach with with_buffer_assets().")
    if assets.keys() - required:
        raise ValueError("Unreferenced buffer asset.")
    check_buffer_budget(assets)
    for digest, data in assets.items():
        if hashlib.sha256(data).hexdigest() != digest:
            raise ValueError(f"Buffer SHA-256 mismatch for {digest}.")
    for plane in slices:
        if len(assets[plane.sha256]) != 4 * plane.width * plane.height:
            raise ValueError("Invalid RGBA buffer length.")
    # Always rehash the bytes. Only reuse the expensive triangle checks for
    # identical content AND layout from the last valid document on this thread.
    layouts = {(m.sha256, m.vertexCount, m.triangleCount) for m in meshes}
    for digest, vertices, triangles in layouts.difference(getattr(_last_validation, "layouts", ())):
        _validate_mesh(assets[digest], vertices, triangles)
    _last_validation.layouts = layouts


def mesh_arrays(data: bytes, vertices: int):
    """Read-only views of p3f32-n3f32-i3u32-le, relative to meshOrigin."""
    import numpy as np

    positions, normals = np.frombuffer(data, "<f4", 6 * vertices).reshape(2, vertices, 3)
    indices = np.frombuffer(data, "<u4", offset=24 * vertices).reshape(-1, 3)
    return positions, normals, indices


def _validate_mesh(data, vertices, triangles):
    import numpy as np

    if len(data) != 24 * vertices + 12 * triangles:
        raise ValueError("Invalid mesh buffer length.")
    positions, normals, indices = mesh_arrays(data, vertices)
    if not np.isfinite(positions).all():
        raise ValueError("Mesh positions must be finite.")
    if (
        not np.isfinite(normals).all()
        or (np.sum(normals.astype(float) ** 2, axis=1) <= 1e-12).any()
    ):
        raise ValueError("Mesh normals must be finite and non-zero.")
    if indices.max() >= vertices:
        raise ValueError("Triangle index out of bounds.")
    # Evaluate quantized coordinates in double precision. Repeated indices also fail this test.
    for start in range(0, triangles, 65536):
        a, b, c = positions[indices[start : start + 65536].T].astype(float)
        if not np.cross(b - a, c - a).any(axis=1).all():
            raise ValueError("Degenerate buffer triangle.")
