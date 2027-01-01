"""Marching Cubes with conforming square caps on an affine grid."""

from __future__ import annotations

import math
from dataclasses import dataclass

import numpy as np

from ._mc_tables import TRI_TABLE
from .volume import Volume

CORNERS = np.array(
    [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]]
)
EDGES = np.array(
    [[0, 1], [1, 2], [2, 3], [3, 0], [4, 5], [5, 6], [6, 7], [7, 4], [0, 4], [1, 5], [2, 6], [3, 7]]
)


def _squares():
    # 0..3 are CCW corners, 4+i crosses edge i -> i+1. As in the cube table,
    # opposite inside corners (5, 10) each own a separate triangle.
    table = np.full((16, 12), -1, dtype=np.int8)
    for mask in range(1, 16):
        inside = [i for i in range(4) if mask & (1 << i)]
        if mask in (5, 10):
            table[mask, :6] = [x for i in inside for x in (i, i + 4, 4 + (i - 1) % 4)]
            continue
        polygon = []
        for i in range(4):
            if i in inside:
                polygon.append(i)
            if (i in inside) != ((i + 1) % 4 in inside):
                polygon.append(i + 4)
        for i in range(1, len(polygon) - 1):
            table[mask, 3 * i - 3 : 3 * i] = [polygon[0], polygon[i], polygon[i + 1]]
    return table


SQUARE_TABLE = _squares()


@dataclass(frozen=True)
class Surface:
    origin: np.ndarray
    positions: np.ndarray
    normals: np.ndarray
    triangles: np.ndarray
    touched_boundary: bool

    def pack(self):
        return b"".join(
            (self.positions.tobytes(), self.normals.tobytes(), self.triangles.tobytes())
        )


def _grid(volume, bounds):
    limits = np.asarray(bounds, dtype=float) * np.array(volume.shape)[:, None]
    for i, periodic in enumerate(volume.pbc):
        if not periodic:
            limits[i] = np.clip(limits[i], 0, volume.shape[i] - 1)
    limits = np.where(abs(limits - limits.round()) < 1e-12, limits.round(), limits)
    if (limits[:, 1] <= limits[:, 0]).any():
        return None
    if math.prod(math.ceil(b) - math.floor(a) + 1 for a, b in limits) > max(
        2**27, 2 * volume.values.size
    ):
        raise ValueError("Display grid too large. Reduce bounds or downsample the volume.")
    axes = [np.r_[a, np.arange(math.floor(a) + 1, math.ceil(b)), b] for a, b in limits]
    base = [np.floor(axis).astype(np.intp) for axis in axes]
    data = volume.values[np.ix_(*(idx % n for idx, n in zip(base, volume.shape, strict=True)))]
    # Only clipped boundary planes need interpolation. Evaluate their common
    # edges and corners in the original grid to avoid repeated interpolation.
    for dim, axis in enumerate(axes):
        for end in (0, -1):
            t = axis[end] - base[dim][end]
            if t:
                point = [slice(None)] * 3
                point[dim] = end
                j = tuple(point)
                xyz = np.stack(
                    np.meshgrid(*[ax[k] for ax, k in zip(axes, j, strict=True)], indexing="ij"),
                    axis=-1,
                )
                data[j] = volume._interpolate(xyz.squeeze(axis=dim))
    return axes, data


def _keys(corners, edges, strides):
    # A key identifies a lattice point and its outgoing positive-axis edge.
    # Axis 3 denotes the point itself. Caps and cubes thus interpolate identically.
    a, b = corners[edges.T]
    return 4 * (np.minimum(a, b) @ strides) + np.argmax(abs(a - b), axis=1)


def _triangles(inside, offsets, table, keys, flip):
    dims = inside.ndim
    cases = np.zeros(tuple(n - 1 for n in inside.shape), dtype=np.uint8)
    for bit, corner in enumerate(offsets):
        window = tuple(slice(x, x + n) for x, n in zip(corner, cases.shape, strict=True))
        cases |= inside[window].astype(np.uint8) << bit
    if dims == 3:
        cases[cases == 255] = 0
    if np.count_nonzero(cases) > 1_000_000:
        raise ValueError("Too many active grid cells. Reduce resolution or bounds.")
    indices = np.nonzero(cases)
    selected = table[cases[indices]]
    counts = (selected >= 0).sum(axis=1)
    if counts.sum() > 3_000_000:
        raise ValueError("Too many triangles. Reduce resolution or bounds.")
    origins = sum(idx * step for idx, step in zip(indices, inside.strides, strict=True))
    triangles = (np.repeat(4 * origins, counts) + keys[selected[selected >= 0]]).reshape(-1, 3)
    return triangles[:, ::-1] if flip else triangles


def _faces(inside, cap, left_handed):
    strides = np.array(inside.strides)  # contiguous bool, one byte per point
    keys = _keys(CORNERS, EDGES, strides)
    # The standard cube winding faces the set bits, our inside region.
    faces = [_triangles(inside, CORNERS, TRI_TABLE, keys, not left_handed)]
    if cap:
        square = CORNERS[:4, :2]
        for dim in range(3):
            planes = inside.transpose(dim, (dim + 1) % 3, (dim + 2) % 3)
            steps = np.array(planes.strides[1:])
            keys = np.r_[
                4 * (square @ steps) + 3,
                _keys(np.roll(CORNERS[:4], dim + 1, axis=1), EDGES[:4], strides),
            ]
            for high, plane in enumerate((planes[0], planes[-1])):
                triangles = _triangles(plane, square, SQUARE_TABLE, keys, bool(high) == left_handed)
                faces.append(triangles + 4 * high * (len(planes) - 1) * strides[dim])
    return np.concatenate(faces), np.repeat(np.arange(len(faces)), list(map(len, faces)))


