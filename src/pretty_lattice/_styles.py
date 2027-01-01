"""Broadcast scalar or per-item inputs and style subsets of display instances."""

from __future__ import annotations

import re
from collections.abc import Sequence
from typing import Self

import numpy as np

from ._structure import _frozen
from .render_document import MATERIAL_PRESETS, MaterialPreset, Shading

type Numeric = float | Sequence[float] | np.ndarray
type Color = str | Sequence[str] | Sequence[float] | Sequence[Sequence[float]] | np.ndarray
type Shadings = Shading | Sequence[Shading] | np.ndarray
type Materials = MaterialPreset | None | Sequence[MaterialPreset | None] | np.ndarray
type LegendTags = str | bool | None | Sequence[str | bool | None] | np.ndarray

_UNSET = object()


def values(value, count, name, *, source=None, kind="number"):
    a = np.asarray(value)
    if a.ndim == 0:
        a = np.full(count, a.item(), dtype=a.dtype)
    elif source is not None and len(a) == source[0] and len(a) != count:
        a = a[source[1]]
    if a.shape != (count,):
        raise ValueError(f"Expected {count} values for {name}.")
    if kind == "number":
        if a.dtype.kind not in "iuf" or not np.isfinite(a).all():
            raise ValueError(f"Expected finite numbers for {name}.")
        if name == "opacity":
            if ((a < 0) | (a > 1)).any():
                raise ValueError("opacity must be in [0, 1].")
        elif (a <= 0).any():
            raise ValueError(f"{name} must be positive.")
        return a.astype(float)
    if kind == "bool" and a.dtype.kind != "b":
        raise ValueError(f"Expected booleans for {name}.")
    if kind == "text" and a.dtype.kind != "U":
        raise ValueError(f"Expected strings for {name}.")
    return a


def colors(value, count, source=None):
    """Convert normalized RGB(A) to wire hex and a separate alpha multiplier."""
    a = np.asarray(value)
    if count == 0 and a.shape == (0,):
        return np.empty(0, dtype="U7"), None
    if a.dtype.kind == "U":
        names = values(a, count, "color", source=source, kind="text")
        if any(not re.fullmatch(r"#[0-9a-fA-F]{6}", s) for s in names):
            raise ValueError("Expected #RRGGBB colors.")
        return np.char.lower(names), None
    if a.ndim == 1 and a.size in (3, 4):
        a = np.broadcast_to(a, (count, len(a)))
    elif a.ndim == 2 and source is not None and len(a) == source[0] and len(a) != count:
        a = a[source[1]]
    if (
        a.shape not in ((count, 3), (count, 4))
        or a.dtype.kind not in "fiu"
        or not np.isfinite(a).all()
        or ((a < 0) | (a > 1)).any()
    ):
        raise ValueError(f"Expected {count} RGB or RGBA colors in [0, 1].")
    a = a.astype(np.float64, copy=False)
    rgb = np.rint(a[:, :3] * 255).astype(np.uint8)
    hex_colors = np.array(["#" + row.tobytes().hex() for row in rgb], dtype="U7")
    return hex_colors, a[:, 3] if a.shape[1] == 4 else None


def shadings(value: Shadings, count: int, source=None) -> np.ndarray:
    modes = values(value, count, "shading", source=source, kind="text")
    if not np.isin(modes, ("lit", "unlit")).all():
        raise ValueError("Expected shading 'lit' or 'unlit'.")
    return modes


def materials(value: Materials, count: int, source=None) -> np.ndarray:
    """Validate optional per-item material presets; empty string denotes scene inheritance."""
    if isinstance(value, np.ndarray) and value.ndim == 0:
        value = value.item()
    if value is None:
        return np.full(count, "", dtype="U13")
    if isinstance(value, str):
        if value not in MATERIAL_PRESETS:
            raise ValueError(f"Expected material in {MATERIAL_PRESETS} or None.")
        return np.full(count, value, dtype="U13")
    raw = np.asarray(value, dtype=object)
    if raw.ndim == 1 and source is not None and len(raw) == source[0] and len(raw) != count:
        raw = raw[source[1]]
    if raw.shape != (count,):
        raise ValueError(f"Expected {count} values for material.")
    out = np.empty(count, dtype="U13")
    for idx, item in enumerate(raw):
        if item is None:
            out[idx] = ""
        elif isinstance(item, str) and item in MATERIAL_PRESETS:
            out[idx] = item
        else:
            raise ValueError(f"Expected material in {MATERIAL_PRESETS} or None.")
    return out


def legend_tags(value: LegendTags, count: int, source=None) -> np.ndarray:
    """Validate optional per-item legend tags: str label, False to hide, True/None for auto."""

    def normalize(item):
        if item is None or item is True:
            return None
        if item is False:
            return False
        if isinstance(item, str):
            if not item.strip():
                raise ValueError("legend label must be a non-empty string.")
            return item
        raise ValueError("Expected legend to be a non-empty string, bool, or None.")

    if isinstance(value, np.ndarray) and value.ndim == 0:
        value = value.item()
    if value is None or isinstance(value, (bool, str)):
        return np.full(count, normalize(value), dtype=object)
    raw = np.asarray(value, dtype=object)
    if raw.ndim == 1 and source is not None and len(raw) == source[0] and len(raw) != count:
        raw = raw[source[1]]
    if raw.shape != (count,):
        raise ValueError(f"Expected {count} values for legend.")
    out = np.empty(count, dtype=object)
    for idx, item in enumerate(raw):
        out[idx] = normalize(item)
    return out


