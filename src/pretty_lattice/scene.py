"""Programmable Cartesian scenes with optional atom and bond views."""

from __future__ import annotations

import re
from collections.abc import Mapping
from copy import deepcopy
from functools import partial
from itertools import product
from typing import TYPE_CHECKING, Any, Literal, Self

import numpy as np

from ._fonts import check_font_budget
from ._primitives import DashPattern, EdgeTable, Primitives
from ._structure import StructureSnapshot
from ._styles import AtomView, BondView, Color, Numeric
from .camera import Camera, Frame, _CrystalCamera
from .geometry import _array
from .legend import Legend, LegendEntry
from .palettes import element_color, element_radius
from .render_document import (
    Cylinder,
    LegendLayout,
    LegendPosition,
    LegendSwatchSizing,
    RenderDocument,
    Sphere,
)
from .rendering import RenderResult, _render

if TYPE_CHECKING:
    from .structures.contract import BondAlgorithm


def _background(value: str) -> str:
    if isinstance(value, str):
        if value in ("white", "black"):
            return "#ffffff" if value == "white" else "#000000"
        if value == "transparent" or re.fullmatch(r"#[0-9A-Fa-f]{6}", value):
            return value.lower()
    raise ValueError('Expected background "transparent", "white", "black", or "#RRGGBB".')


