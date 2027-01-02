"""Cartesian batches and explicit, ordered periodic edge tables."""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING, Literal

import numpy as np
from numpy.typing import ArrayLike

from ._fonts import check_font_budget, read_font
from ._mesh_diagnostics import warn_mesh_normals
from ._styles import Color, Materials, Numeric, Shadings, colors, materials, shadings, values
from ._volumetric import VolumePrimitives
from .geometry import HullTopology, _array, convex_hull, frame_from_edges
from .legend import LegendEntry, _SceneLegendRecord
from .render_document import (
    MAX_CYLINDERS,
    Arrow,
    Cylinder,
    Dash,
    HorizontalAlign,
    Label,
    Line,
    MaterialPreset,
    Mesh,
    MeshEdges,
    Shading,
    Sphere,
    VerticalAlign,
)

if TYPE_CHECKING:
    from .scene import Scene


type DashPattern = tuple[float, float] | list[float] | dict[str, float] | Dash
type EdgeStyle = dict[str, float | str] | MeshEdges
type Clearance = float | Literal["atoms"]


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

    def trimmed(self, clearance: Clearance):
        if clearance == "atoms":
            atoms = self.scene.atoms
            radii = atoms.radii * atoms.visible * (atoms.opacity > 0.0001)
            return _trim(
                self.starts, self.ends, radii[self._start_indices], radii[self._end_indices]
            )
        return _trim(self.starts, self.ends, clearance)


def _trim(starts, ends, before, after=None):
    if after is None:
        before = after = float(before)
        if not np.isfinite(before) or before < 0:
            raise ValueError("clearance must be a non-negative distance.")
        if before == 0:
            return starts, ends
    delta = ends - starts
    lengths = np.linalg.norm(delta, axis=1)
    if (lengths - before - after < 1e-10).any():
        raise ValueError("Edge clearance leaves no visible segment.")
    unit = delta / lengths[:, None]
    return (
        starts + unit * np.asarray(before).reshape(-1, 1),
        ends - unit * np.asarray(after).reshape(-1, 1),
    )


class _Between:
    def __init__(self, scene):
        self.scene = scene

    def _segments_for(self, edges: EdgeTable, clearance: Clearance):
        if edges.scene is not self.scene:
            raise ValueError("Edge table belongs to a different scene.")
        starts, ends = edges.trimmed(clearance)
        return starts, ends, (len(edges.src), edges.source_edge_index)


def _check_legend_label(legend: str | None) -> str | None:
    if legend is None:
        return None
    if not isinstance(legend, str) or not legend.strip():
        raise ValueError("legend must be a non-empty string.")
    return legend