def _gradients(volume, xyz):
    """Interpolate nodal central differences, using one-sided open-boundary stencils."""
    values = volume.values
    base = np.floor(xyz).astype(np.intp)
    frac = xyz - base
    shape = np.array(volume.shape)
    result = np.zeros_like(xyz)
    for corner in CORNERS:
        weights = np.prod(np.where(corner, frac, 1 - frac), axis=1)
        used = weights > 0
        if not used.any():
            continue
        nodes = (base[used] + corner) % shape
        for dim, periodic in enumerate(volume.pbc):
            lo, hi = nodes.copy(), nodes.copy()
            lo[:, dim] -= 1
            hi[:, dim] += 1
            if periodic:
                hi[:, dim] %= shape[dim]
                span = 2
            else:
                lo[:, dim] = np.maximum(lo[:, dim], 0)
                hi[:, dim] = np.minimum(hi[:, dim], shape[dim] - 1)
                span = hi[:, dim] - lo[:, dim]
            result[used, dim] += weights[used] * (values[tuple(hi.T)] - values[tuple(lo.T)]) / span
    # x = i B with row vectors, so grad_i = grad_x B^T.
    return result @ np.linalg.inv(volume.spacing).T


def _intersections(keys, axes, data, level):
    start = keys // 4
    strides = np.r_[np.array(data.strides) // data.itemsize, 0]
    end = start + strides[keys % 4]
    a, b = data.ravel()[start], data.ravel()[end]
    t = np.divide(level - a, b - a, out=np.zeros_like(a), where=start != end)

    def coords(ids):
        return np.column_stack(
            [axis[i] for axis, i in zip(axes, np.unravel_index(ids, data.shape), strict=True)]
        )

    lo, hi = coords(start), coords(end)
    xyz = np.where((t == 1)[:, None], hi, lo + (hi - lo) * t[:, None])
    return xyz, lo, hi, t


def _clean(positions, faces, groups):
    # Weld exact-level corners and any other coincidences after Float32 rounding.
    _, keep, ids = np.unique(positions, axis=0, return_index=True, return_inverse=True)
    faces = ids[faces]
    a, b, c = positions[keep[faces.T]].astype(float)
    cross = np.cross(b - a, c - a)
    valid = cross.any(axis=1)
    faces, groups, cross = faces[valid], groups[valid], cross[valid]
    # A zero-thickness sheet can yield two opposing copies of the same triangle.
    _, first, counts = np.unique(
        np.sort(faces, axis=1), axis=0, return_index=True, return_counts=True
    )
    valid = first[counts == 1]
    return keep, faces[valid], groups[valid], cross[valid]


def extract(
    volume: Volume, level: float, above: bool, cap: bool, bounds: np.ndarray
) -> Surface | None:
    grid = _grid(volume, bounds)
    if grid is None:
        return None
    axes, data = grid
    inside = np.ascontiguousarray(data > level if above else data < level)
    faces, groups = _faces(inside, cap, np.linalg.det(volume.spacing) < 0)
    if not len(faces):
        return None
    keys, inverse = np.unique(faces.ravel(), return_inverse=True)
    xyz, lo, hi, t = _intersections(keys, axes, data, level)
    limits = np.array([[a[0], a[-1]] for a in axes])
    center = limits.mean(axis=1)
    origin = volume.origin + center @ volume.spacing
    positions = ((xyz - center) @ volume.spacing).astype("<f4")
    keep, faces, groups, cross = _clean(positions, inverse.reshape(-1, 3), groups)
    if not len(faces):
        return None
    if len(faces) > 500_000:
        raise ValueError("Total triangle count exceeds 500000.")
    # Duplicate only across creases, sharing quantized positions and one origin.
    tagged = faces + groups[:, None] * len(keep)
    tags, indices = np.unique(tagged.ravel(), return_inverse=True)
    vertices = keep[tags % len(keep)]
    sides = tags // len(keep)
    surface = vertices[sides == 0]
    touched = bool((xyz[surface, :, None] == limits).any())
    normals = np.empty((len(tags), 3))
    if len(surface):
        g0 = _gradients(volume, lo[surface])
        g1 = _gradients(volume, hi[surface])
        g = g0 + (g1 - g0) * t[surface, None]
        if above:
            g = -g
        missing = np.linalg.norm(g, axis=1) < 1e-12
        if missing.any():
            idx = indices.reshape(-1, 3)[groups == 0]
            fallback = np.zeros_like(g)
            for col in idx.T:
                np.add.at(fallback, col, cross[groups == 0])
            zero = ~fallback.any(axis=1)
            for col in idx.T:
                fallback[col[zero[col]]] = cross[groups == 0][zero[col]]
            g[missing] = fallback[missing]
        normals[: len(surface)] = g
    if cap:
        plane_normals = np.linalg.inv(volume.spacing).T
        for i in range(6):
            normals[sides == i + 1] = (1 if i % 2 else -1) * plane_normals[i // 2]
    normals /= np.linalg.norm(normals, axis=1)[:, None]
    return Surface(
        origin,
        positions[vertices],
        normals.astype("<f4"),
        indices.reshape(-1, 3).astype("<u4"),
        touched,
    )
