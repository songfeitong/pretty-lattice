"""Cartesian batches and explicit, ordered periodic edge tables."""

from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING

import numpy as np

from ._styles import colors, values
from .geometry import _array, frame_from_edges
from .render_document import MAX_CYLINDERS, Arrow, Cylinder, Label, Line, Mesh, Sphere

if TYPE_CHECKING:
    from .scene import Scene


def _points(data):
    a = np.asarray(data)
    if a.shape == (3,):
        a = a[None, :]
    if a.shape == (0,):
        return np.empty((0, 3))
    return _array(a, (len(a), 3), "points")


def _styles(color, opacity, count, source=None):
    rgb, alpha = colors(color, count, source)
    opacity = values(opacity, count, "opacity", source=source)
    return rgb, opacity if alpha is None else alpha * opacity


def _segments(starts, ends):
    a, b = _points(starts), _points(ends)
    if len(a) != len(b):
        raise ValueError("Expected equal numbers of starts and ends.")
    if (np.linalg.norm(b - a, axis=1) < 1e-10).any():
        raise ValueError("Segment length must be at least 1e-10.")
    return a, b


@dataclass(frozen=True)
class EdgeTable:
    scene: Scene
    src: np.ndarray
    dst: np.ndarray
    image: np.ndarray
    directed: bool
    source_edge_index: np.ndarray
    starts: np.ndarray
    ends: np.ndarray
    _start_indices: np.ndarray
    _end_indices: np.ndarray

    def __len__(self):
        return len(self.starts)

    @classmethod
    def create(cls, scene, src, dst, image, directed):
        snapshot = scene._snapshot
        n = len(snapshot.positions)
        src, dst = np.atleast_1d(src), np.atleast_1d(dst)
        count = len(src)
        src = _array(src, (count,), "src", integer=True)
        dst = _array(dst, (count,), "dst", integer=True)
        if ((src < 0) | (src >= n) | (dst < 0) | (dst >= n)).any():
            raise ValueError("Edge index out of bounds.")
        if image is None:
            image = np.zeros((count, 3), dtype=int)
        shift = _array(np.atleast_2d(image) if count else image, (count, 3), "image", integer=True)
        if shift[:, ~np.array(snapshot.pbc)].any():
            raise ValueError("Non-zero image on a non-periodic axis.")
        if ((src == dst) & (shift == 0).all(axis=1)).any():
            raise ValueError("Zero-length self-loop.")
        tiles = scene._tiles
        if count * len(tiles) > MAX_CYLINDERS:
            raise ValueError("Expanded edge table exceeds the cylinder budget.")
        rows = np.tile(np.arange(count), len(tiles))
        tile_ids = np.repeat(np.arange(len(tiles)), count)
        start_ids = tile_ids * n + src[rows]
        starts = scene._positions[start_ids]
        end_images = tiles[tile_ids] + shift[rows]
        ends = snapshot.positions[dst[rows]]
        if snapshot.cell is not None:
            ends += end_images @ snapshot.cell

        # For explicit off-display endpoints, use the destination style in
        # the source tile. Product order in StructureSnapshot.tiles is C order.
        shape = tiles[-1] + 1
        inside = ((end_images >= 0) & (end_images < shape)).all(axis=1)
        end_tiles = tile_ids.copy()
        end_tiles[inside] = np.ravel_multi_index(end_images[inside].T, shape)
        end_ids = end_tiles * n + dst[rows]
        _segments(starts, ends)
        return cls(
            scene,
            src.copy(),
            dst.copy(),
            shift.copy(),
            directed,
            rows,
            starts,
            ends,
            start_ids,
            end_ids,
        )

    def trimmed(self, clearance):
        delta = self.ends - self.starts
        lengths = np.linalg.norm(delta, axis=1)
        if clearance == "atoms":
            atoms = self.scene.atoms
            radii = atoms.radii * atoms.visible * (atoms.opacity > 0.0001)
            before, after = radii[self._start_indices], radii[self._end_indices]
        else:
            before = after = float(clearance)
            if not np.isfinite(before) or before < 0:
                raise ValueError("clearance must be 'atoms' or a non-negative distance.")
        if (lengths - before - after < 1e-10).any():
            raise ValueError("Edge clearance leaves no visible segment.")
        unit = delta / lengths[:, None]
        starts = self.starts + unit * np.asarray(before).reshape(-1, 1)
        ends = self.ends - unit * np.asarray(after).reshape(-1, 1)
        return starts, ends


class _Between:
    def __init__(self, scene):
        self.scene = scene

    def between(self, edges: EdgeTable, *, clearance=0.0, **style):
        if edges.scene is not self.scene:
            raise ValueError("Edge table belongs to a different scene.")
        starts, ends = edges.trimmed(clearance)
        self._add(starts, ends, source=(len(edges.src), edges.source_edge_index), **style)

    def __call__(self, starts, ends, **style):
        self._add(*_segments(starts, ends), source=None, **style)


class Cylinders(_Between):
    def _add(
        self,
        starts,
        ends,
        *,
        source,
        radius=0.1,
        color="#808080",
        start_color=None,
        end_color=None,
        opacity=1.0,
    ):
        n = len(starts)
        radii = values(radius, n, "radius", source=source)
        left, alphas = _styles(color if start_color is None else start_color, opacity, n, source)
        right, other = _styles(color if end_color is None else end_color, opacity, n, source)
        if not np.array_equal(alphas, other):
            raise ValueError("Cylinder endpoints must share one opacity.")
        self.scene._cylinders.extend(
            [
                Cylinder(
                    start=starts[i].tolist(),
                    end=ends[i].tolist(),
                    radius=radii[i],
                    startColor=left[i],
                    endColor=right[i],
                    opacity=alphas[i],
                )
                for i in range(n)
            ]
        )