class Cylinders(_Between):
    def __call__(
        self,
        starts: ArrayLike,
        ends: ArrayLike,
        *,
        radius: Numeric = 0.1,
        color: Color = "#808080",
        start_color: Color | None = None,
        end_color: Color | None = None,
        opacity: Numeric = 1.0,
        shading: Shadings = "lit",
        material: Materials = None,
        clearance: float = 0.0,
        legend: str | None = None,
    ) -> None:
        """Draw cylinders with radius and end clearance in Å, opacity in 0..1.

        Use #RRGGBB or normalized RGB(A). Endpoint colors override color and
        must share the same alpha.
        """
        a, b = _segments(starts, ends)
        self._add(
            *_trim(a, b, clearance),
            None,
            radius,
            color,
            start_color,
            end_color,
            opacity,
            shading,
            material,
            legend,
        )

    def between(
        self,
        edges: EdgeTable,
        *,
        radius: Numeric = 0.1,
        color: Color = "#808080",
        start_color: Color | None = None,
        end_color: Color | None = None,
        opacity: Numeric = 1.0,
        shading: Shadings = "lit",
        material: Materials = None,
        clearance: Clearance = 0.0,
        legend: str | None = None,
    ) -> None:
        """Draw edge cylinders with radius in Å and opacity in 0..1.

        Use #RRGGBB or normalized RGB(A) colors. Trim both ends by clearance
        in Å or use "atoms" to stop at the visible atom surfaces.
        """
        self._add(
            *self._segments_for(edges, clearance),
            radius,
            color,
            start_color,
            end_color,
            opacity,
            shading,
            material,
            legend,
        )

    def _add(
        self,
        starts,
        ends,
        source,
        radius,
        color,
        start_color,
        end_color,
        opacity,
        shading,
        material,
        legend,
    ):
        label = _check_legend_label(legend)
        n = len(starts)
        modes = shadings(shading, n, source)
        mats = materials(material, n, source)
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
                    shading=modes[i],
                    **({"material": mats[i]} if mats[i] else {}),
                )
                for i in range(n)
            ]
        )
        if label is not None and n:
            seen_batch: set[tuple] = set()
            for i in range(n):
                if float(alphas[i]) <= 1e-4:
                    continue
                c0, c1 = str(left[i]), str(right[i])
                secondary = c1 if c1 != c0 else None
                mat_i, mode_i = str(mats[i]), str(modes[i])
                key = (c0, secondary, round(float(alphas[i]), 4), mat_i, mode_i)
                if key in seen_batch:
                    continue
                seen_batch.add(key)
                self.scene._legend_items.append(
                    _SceneLegendRecord(
                        LegendEntry(
                            label=label,
                            kind="line",
                            color=c0,
                            secondary_color=secondary,
                            opacity=float(alphas[i]),
                            material=mat_i or "modern-matte",  # type: ignore[arg-type]
                            shading=mode_i,  # type: ignore[arg-type]
                        ),
                        inherit_material=not mat_i,
                    )
                )


class Arrows(_Between):
    def __call__(
        self,
        starts: ArrayLike,
        ends: ArrayLike,
        *,
        radius: Numeric = 0.05,
        head_radius: Numeric | None = None,
        head_length: Numeric | None = None,
        color: Color = "#202020",
        opacity: Numeric = 1.0,
        shading: Shadings = "lit",
        material: Materials = None,
        legend: str | None = None,
    ) -> None:
        """Draw arrows from starts to tips. Shaft and head dimensions are in Å.

        Use #RRGGBB or normalized RGB(A) colors and opacity in 0..1.
        """
        self._add(
            *_segments(starts, ends),
            None,
            radius,
            head_radius,
            head_length,
            color,
            opacity,
            shading,
            material,
            legend,
        )

    def between(
        self,
        edges: EdgeTable,
        *,
        radius: Numeric = 0.05,
        head_radius: Numeric | None = None,
        head_length: Numeric | None = None,
        color: Color = "#202020",
        opacity: Numeric = 1.0,
        shading: Shadings = "lit",
        material: Materials = None,
        clearance: Clearance = "atoms",
        legend: str | None = None,
    ) -> None:
        """Draw arrows along edges, trimmed to visible atom surfaces by default.

        Shaft radius, head dimensions and numeric clearance are in Å. Set
        clearance=0 for full edges. Use #RRGGBB or normalized RGB(A) colors
        and opacity in 0..1.
        """
        self._add(
            *self._segments_for(edges, clearance),
            radius,
            head_radius,
            head_length,
            color,
            opacity,
            shading,
            material,
            legend,
        )

    def _add(
        self,
        starts,
        ends,
        source,
        radius,
        head_radius,
        head_length,
        color,
        opacity,
        shading,
        material,
        legend,
    ):
        label = _check_legend_label(legend)
        n = len(starts)
        modes = shadings(shading, n, source)
        mats = materials(material, n, source)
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
                    shading=modes[i],
                    **({"material": mats[i]} if mats[i] else {}),
                )
                for i in range(n)
            ]
        )
        if label is not None and n:
            seen_batch: set[tuple] = set()
            for i in range(n):
                if float(alphas[i]) <= 1e-4:
                    continue
                c0, mat_i, mode_i = str(rgb[i]), str(mats[i]), str(modes[i])
                key = (c0, round(float(alphas[i]), 4), mat_i, mode_i)
                if key in seen_batch:
                    continue
                seen_batch.add(key)
                self.scene._legend_items.append(
                    _SceneLegendRecord(
                        LegendEntry(
                            label=label,
                            kind="arrow",
                            color=c0,
                            opacity=float(alphas[i]),
                            material=mat_i or "modern-matte",  # type: ignore[arg-type]
                            shading=mode_i,  # type: ignore[arg-type]
                        ),
                        inherit_material=not mat_i,
                    )
                )


