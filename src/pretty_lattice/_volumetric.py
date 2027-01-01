"""Volume primitives are compiled eagerly, without retaining the source grid."""

from __future__ import annotations

import hashlib
import math
from collections.abc import Callable
from dataclasses import dataclass
from numbers import Real
from typing import Literal

import numpy as np
from numpy.typing import ArrayLike

from ._buffers import check_buffer_budget
from ._marching_cubes import extract
from ._slices import SliceSummary, rasterize
from ._styles import Color, colors, materials, values
from .geometry import _array
from .legend import LegendEntry, _SceneLegendRecord
from .render_document import MaterialPreset, MeshBuffer, Shading, SlicePlane
from .volume import Volume

type Bounds = tuple[tuple[float, float], tuple[float, float], tuple[float, float]]


@dataclass(frozen=True)
class IsosurfaceSummary:
    levels: tuple[float, ...]
    vertex_count: int
    triangle_count: int
    touched_boundary: bool
    warnings: tuple[str, ...]


class VolumePrimitives:
    def __init__(self):
        self._mesh_buffers: list[MeshBuffer] = []
        self._isosurface_auto_material: list[bool] = []
        self._slices: list[SlicePlane] = []
        self._buffer_assets: dict[str, bytes] = {}

    def _bounds(self, volume, bounds):
        if bounds is None:
            repeats = np.ones(3)
            if (
                all(volume.pbc)
                and self.cell is not None
                and np.allclose(volume.cell, self.cell, atol=1e-4)
                and np.allclose(volume.origin, 0, atol=1e-4)
            ):
                repeats = self._tiles[-1] + 1
            return np.column_stack([np.zeros(3), repeats])
        bounds = _array(bounds, (3, 2), "bounds")
        if (bounds[:, 0] >= bounds[:, 1]).any():
            raise ValueError("Expected increasing fractional bounds.")
        return bounds

    def isosurface(
        self,
        volume: Volume,
        *,
        level: float,
        bipolar: bool = False,
        inside: Literal["above", "below"] = "above",
        color: Color | None = None,
        negative_color: Color | None = None,
        opacity: float = 0.62,
        cap: bool | None = None,
        bounds: Bounds | None = None,
        side: Literal["auto", "front", "double"] = "auto",
        shading: Shading = "lit",
        material: MaterialPreset | None = None,
        flat_shading: bool = False,
        legend: str | tuple[str, str] | None = None,
    ) -> IsosurfaceSummary:
        """Extract a level in volume.unit. Bounds are fractional and may span many cells.

        When material is omitted, modern-matte scenes compile isosurfaces as
        "glossy" for clearer curved-surface depth; other scene materials are
        inherited directly.
        """
        if not isinstance(level, Real) or not math.isfinite(level) or (bipolar and level <= 0):
            raise ValueError("Expected a finite level, positive for bipolar surfaces.")
        if inside not in ("above", "below") or side not in ("auto", "front", "double"):
            raise ValueError("Invalid inside or side.")
        if legend is not None:
            if isinstance(legend, str):
                if not legend.strip():
                    raise ValueError("legend must be a non-empty string.")
            elif (
                isinstance(legend, tuple)
                and len(legend) == 2
                and all(isinstance(item, str) and item.strip() for item in legend)
            ):
                if not bipolar:
                    raise ValueError("A two-label legend tuple requires bipolar=True.")
            else:
                raise ValueError(
                    "Expected legend to be a non-empty string or "
                    "a (positive, negative) string pair."
                )
        mat = materials(material, 1)[0]
        if cap is None:
            cap = all(volume.pbc)
        bounds = self._bounds(volume, bounds)
        if color is None:
            color = "#ba9240" if bipolar else "#5060a0"
        levels = [(float(level), bipolar or inside == "above", color)]
        if bipolar:
            levels.append(
                (-float(level), False, "#247184" if negative_color is None else negative_color)
            )
        meshes, warnings = [], []
        assets = dict(self._buffer_assets)
        touched = False
        for threshold, above, style in levels:
            rgb, alpha = colors(style, 1)
            opacity_value = values(opacity, 1, "opacity")[0]
            surface = extract(volume, threshold, above, cap, bounds)
            if surface is None:
                warnings.append(f"No triangles at level {threshold:g} within the display bounds.")
                continue
            touched |= surface.touched_boundary
            if surface.touched_boundary and not cap and not any(volume.pbc):
                warnings.append(
                    f"Isosurface at level {threshold:g} clipped by the data box boundary."
                )
            mode = "front" if cap or not surface.touched_boundary else "double"
            data = surface.pack()
            digest = hashlib.sha256(data).hexdigest()
            meshes.append(
                MeshBuffer(
                    sha256=digest,
                    layout="p3f32-n3f32-i3u32-le",
                    meshOrigin=surface.origin.tolist(),
                    vertexCount=len(surface.positions),
                    triangleCount=len(surface.triangles),
                    color=rgb[0],
                    opacity=opacity_value * (1 if alpha is None else alpha[0]),
                    shading=shading,
                    side=mode if side == "auto" else side,
                    flatShading=flat_shading,
                    **({"material": mat} if mat else {}),
                )
            )
            assets[digest] = data
        check_buffer_budget(assets)
        self._mesh_buffers.extend(meshes)
        self._isosurface_auto_material.extend([not mat] * len(meshes))
        self._buffer_assets = assets
        if legend is not None:
            pos_rgb, pos_alpha = colors(levels[0][2], 1)
            op_val = float(values(opacity, 1, "opacity")[0])
            pos_op = op_val * (1.0 if pos_alpha is None else float(pos_alpha[0]))
            if isinstance(legend, tuple):
                neg_rgb, neg_alpha = colors(levels[1][2], 1)
                neg_op = op_val * (1.0 if neg_alpha is None else float(neg_alpha[0]))
                for label_text, rgb_val, op_item in (
                    (legend[0], str(pos_rgb[0]), pos_op),
                    (legend[1], str(neg_rgb[0]), neg_op),
                ):
                    self._legend_items.append(
                        _SceneLegendRecord(
                            LegendEntry(
                                label=label_text,
                                kind="isosurface",
                                color=rgb_val,
                                opacity=op_item,
                                material=str(mat) or "glossy",  # type: ignore[arg-type]
                                shading=shading,
                            ),
                            auto_isosurface_material=not mat,
                        )
                    )
            else:
                neg_hex = str(colors(levels[1][2], 1)[0][0]) if bipolar else None
                self._legend_items.append(
                    _SceneLegendRecord(
                        LegendEntry(
                            label=legend,
                            kind="isosurface",
                            color=str(pos_rgb[0]),
                            secondary_color=neg_hex,
                            opacity=pos_op,
                            material=str(mat) or "glossy",  # type: ignore[arg-type]
                            shading=shading,
                        ),
                        auto_isosurface_material=not mat,
                    )
                )
        return IsosurfaceSummary(
            tuple(item[0] for item in levels),
            sum(m.vertexCount for m in meshes),
            sum(m.triangleCount for m in meshes),
            touched,
            tuple(warnings),
        )

    def slice(
        self,
        volume: Volume,
        *,
        hkl: tuple[int, int, int] | None = None,
        through: ArrayLike = (0.5, 0.5, 0.5),
        origin: ArrayLike | None = None,
        u: ArrayLike | None = None,
        v: ArrayLike | None = None,
        bounds: Bounds | None = None,
        extent: Literal["tight", "box"] = "tight",
        cmap: str | Callable = "viridis",
        limits: tuple[float, float] | None = None,
        opacity: float = 1.0,
        resolution: int | tuple[int, int] | None = None,
        filter: Literal["linear", "nearest"] = "linear",
    ) -> SliceSummary:
        """Cut a Miller plane through fractional coordinates or sample a Cartesian patch in Å.

        Parallel Miller slices share axes. The default fits the intersection.
        Use extent="box" to keep the entire projected box in view with a
        constant texture size and scale while changing through.
        """
        if hkl is not None:
            bounds = self._bounds(volume, bounds)
        summary, plane, data = rasterize(
            volume,
            hkl=hkl,
            through=through,
            origin=origin,
            u=u,
            v=v,
            bounds=bounds,
            extent=extent,
            cmap=cmap,
            limits=limits,
            opacity=opacity,
            resolution=resolution,
            filter=filter,
        )
        assets = {**self._buffer_assets, plane.sha256: data}
        check_buffer_budget(assets)
        self._slices.append(plane)
        self._buffer_assets = assets
        return summary