class Arrows(_Between):
    def _add(
        self,
        starts,
        ends,
        *,
        source,
        radius=0.05,
        head_radius=None,
        head_length=None,
        color="#202020",
        opacity=1.0,
    ):
        n = len(starts)
        radii = values(radius, n, "radius", source=source)
        heads = (
            radii * 2
            if head_radius is None
            else values(head_radius, n, "head_radius", source=source)
        )
        lengths = (
            np.minimum(radii * 4, np.linalg.norm(ends - starts, axis=1) * 0.35)
            if head_length is None
            else values(head_length, n, "head_length", source=source)
        )
        rgb, alphas = _styles(color, opacity, n, source)
        self.scene._arrows.extend(
            [
                Arrow(
                    start=starts[i].tolist(),
                    end=ends[i].tolist(),
                    shaftRadius=radii[i],
                    headRadius=heads[i],
                    headLength=lengths[i],
                    color=rgb[i],
                    opacity=alphas[i],
                )
                for i in range(n)
            ]
        )


class Primitives:
    def __init__(self):
        self._spheres = []
        self._cylinders = []
        self._arrows = []
        self._meshes = []
        self._lines = []
        self._labels = []
        self.arrows = Arrows(self)
        self.cylinders = Cylinders(self)

    def spheres(self, centers, *, radius=0.4, color="#808080", opacity=1.0):
        points = _points(centers)
        n = len(points)
        radii = values(radius, n, "radius")
        rgb, alpha = _styles(color, opacity, n)
        self._spheres.extend(
            [
                Sphere(center=points[i].tolist(), radius=radii[i], color=rgb[i], opacity=alpha[i])
                for i in range(n)
            ]
        )

    def lines(self, starts, ends, *, width_px=1.5, color="#202020", opacity=1.0, dash=None):
        a, b = _segments(starts, ends)
        n = len(a)
        widths = values(width_px, n, "width_px")
        rgb, alpha = _styles(color, opacity, n)
        if isinstance(dash, (tuple, list)):
            length, gap = dash
            dash = dict(length=length, gap=gap)
        self._lines.extend(
            [
                Line(
                    start=a[i].tolist(),
                    end=b[i].tolist(),
                    widthPx=widths[i],
                    color=rgb[i],
                    opacity=alpha[i],
                    dash=dash,
                )
                for i in range(n)
            ]
        )

    def labels(
        self,
        positions,
        texts,
        *,
        offset_px=(10, -10),
        font_size_px=22,
        color="#202020",
        opacity=1.0,
        align="left",
    ):
        points = _points(positions)
        n = len(points)
        rgb, alpha = _styles(color, opacity, n)
        sizes = values(font_size_px, n, "font_size_px")
        strings = values(texts, n, "texts", kind="text")
        alignments = values(align, n, "align", kind="text")
        offsets = np.asarray(offset_px)
        if offsets.shape == (2,):
            offsets = np.broadcast_to(offsets, (n, 2))
        offsets = _array(offsets, (n, 2), "offset_px")
        self._labels.extend(
            [
                Label(
                    anchor=points[i].tolist(),
                    text=strings[i],
                    offsetPx=offsets[i].tolist(),
                    fontSizePx=sizes[i],
                    color=rgb[i],
                    opacity=alpha[i],
                    align=alignments[i],
                )
                for i in range(n)
            ]
        )

    def mesh(self, vertices, triangles, *, color="#808080", opacity=1.0, edges=None):
        rgb, alpha = _styles(color, opacity, 1)
        indices = _array(triangles, (len(triangles), 3), "triangles", integer=True)
        if isinstance(edges, dict):
            edges = {"color": "#202020", "opacity": 1.0, "widthPx": 1.5, **edges}
            if "width_px" in edges:
                edges["widthPx"] = edges.pop("width_px")
        self._meshes.append(
            Mesh(
                vertices=_points(vertices).tolist(),
                triangles=indices.tolist(),
                color=rgb[0],
                opacity=alpha[0],
                depthMode="shell",
                edges=edges,
            )
        )

    def polygon(self, vertices, *, color="#808080", opacity=1.0, edges=None):
        points = _points(vertices)
        if len(points) < 3:
            raise ValueError("Polygon requires at least three vertices.")
        vectors = np.roll(points, -1, axis=0) - points
        normal = frame_from_edges(vectors[0], vectors[1])[2]
        if np.max(np.abs((points - points[0]) @ normal)) > 1e-8:
            raise ValueError("Polygon must be planar.")
        following = np.roll(vectors, -1, axis=0)
        turns = np.cross(vectors, following) @ normal
        # A star polygon can turn consistently but wind more than once.
        angles = np.arctan2(turns, np.sum(vectors * following, axis=1))
        if (turns <= 1e-10).any() or not np.isclose(angles.sum(), 2 * np.pi):
            raise ValueError("Expected a convex polygon in boundary order.")
        triangles = [[0, i, i + 1] for i in range(1, len(points) - 1)]
        self.mesh(points, triangles, color=color, opacity=opacity, edges=edges)