class Scene(Primitives):
    """Build a scene from a structure, Cartesian arrays or individual primitives."""

    def __init__(self):
        super().__init__()
        self.material = "modern-matte"
        self.lighting_scale = 1.0
        self.fog = None
        self.background = "#ffffff"
        self.frame = Frame.fit(1200, 900)
        self.camera = Camera.crystal(np.eye(3))
        self._populate(
            StructureSnapshot.create(np.empty((0, 3)), (), None, (False,) * 3), (1, 1, 1), None
        )

    def _populate(self, snapshot, repeat, bonding):
        self._snapshot = snapshot
        self._tiles = snapshot.tiles(repeat)
        self._images = np.repeat(self._tiles, len(snapshot.positions), axis=0)
        self._source_indices = np.tile(snapshot.source_index, len(self._tiles))
        self._positions = snapshot.positions[self._source_indices]
        self._elements = np.asarray(snapshot.elements, dtype=str)[self._source_indices]
        if self.cell is not None:
            self._positions += self._images @ self.cell
            if abs(np.linalg.det(self.cell)) >= 1e-10:
                self.camera = Camera.crystal(self.cell)
        self.atoms = AtomView(self)
        self._set_bonds(snapshot.bonds(self._tiles, bonding))

    def _set_bonds(self, pairs):
        self._pairs = np.array(pairs, dtype=int, copy=True).reshape(-1, 2)
        self.bonds = BondView(self)

    def copy(self) -> Self:
        """Copy the scene for independent edits, sharing immutable structure and asset bytes.

        For a moving slice, build the static geometry once and add one slice
        to a fresh copy per frame.
        """
        return deepcopy(self, {id(self._snapshot): self._snapshot})

    @property
    def background(self) -> str:
        """Canvas background as white, black, transparent or #RRGGBB."""
        return self._background

    @background.setter
    def background(self, value: str) -> None:
        self._background = _background(value)

    @property
    def cell(self):
        return self._snapshot.cell

    @property
    def pbc(self):
        return self._snapshot.pbc

    @classmethod
    def from_structure(
        cls,
        source,
        *,
        repeat=(1, 1, 1),
        boundary="inside",
        bonding: Literal["auto"] | BondAlgorithm | None = "auto",
        palette="vesta-soft",
        radius_model="uniform",
        radius_scale=0.4,
        wrap=False,
    ) -> Self:
        """Repeat input coordinates in the half-open range of display image indices.

        Use bonding=None for disordered sites. Each sphere shows the dominant
        species. The complete site occupancies are available in atoms.compositions.
        """
        if boundary != "inside":
            raise ValueError("Only boundary='inside' is supported.")
        snapshot = StructureSnapshot.read(source, wrap)
        scene = cls()
        scene._populate(snapshot, repeat, bonding)
        scene.atoms.set(
            radius=[element_radius(e, radius_model) * radius_scale for e in snapshot.elements],
            color=[element_color(e, palette) for e in snapshot.elements],
        )
        return scene

    @classmethod
    def from_arrays(
        cls,
        positions,
        elements=None,
        *,
        radii=None,
        colors=None,
        opacity=1.0,
        cell=None,
        pbc=(False, False, False),
        edges=None,
    ) -> Self:
        snapshot = StructureSnapshot.create(positions, elements, cell, pbc)
        scene = cls()
        scene._populate(snapshot, (1, 1, 1), None)
        if colors is None:
            colors = (
                "#808080" if elements is None else [element_color(e) for e in snapshot.elements]
            )
        scene.atoms.set(radius=radii, color=colors, opacity=opacity)
        if edges is not None and len(edges):
            pairs = _array(edges, (len(edges), 2), "edges", integer=True)
            scene.edges(pairs[:, 0], pairs[:, 1], directed=False)
            scene._set_bonds(pairs)
        return scene

    def edges(self, src, dst, image=None, directed=True) -> EdgeTable:
        """Preserve each source row, including periodic edges leaving the displayed cell."""
        return EdgeTable.create(self, src, dst, image, directed)

    def add_unit_cell(
        self,
        *,
        cell=None,
        origin=(0, 0, 0),
        width_px: Numeric = 1.5,
        color: Color = "#202020",
        opacity: Numeric = 1.0,
        dash: DashPattern | None = None,
    ) -> None:
        """Draw cell edges with line widths in final pixels and dash lengths in Å."""
        matrix = _array(self.cell if cell is None else cell, (3, 3), "cell")
        origin = _array(origin, (3,), "origin")
        starts, ends = [], []
        for bits in product((0, 1), repeat=3):
            start = origin + bits @ matrix
            for axis, bit in enumerate(bits):
                if not bit:
                    starts.append(start)
                    ends.append(start + matrix[axis])
        self.lines(starts, ends, width_px=width_px, color=color, opacity=opacity, dash=dash)

    def _atom_spheres(self):
        atoms = self.atoms
        return [
            Sphere(
                center=self._positions[i].tolist(),
                radius=atoms._radii[i],
                color=atoms._colors[i],
                opacity=atoms._opacity[i],
                shading=atoms._shading[i],
                **({"material": mat} if (mat := atoms._material[i]) else {}),
            )
            for i in np.flatnonzero(atoms._visible)
        ]

    def _bond_cylinders(self):
        bonds = self.bonds
        atoms = self.atoms
        result = []
        for k in np.flatnonzero(bonds._visible):
            i, j = self._pairs[k]
            if atoms._visible[i] and atoms._visible[j]:
                result.append(
                    Cylinder(
                        start=self._positions[i].tolist(),
                        end=self._positions[j].tolist(),
                        radius=bonds._radii[k],
                        startColor=bonds._colors[k] or atoms._colors[i],
                        endColor=bonds._colors[k] or atoms._colors[j],
                        opacity=bonds._opacity[k],
                        shading=bonds._shading[k],
                        **({"material": mat} if (mat := bonds._material[k]) else {}),
                    )
                )
        return result

    def _compiled_mesh_buffers(self):
        return [
            mb.model_copy(deep=True, update={"material": "glossy"})
            if auto and self.material == "modern-matte"
            else deepcopy(mb)
            for mb, auto in zip(self._mesh_buffers, self._isosurface_auto_material, strict=True)
        ]

    def legend(
        self,
        *,
        include_atoms: bool = True,
        layout: LegendLayout = "horizontal",
        position: LegendPosition | None = None,
        swatch_sizing: LegendSwatchSizing = "uniform",
        font_size_px: float | None = None,
        font=None,
        text_color: Color | None = None,
        background: str = "transparent",
        swatch_size_px: float | None = None,
        padding_px: float | None = None,
        gap_px: float | None = None,
        item_gap_px: float | None = None,
        text_gap_px: float | None = None,
    ) -> Legend:
        """Build an editable Legend from visible atoms and tagged scene primitives."""
        entries: list[LegendEntry] = []

        if include_atoms:
            atoms = self.atoms
            atom_groups: dict[tuple, list[float]] = {}
            atom_meta: dict[tuple, LegendEntry] = {}
            for i in np.flatnonzero(atoms._visible):
                opacity = float(atoms._opacity[i])
                tag = atoms._legend[i]
                if opacity <= 1e-4 or tag is False:
                    continue
                label = tag if isinstance(tag, str) else str(self._elements[i])
                if not label:
                    continue
                color = str(atoms._colors[i]) or "#808080"
                mat = str(atoms._material[i]) or self.material
                shading = str(atoms._shading[i])
                key = (label, color, round(opacity, 4), mat, shading)
                if key not in atom_groups:
                    atom_groups[key] = []
                    atom_meta[key] = LegendEntry(
                        label=label,
                        kind="sphere",
                        color=color,
                        opacity=opacity,
                        material=mat,  # type: ignore[arg-type]
                        shading=shading,  # type: ignore[arg-type]
                    )
                atom_groups[key].append(float(atoms._radii[i]))
            for key, entry in atom_meta.items():
                radii = atom_groups[key]
                median_r = float(np.median(radii))
                entries.append(
                    LegendEntry(
                        label=entry.label,
                        kind="sphere",
                        color=entry.color,
                        opacity=entry.opacity,
                        material=entry.material,
                        shading=entry.shading,
                        radius=median_r,
                    )
                )

        seen_extra: set[tuple] = set()
        bonds = self.bonds
        atoms = self.atoms
        for k in np.flatnonzero(bonds._visible):
            tag = bonds._legend[k]
            opacity = float(bonds._opacity[k])
            i, j = self._pairs[k]
            if not isinstance(tag, str) or opacity <= 1e-4:
                continue
            if not (atoms._visible[i] and atoms._visible[j]):
                continue
            left = str(bonds._colors[k] or atoms._colors[i])
            right = str(bonds._colors[k] or atoms._colors[j])
            if right != left:
                left, right = sorted((left, right))
            mat = str(bonds._material[k]) or self.material
            shading = str(bonds._shading[k])
            secondary = right if right != left else None
            sig = (
                tag,
                "line",
                left,
                secondary,
                round(opacity, 4),
                mat,
                shading,
                None,
                None,
                None,
                None,
                None,
            )
            if sig not in seen_extra:
                seen_extra.add(sig)
                entries.append(
                    LegendEntry(
                        label=tag,
                        kind="line",
                        color=left,
                        secondary_color=secondary,
                        opacity=opacity,
                        material=mat,  # type: ignore[arg-type]
                        shading=shading,  # type: ignore[arg-type]
                    )
                )

        for record in self._legend_items:
            resolved = record.resolve(self.material)
            sig = (
                resolved.label,
                resolved.kind,
                resolved.color,
                resolved.secondary_color,
                round(resolved.opacity, 4),
                resolved.material,
                resolved.shading,
                resolved.edge_color,
                None if resolved.edge_opacity is None else round(resolved.edge_opacity, 4),
                None if resolved.edge_width_px is None else round(resolved.edge_width_px, 4),
                resolved.dash,
                None if resolved.line_width is None else round(resolved.line_width, 4),
            )
            if sig not in seen_extra:
                seen_extra.add(sig)
                entries.append(resolved)

        return Legend(
            entries,
            layout=layout,
            position=position,
            swatch_sizing=swatch_sizing,
            font_size_px=font_size_px,
            font=font,
            text_color=text_color,
            background=background,
            swatch_size_px=swatch_size_px,
            padding_px=padding_px,
            gap_px=gap_px,
            item_gap_px=item_gap_px,
            text_gap_px=text_gap_px,
        )

    def compile(
        self,
        *,
        format="png",
        supersampling=2,
        mesh_quality="high",
        frame=None,
        background=None,
        legend: bool | Legend | Mapping[str, Any] | None = None,
    ) -> RenderDocument:
        camera = self.camera
        if isinstance(camera, _CrystalCamera):
            camera = camera.resolve(self.cell)
        fog = self.fog
        if isinstance(fog, (tuple, list)):
            start, amount = fog
            fog = dict(start=start, amount=amount)
        font_assets = dict(self._font_assets)
        extra: dict[str, Any] = {}
        if legend is not None and legend is not False:
            if legend is True:
                legend_obj = self.legend()
            elif isinstance(legend, Legend):
                legend_obj = legend
            elif isinstance(legend, Mapping):
                legend_obj = self.legend(**legend)
            else:
                raise TypeError("Expected legend to be bool, Legend, mapping of options, or None.")
            doc_legend, legend_fonts = legend_obj.to_document_legend()
            if legend_fonts:
                font_assets.update(legend_fonts)
                check_font_budget(font_assets)
            extra["legend"] = doc_legend
        return (
            RenderDocument(
                version=1,
                camera=deepcopy(camera),
                frame=self.frame if frame is None else frame,
                background=self.background if background is None else _background(background),
                material=self.material,
                lighting=dict(intensityScale=self.lighting_scale),
                fog=fog,
                spheres=self._atom_spheres() + deepcopy(self._spheres),
                cylinders=self._bond_cylinders() + deepcopy(self._cylinders),
                arrows=deepcopy(self._arrows),
                meshes=deepcopy(self._meshes),
                meshBuffers=self._compiled_mesh_buffers(),
                slices=deepcopy(self._slices),
                lines=deepcopy(self._lines),
                labels=deepcopy(self._labels),
                export=dict(format=format, supersampling=supersampling, meshQuality=mesh_quality),
                **extra,
            )
            .with_font_assets(font_assets)
            .with_buffer_assets(self._buffer_assets)
        )

    def render(
        self,
        output=None,
        *,
        format=None,
        frame=None,
        size=None,
        pixels_per_angstrom=None,
        padding_px=48,
        background=None,
        legend: bool | Legend | Mapping[str, Any] | None = None,
        supersampling=2,
        mesh_quality="high",
        backend="auto",
        browser=None,
        timeout=120,
        no_daemon=False,
    ) -> RenderResult:
        """Render PNG or PDF. Override background with white, black, transparent or #RRGGBB."""
        from .render_client import render_document

        render = partial(
            render_document, backend=backend, browser=browser, timeout=timeout, no_daemon=no_daemon
        )
        return _render(
            self,
            output,
            render,
            format=format,
            frame=frame,
            size=size,
            pixels_per_angstrom=pixels_per_angstrom,
            padding_px=padding_px,
            background=background,
            legend=legend,
            supersampling=supersampling,
            mesh_quality=mesh_quality,
        )