class Primitives(VolumePrimitives):
    def __init__(self):
        super().__init__()
        self._spheres = []
        self._cylinders = []
        self._arrows = []
        self._meshes = []
        self._lines = []
        self._labels = []
        self._legend_items: list[_SceneLegendRecord] = []
        self._font_assets: dict[str, bytes] = {}
        self.arrows = Arrows(self)
        self.cylinders = Cylinders(self)

    def spheres(
        self,
        centers: ArrayLike,
        *,
        radius: Numeric = 0.4,
        color: Color = "#808080",
        opacity: Numeric = 1.0,
        shading: Shadings = "lit",
        material: Materials = None,
        legend: str | None = None,
    ) -> None:
        """Draw spheres with radii in Å, #RRGGBB or normalized RGB(A), opacity in 0..1."""
        label = _check_legend_label(legend)
        points = _points(centers)
        n = len(points)
        modes = shadings(shading, n)
        mats = materials(material, n)
        radii = values(radius, n, "radius")
        rgb, alpha = _styles(color, opacity, n)
        self._spheres.extend(
            [
                Sphere(
                    center=points[i].tolist(),
                    radius=radii[i],
                    color=rgb[i],
                    opacity=alpha[i],
                    shading=modes[i],
                    **({"material": mats[i]} if mats[i] else {}),
                )
                for i in range(n)
            ]
        )
        if label is not None and n:
            groups: dict[tuple, list[float]] = {}
            group_meta: dict[tuple, tuple[str, float, str, str]] = {}
            for i in range(n):
                if float(alpha[i]) <= 1e-4:
                    continue
                c0, mat_i, mode_i = str(rgb[i]), str(mats[i]), str(modes[i])
                key = (c0, round(float(alpha[i]), 4), mat_i, mode_i)
                if key not in groups:
                    groups[key] = []
                    group_meta[key] = (c0, float(alpha[i]), mat_i, mode_i)
                groups[key].append(float(radii[i]))
            for key, (c0, op_i, mat_i, mode_i) in group_meta.items():
                self._legend_items.append(
                    _SceneLegendRecord(
                        LegendEntry(
                            label=label,
                            kind="sphere",
                            color=c0,
                            opacity=op_i,
                            material=mat_i or "modern-matte",  # type: ignore[arg-type]
                            shading=mode_i,  # type: ignore[arg-type]
                            radius=float(np.median(groups[key])),
                        ),
                        inherit_material=not mat_i,
                    )
                )

    def lines(
        self,
        starts: ArrayLike,
        ends: ArrayLike,
        *,
        width_px: Numeric = 1.5,
        color: Color = "#202020",
        opacity: Numeric = 1.0,
        dash: DashPattern | None = None,
        legend: str | None = None,
    ) -> None:
        """Draw lines with width_px in final image pixels.

        Both distances in dash=(length, gap) are in world Ångströms.
        Use #RRGGBB or normalized RGB(A) colors and opacity in 0..1.
        """
        label = _check_legend_label(legend)
        a, b = _segments(starts, ends)
        n = len(a)
        widths = values(width_px, n, "width_px")
        rgb, alpha = _styles(color, opacity, n)
        dash_tuple = None
        if isinstance(dash, (tuple, list)):
            length, gap = dash
            dash = dict(length=length, gap=gap)
            dash_tuple = (float(length), float(gap))
        elif isinstance(dash, dict):
            dash_tuple = (float(dash["length"]), float(dash["gap"]))
        elif isinstance(dash, Dash):
            dash_tuple = (float(dash.length), float(dash.gap))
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
        if label is not None and n:
            seen_batch: set[tuple] = set()
            for i in range(n):
                if float(alpha[i]) <= 1e-4:
                    continue
                c0 = str(rgb[i])
                lw = float(np.clip(widths[i] / 2.5, 0.5, 2.2))
                key = (c0, round(float(alpha[i]), 4), round(lw, 4))
                if key in seen_batch:
                    continue
                seen_batch.add(key)
                self._legend_items.append(
                    _SceneLegendRecord(
                        LegendEntry(
                            label=label,
                            kind="line",
                            color=c0,
                            opacity=float(alpha[i]),
                            shading="unlit",
                            dash=dash_tuple,
                            line_width=lw,
                        ),
                        inherit_material=False,
                    )
                )

    def labels(
        self,
        positions: ArrayLike,
        texts: str | Sequence[str] | np.ndarray,
        *,
        font: str | Path | None = None,
        offset_px: ArrayLike = (0, 0),
        font_size_px: Numeric = 22,
        color: Color = "#202020",
        opacity: Numeric = 1.0,
        align: HorizontalAlign | Sequence[HorizontalAlign] | np.ndarray = "left",
        valign: VerticalAlign | Sequence[VerticalAlign] | np.ndarray = "baseline",
    ) -> None:
        """Place text at projected anchors plus offset_px=(right_px, down_px).

        Offset and font size are in final image pixels (default offset is (0, 0)).
        Use align="center" and valign="middle" for centered atom symbols, or pass
        offset_px=(10, -10) to float a label beside an atom. Colors are #RRGGBB or
        normalized RGB(A), opacity is in 0..1. A custom .ttf or .otf is copied
        when this is called.
        """
        points = _points(positions)
        n = len(points)
        rgb, alpha = _styles(color, opacity, n)
        sizes = values(font_size_px, n, "font_size_px")
        strings = values(texts, n, "texts", kind="text")
        alignments = values(align, n, "align", kind="text")
        vertical = values(valign, n, "valign", kind="text")
        offsets = np.asarray(offset_px)
        if offsets.shape == (2,):
            offsets = np.broadcast_to(offsets, (n, 2))
        offsets = _array(offsets, (n, 2), "offset_px")
        digest = None
        assets = self._font_assets
        if font is not None:
            digest, data = read_font(font)
            if n and digest not in assets:
                assets = {**assets, digest: data}
                check_font_budget(assets)
        font_kwargs = {"font": digest} if digest is not None else {}
        self._labels.extend(
            [
                Label(
                    anchor=points[i].tolist(),
                    text=strings[i],
                    offsetPx=offsets[i].tolist(),
                    fontSizePx=sizes[i],
                    **font_kwargs,
                    color=rgb[i],
                    opacity=alpha[i],
                    align=alignments[i],
                    valign=vertical[i],
                )
                for i in range(n)
            ]
        )
        self._font_assets = assets

    def mesh(
        self,
        vertices: ArrayLike,
        triangles: ArrayLike,
        *,
        color: Color = "#808080",
        opacity: float = 1.0,
        edges: EdgeStyle | None = None,
        edge_indices: ArrayLike | None = None,
        shading: Shading = "lit",
        material: MaterialPreset | None = None,
        normals: ArrayLike | None = None,
        flat_shading: bool = False,
        side: Literal["front", "double"] = "double",
        legend: str | None = None,
    ) -> None:
        """Draw indexed triangles. Vertices use Å and edge widths use px.

        With edges set, edge_indices selects explicit triangle edges (index pairs)
        instead of inferring creases. For a convex shell use polyhedron() to
        orient the faces and hide triangulation diagonals automatically.
        """
        label = _check_legend_label(legend)
        rgb, alpha = _styles(color, opacity, 1)
        mat = materials(material, 1)[0]
        indices = _array(triangles, (len(triangles), 3), "triangles", integer=True)
        if isinstance(edges, dict):
            edges = {"color": "#202020", "opacity": 1.0, "widthPx": 1.5, **edges}
            if "width_px" in edges:
                edges["widthPx"] = edges.pop("width_px")
        extra = {}
        if edge_indices is not None:
            pairs = _array(edge_indices, (len(edge_indices), 2), "edge_indices", integer=True)
            extra["edgeIndices"] = pairs.tolist()
        if normals is not None:
            extra["normals"] = _points(normals).tolist()
        if mat:
            extra["material"] = mat
        points = _points(vertices)
        mesh_obj = Mesh(
            vertices=points.tolist(),
            triangles=indices.tolist(),
            color=rgb[0],
            opacity=alpha[0],
            depthMode="shell",
            shading=shading,
            edges=edges,
            flatShading=flat_shading,
            side=side,
            **extra,
        )
        warn_mesh_normals(mesh_obj, self.material, points, indices)
        self._meshes.append(mesh_obj)
        if label is not None and len(mesh_obj.triangles):
            edge_obj = mesh_obj.edges
            edge_visible = edge_obj is not None and edge_obj.opacity > 1e-4
            if mesh_obj.opacity > 1e-4 or edge_visible:
                self._legend_items.append(
                    _SceneLegendRecord(
                        LegendEntry(
                            label=label,
                            kind="face",
                            color=mesh_obj.color,
                            opacity=mesh_obj.opacity,
                            material=str(mat) or "modern-matte",  # type: ignore[arg-type]
                            shading=mesh_obj.shading,
                            edge_color=edge_obj.color if edge_visible else None,
                            edge_opacity=edge_obj.opacity if edge_visible else None,
                            edge_width_px=edge_obj.widthPx if edge_visible else None,
                        ),
                        inherit_material=not mat,
                    )
                )

    def polyhedron(
        self,
        vertices: ArrayLike,
        *,
        topology: HullTopology | None = None,
        color: Color = "#808080",
        opacity: float = 1.0,
        edges: EdgeStyle | None = None,
        shading: Shading = "lit",
        material: MaterialPreset | None = None,
        flat_shading: bool = True,
        side: Literal["front", "double"] = "double",
        legend: str | None = None,
    ) -> None:
        """Draw the outward-facing convex hull of Cartesian positions in Å.

        Supply the ligand positions, including any periodic images. For a
        vibrating cage, pass topology=pl.geometry.convex_hull(reference) with
        vertices in that same order to preserve faces and edges across frames.
        Omit topology to rebuild the hull when coordination changes.
        """
        if topology is None:
            topology = convex_hull(vertices)
            vertices, triangles = topology.vertices, topology.triangles
        elif isinstance(topology, HullTopology):
            triangles = topology.triangles_for(vertices)
        else:
            raise TypeError("Expected topology from pl.geometry.convex_hull().")
        self.mesh(
            vertices,
            triangles,
            color=color,
            opacity=opacity,
            edges=edges,
            edge_indices=topology.edges if edges is not None else None,
            shading=shading,
            material=material,
            flat_shading=flat_shading,
            side=side,
            legend=legend,
        )

    def polygon(
        self,
        vertices: ArrayLike,
        *,
        color: Color = "#808080",
        opacity: float = 1.0,
        edges: EdgeStyle | None = None,
        shading: Shading = "lit",
        material: MaterialPreset | None = None,
        flat_shading: bool = False,
        side: Literal["front", "double"] = "double",
        legend: str | None = None,
    ) -> None:
        """Draw a planar convex polygon in boundary order. Vertices use Å and edge widths use px."""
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
        self.mesh(
            points,
            triangles,
            color=color,
            opacity=opacity,
            edges=edges,
            shading=shading,
            material=material,
            flat_shading=flat_shading,
            side=side,
            legend=legend,
        )