class _View:
    def __init__(self, scene, indices=None):
        self._scene = scene
        self._indices = np.arange(self._count()) if indices is None else indices
        if indices is None:
            self._radii = np.full(len(self), self._default_radius)
            self._colors = np.full(len(self), "", dtype="U7")
            self._opacity = np.ones(len(self))
            self._shading = np.full(len(self), "lit", dtype="U5")
            self._material = np.full(len(self), "", dtype="U13")
            self._visible = np.ones(len(self), dtype=bool)
            self._legend = np.full(len(self), None, dtype=object)

    def __len__(self):
        return len(self._indices)

    @property
    def radii(self):
        return self._root._radii[self._indices]

    @property
    def colors(self):
        return self._root._colors[self._indices]

    @property
    def opacity(self):
        return self._root._opacity[self._indices]

    @property
    def shading(self):
        return self._root._shading[self._indices]

    @property
    def material(self) -> tuple[MaterialPreset | None, ...]:
        """Per-item material override, or None when inheriting scene.material."""
        return tuple(m or None for m in self._root._material[self._indices])

    @property
    def visible(self):
        return self._root._visible[self._indices]

    @property
    def legend(self) -> tuple[str | bool | None, ...]:
        """Per-item legend tag: explicit label, False to hide, or None for default."""
        return tuple(self._root._legend[self._indices])

    def _source(self):
        return None

    def where(self, *, mask=None, element=None):
        keep = np.ones(len(self), dtype=bool)
        if mask is not None:
            keep &= values(mask, len(self), "mask", kind="bool", source=self._source())
        if element is not None:
            keep &= self._matches(element)
        return type(self)(self._scene, self._indices[keep])

    def set(
        self,
        *,
        radius: Numeric | None = None,
        color: Color | None = None,
        opacity: Numeric | None = None,
        visible: bool | Sequence[bool] | np.ndarray | None = None,
        shading: Shadings | None = None,
        material: Materials = _UNSET,
        legend: LegendTags = _UNSET,
    ) -> Self:
        """Style selected atoms or bonds, leaving omitted properties unchanged.

        Radius is in Å. Supply #RRGGBB or normalized RGB(A) colors and opacity
        in 0..1. Use material=<preset> to override scene.material (or None to
        inherit), shading="unlit" for colors independent of lighting, and
        legend="Name" (or False to omit) to assign semantic legend labels.
        """
        n, source = len(self), self._source()
        updates = {}
        if radius is not None:
            updates["_radii"] = values(radius, n, "radius", source=source)
        if color is not None:
            updates["_colors"], alpha = colors(color, n, source)
            if alpha is not None:
                opacity = (
                    alpha
                    if opacity is None
                    else values(opacity, n, "opacity", source=source) * alpha
                )
        if opacity is not None:
            updates["_opacity"] = values(opacity, n, "opacity", source=source)
        if shading is not None:
            updates["_shading"] = shadings(shading, n, source)
        if material is not _UNSET:
            updates["_material"] = materials(material, n, source)
        if visible is not None:
            updates["_visible"] = values(visible, n, "visible", kind="bool", source=source)
        if legend is not _UNSET:
            updates["_legend"] = legend_tags(legend, n, source)
        for attr, data in updates.items():
            getattr(self._root, attr)[self._indices] = data
        return self

    style = set

    def hide(self):
        return self.set(visible=False)

    def show(self):
        return self.set(visible=True)


class AtomView(_View):
    _default_radius = 0.4

    def _count(self):
        return len(self._scene._positions)

    @property
    def _root(self):
        return self._scene.atoms

    def _source(self):
        return len(self._scene._snapshot.positions), self.source_indices

    def _matches(self, element):
        return np.isin(self.elements, element)

    @property
    def elements(self):
        return self._scene._elements[self._indices]

    @property
    def species(self):
        """Highest-occupancy species, including any oxidation state."""
        species = np.asarray(self._scene._snapshot.species, dtype=str)
        return _frozen(species[self.source_indices])

    @property
    def occupancies(self):
        """Total occupancy of each displayed site."""
        return _frozen(self._scene._snapshot.occupancies[self.source_indices])

    @property
    def compositions(self):
        """Read-only species to occupancy mappings, shared by periodic images."""
        compositions = self._scene._snapshot.compositions
        return tuple(compositions[i] for i in self.source_indices)

    @property
    def positions(self):
        return self._scene._positions[self._indices]

    @property
    def images(self):
        return self._scene._images[self._indices]

    @property
    def source_indices(self):
        return self._scene._source_indices[self._indices]


class BondView(_View):
    _default_radius = 0.1

    def _count(self):
        return len(self._scene._pairs)

    @property
    def _root(self):
        return self._scene.bonds

    @property
    def pairs(self):
        return self._scene._pairs[self._indices]

    def _matches(self, element):
        return np.isin(self._scene._elements[self.pairs], element).any(axis=1)
