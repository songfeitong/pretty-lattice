"""Publication-ready discrete legends and standalone swatch icons."""

from __future__ import annotations

import math
import re
import time
from collections.abc import Iterator, Mapping, Sequence
from copy import deepcopy
from dataclasses import dataclass, replace
from functools import partial
from pathlib import Path
from typing import TYPE_CHECKING, Literal, Self

import numpy as np

from ._fonts import read_font
from ._styles import Color, colors, materials, shadings, values
from .render_document import (
    Dash,
    DocumentLegend,
    LegendDocument,
    LegendEntrySpec,
    LegendExport,
    LegendLayout,
    LegendPosition,
    LegendSwatchKind,
    LegendSwatchSizing,
    MaterialPreset,
    Shading,
)

if TYPE_CHECKING:
    from .render_protocol import Backend, RenderWarning

RELATIVE_SWATCH_SCALE_MIN = 0.65
RELATIVE_SWATCH_SCALE_MAX = 1.25
_RELATIVE_SWATCH_EXPONENT = 0.55


def _background(value: str) -> str:
    if isinstance(value, str):
        if value in ("white", "black"):
            return "#ffffff" if value == "white" else "#000000"
        if value == "transparent" or re.fullmatch(r"#[0-9A-Fa-f]{6}", value):
            return value.lower()
    raise ValueError('Expected background "transparent", "white", "black", or "#RRGGBB".')


def _single_color(value: Color, *, opacity: float = 1.0) -> tuple[str, float]:
    rgb, alpha = colors(value, 1)
    op = float(values(opacity, 1, "opacity")[0])
    return str(rgb[0]), op if alpha is None else op * float(alpha[0])


def _dash_tuple(dash) -> tuple[float, float] | None:
    if dash is None:
        return None
    if isinstance(dash, Dash):
        return (float(dash.length), float(dash.gap))
    if isinstance(dash, Mapping):
        length, gap = float(dash["length"]), float(dash["gap"])
    elif isinstance(dash, (tuple, list)) and len(dash) == 2:
        length, gap = float(dash[0]), float(dash[1])
    else:
        raise ValueError("Expected dash=(length, gap) with two positive numbers.")
    if not (math.isfinite(length) and math.isfinite(gap) and length > 0 and gap > 0):
        raise ValueError("Dash length and gap must be positive finite numbers.")
    return (length, gap)


def compute_relative_swatch_scales(radii: Sequence[float | None]) -> list[float]:
    """Map physical radii into a restrained visual range centered on their geometric mean."""
    valid = [r for r in radii if r is not None and math.isfinite(r) and r > 0]
    if len(valid) <= 1:
        return [1.0] * len(radii)
    if max(valid) / min(valid) <= 1.02:
        return [1.0] * len(radii)
    reference = math.exp(sum(math.log(r) for r in valid) / len(valid))
    scales = []
    for r in radii:
        if r is None or not math.isfinite(r) or r <= 0:
            scales.append(1.0)
        else:
            scaled = (r / reference) ** _RELATIVE_SWATCH_EXPONENT
            scales.append(min(RELATIVE_SWATCH_SCALE_MAX, max(RELATIVE_SWATCH_SCALE_MIN, scaled)))
    return scales


@dataclass(frozen=True)
class LegendEntry:
    """One labeled symbol in a discrete legend."""

    label: str
    kind: LegendSwatchKind = "sphere"
    color: str = "#808080"
    secondary_color: str | None = None
    opacity: float = 1.0
    material: MaterialPreset = "modern-matte"
    shading: Shading = "lit"
    radius: float | None = None
    scale: float | None = None
    edge_color: str | None = None
    edge_opacity: float | None = None
    edge_width_px: float | None = None
    dash: tuple[float, float] | None = None
    line_width: float | None = None

    def to_spec(self, *, resolved_scale: float = 1.0, label: str | None = None) -> LegendEntrySpec:
        scale = resolved_scale if self.scale is None else self.scale
        kwargs: dict[str, object] = {
            "label": self.label if label is None else label,
            "kind": self.kind,
            "color": self.color,
            "opacity": self.opacity,
            "material": self.material,
            "shading": self.shading,
            "scale": float(scale),
        }
        if self.secondary_color is not None:
            kwargs["secondaryColor"] = self.secondary_color
        if self.edge_color is not None:
            kwargs["edgeColor"] = self.edge_color
        if self.edge_opacity is not None:
            kwargs["edgeOpacity"] = self.edge_opacity
        if self.edge_width_px is not None:
            kwargs["edgeWidthPx"] = self.edge_width_px
        if self.dash is not None:
            kwargs["dash"] = Dash(length=self.dash[0], gap=self.dash[1])
        if self.line_width is not None:
            kwargs["lineWidth"] = self.line_width
        return LegendEntrySpec(**kwargs)


@dataclass(frozen=True)
class _SceneLegendRecord:
    """Deferred primitive legend entry whose material inherits scene.material on demand."""

    entry: LegendEntry
    inherit_material: bool = False
    auto_isosurface_material: bool = False

    def resolve(self, scene_material: MaterialPreset) -> LegendEntry:
        if self.auto_isosurface_material:
            mat: MaterialPreset = "glossy" if scene_material == "modern-matte" else scene_material
            return replace(self.entry, material=mat)
        if self.inherit_material:
            return replace(self.entry, material=scene_material)
        return self.entry


@dataclass
class LegendResult:
    """Rendered PNG or vector-text PDF for a standalone legend or single swatch icon."""

    data: bytes
    format: Literal["png", "pdf"]
    width: int
    height: int
    warnings: tuple[RenderWarning, ...] = ()
    backend: Backend = "auto"
    elapsed_ms: float = 0
    path: Path | None = None

    def save(self, path: str | Path) -> Path:
        from .render_client import _publish

        destination = Path(path)
        _publish({destination: self.data})
        self.path = destination
        return destination

    @property
    def image(self):
        if self.format != "png":
            raise ValueError("Only PNG renders have a Pillow image.")
        try:
            from io import BytesIO

            from PIL import Image
        except ImportError as exc:
            raise ImportError("Install Pillow to use LegendResult.image.") from exc
        image = Image.open(BytesIO(self.data))
        image.load()
        return image


class Legend:
    """Editable, frame-stable discrete legend derived from a Scene or built directly."""

    def __init__(
        self,
        entries: Sequence[LegendEntry] = (),
        *,
        layout: LegendLayout = "horizontal",
        position: LegendPosition | None = None,
        swatch_sizing: LegendSwatchSizing = "uniform",
        font_size_px: float | None = None,
        font: str | Path | None = None,
        text_color: Color | None = None,
        background: str = "transparent",
        swatch_size_px: float | None = None,
        padding_px: float | None = None,
        gap_px: float | None = None,
        item_gap_px: float | None = None,
        text_gap_px: float | None = None,
    ):
        if layout not in ("horizontal", "vertical"):
            raise ValueError("Expected layout 'horizontal' or 'vertical'.")
        if position is not None and position not in ("bottom", "right", "top", "left"):
            raise ValueError("Expected position 'bottom', 'right', 'top' or 'left'.")
        if swatch_sizing not in ("uniform", "relative"):
            raise ValueError("Expected swatch_sizing 'uniform' or 'relative'.")
        self.entries: list[LegendEntry] = list(entries)
        self.layout: LegendLayout = layout
        self.position: LegendPosition | None = position
        self.swatch_sizing: LegendSwatchSizing = swatch_sizing
        self.font_size_px = font_size_px
        self._font_digest: str | None = None
        self._font_bytes: bytes | None = None
        if font is not None:
            self._font_digest, self._font_bytes = read_font(font)
        self.text_color = _single_color(text_color)[0] if text_color is not None else None
        self.background = _background(background)
        self.swatch_size_px = swatch_size_px
        self.padding_px = padding_px
        self.gap_px = gap_px
        self.item_gap_px = item_gap_px
        self.text_gap_px = text_gap_px

    def __len__(self) -> int:
        return len(self.entries)

    def __iter__(self) -> Iterator[LegendEntry]:
        return iter(self.entries)

    def __getitem__(self, index: int | str) -> LegendEntry:
        if isinstance(index, str):
            for entry in self.entries:
                if entry.label == index:
                    return entry
            raise KeyError(f"No legend entry labeled {index!r}.")
        return self.entries[index]

    def copy(self) -> Self:
        return deepcopy(self)

    def add_sphere(
        self,
        label: str,
        *,
        color: Color,
        opacity: float = 1.0,
        material: MaterialPreset = "modern-matte",
        shading: Shading = "lit",
        radius: float | None = None,
        scale: float | None = None,
    ) -> Self:
        hex_color, op = _single_color(color, opacity=opacity)
        mat = str(materials(material, 1)[0]) or "modern-matte"
        mode = str(shadings(shading, 1)[0])
        self.entries.append(
            LegendEntry(
                label=label,
                kind="sphere",
                color=hex_color,
                opacity=op,
                material=mat,  # type: ignore[arg-type]
                shading=mode,  # type: ignore[arg-type]
                radius=None if radius is None else float(values(radius, 1, "radius")[0]),
                scale=scale,
            )
        )
        return self

    def add_face(
        self,
        label: str,
        *,
        color: Color,
        opacity: float = 0.35,
        edge_color: Color | None = None,
        edge_opacity: float | None = None,
        edge_width_px: float | None = None,
        material: MaterialPreset = "modern-matte",
        shading: Shading = "lit",
        scale: float | None = None,
    ) -> Self:
        hex_color, op = _single_color(color, opacity=opacity)
        e_hex, e_op = (
            _single_color(edge_color, opacity=1.0 if edge_opacity is None else edge_opacity)
            if edge_color is not None
            else (None, edge_opacity)
        )
        mat = str(materials(material, 1)[0]) or "modern-matte"
        mode = str(shadings(shading, 1)[0])
        self.entries.append(
            LegendEntry(
                label=label,
                kind="face",
                color=hex_color,
                opacity=op,
                material=mat,  # type: ignore[arg-type]
                shading=mode,  # type: ignore[arg-type]
                scale=scale,
                edge_color=e_hex,
                edge_opacity=e_op,
                edge_width_px=edge_width_px,
            )
        )
        return self

    def add_isosurface(
        self,
        label: str,
        *,
        color: Color,
        negative_color: Color | None = None,
        opacity: float = 0.55,
        material: MaterialPreset = "glossy",
        shading: Shading = "lit",
        scale: float | None = None,
    ) -> Self:
        hex_color, op = _single_color(color, opacity=opacity)
        neg_hex = _single_color(negative_color)[0] if negative_color is not None else None
        mat = str(materials(material, 1)[0]) or "glossy"
        mode = str(shadings(shading, 1)[0])
        self.entries.append(
            LegendEntry(
                label=label,
                kind="isosurface",
                color=hex_color,
                secondary_color=neg_hex,
                opacity=op,
                material=mat,  # type: ignore[arg-type]
                shading=mode,  # type: ignore[arg-type]
                scale=scale,
            )
        )
        return self

    def add_line(
        self,
        label: str,
        *,
        color: Color,
        end_color: Color | None = None,
        opacity: float = 1.0,
        dash=None,
        width_px: float | None = None,
        material: MaterialPreset = "modern-matte",
        shading: Shading = "unlit",
    ) -> Self:
        hex_color, op = _single_color(color, opacity=opacity)
        end_hex = _single_color(end_color)[0] if end_color is not None else None
        mat = str(materials(material, 1)[0]) or "modern-matte"
        mode = str(shadings(shading, 1)[0])
        line_width = None if width_px is None else float(np.clip(width_px / 2.5, 0.5, 2.5))
        self.entries.append(
            LegendEntry(
                label=label,
                kind="line",
                color=hex_color,
                secondary_color=end_hex,
                opacity=op,
                material=mat,  # type: ignore[arg-type]
                shading=mode,  # type: ignore[arg-type]
                dash=_dash_tuple(dash),
                line_width=line_width,
            )
        )
        return self

    def add_arrow(
        self,
        label: str,
        *,
        color: Color,
        opacity: float = 1.0,
        material: MaterialPreset = "modern-matte",
        shading: Shading = "lit",
    ) -> Self:
        hex_color, op = _single_color(color, opacity=opacity)
        mat = str(materials(material, 1)[0]) or "modern-matte"
        mode = str(shadings(shading, 1)[0])
        self.entries.append(
            LegendEntry(
                label=label,
                kind="arrow",
                color=hex_color,
                opacity=op,
                material=mat,  # type: ignore[arg-type]
                shading=mode,  # type: ignore[arg-type]
            )
        )
        return self

    def remove(self, label: str) -> Self:
        self.entries = [entry for entry in self.entries if entry.label != label]
        return self

    def rename(self, old_label: str, new_label: str) -> Self:
        self.entries = [
            replace(entry, label=new_label) if entry.label == old_label else entry
            for entry in self.entries
        ]
        return self

    def reorder(self, labels: Sequence[str]) -> Self:
        rank = {label: i for i, label in enumerate(labels)}
        self.entries = sorted(
            self.entries,
            key=lambda entry: (0, rank[entry.label]) if entry.label in rank else (1, 0),
        )
        return self

    def _resolved_entries(self, swatch_sizing: LegendSwatchSizing) -> list[LegendEntrySpec]:
        if not self.entries:
            raise ValueError("Legend has no entries. Add items or tag scene objects with legend=.")
        if swatch_sizing == "relative":
            radii = [e.radius if e.kind == "sphere" else None for e in self.entries]
            scales = compute_relative_swatch_scales(radii)
        else:
            scales = [1.0] * len(self.entries)
        return [
            entry.to_spec(resolved_scale=scale)
            for entry, scale in zip(self.entries, scales, strict=True)
        ]

    def _resolve_font(self, font: str | Path | None) -> tuple[str | None, dict[str, bytes]]:
        if font is not None:
            digest, data = read_font(font)
            return digest, {digest: data}
        if self._font_digest is not None and self._font_bytes is not None:
            return self._font_digest, {self._font_digest: self._font_bytes}
        return None, {}

    def to_document_legend(
        self,
        *,
        layout: LegendLayout | None = None,
        position: LegendPosition | None = None,
        swatch_sizing: LegendSwatchSizing | None = None,
        font_size_px: float | None = None,
        font: str | Path | None = None,
        text_color: Color | None = None,
        swatch_size_px: float | None = None,
        padding_px: float | None = None,
        gap_px: float | None = None,
        item_gap_px: float | None = None,
        text_gap_px: float | None = None,
    ) -> tuple[DocumentLegend, dict[str, bytes]]:
        sizing = self.swatch_sizing if swatch_sizing is None else swatch_sizing
        digest, assets = self._resolve_font(font)
        kwargs: dict[str, object] = {
            "entries": self._resolved_entries(sizing),
            "layout": self.layout if layout is None else layout,
        }
        pos = self.position if position is None else position
        if pos is not None:
            kwargs["position"] = pos
        fs = self.font_size_px if font_size_px is None else font_size_px
        if fs is not None:
            kwargs["fontSizePx"] = fs
        if digest is not None:
            kwargs["font"] = digest
        tc = (
            _single_color(text_color)[0]
            if text_color is not None
            else self.text_color
        )
        if tc is not None:
            kwargs["textColor"] = tc
        for key, value in (
            ("swatchSizePx", self.swatch_size_px if swatch_size_px is None else swatch_size_px),
            ("paddingPx", self.padding_px if padding_px is None else padding_px),
            ("gapPx", self.gap_px if gap_px is None else gap_px),
            ("itemGapPx", self.item_gap_px if item_gap_px is None else item_gap_px),
            ("textGapPx", self.text_gap_px if text_gap_px is None else text_gap_px),
        ):
            if value is not None:
                kwargs[key] = value
        return DocumentLegend(**kwargs), assets

    def compile(
        self,
        *,
        format: Literal["png", "pdf"] = "png",
        supersampling: Literal[1, 2, 4] = 2,
        layout: LegendLayout | None = None,
        swatch_sizing: LegendSwatchSizing | None = None,
        font_size_px: float | None = None,
        font: str | Path | None = None,
        text_color: Color | None = None,
        background: str | None = None,
        swatch_size_px: float | None = None,
        padding_px: float | None = None,
        item_gap_px: float | None = None,
        text_gap_px: float | None = None,
    ) -> LegendDocument:
        sizing = self.swatch_sizing if swatch_sizing is None else swatch_sizing
        digest, assets = self._resolve_font(font)
        bg = self.background if background is None else _background(background)
        fs = (
            font_size_px
            if font_size_px is not None
            else (self.font_size_px if self.font_size_px is not None else 28)
        )
        kwargs: dict[str, object] = {
            "version": 1,
            "entries": self._resolved_entries(sizing),
            "layout": self.layout if layout is None else layout,
            "background": bg,
            "fontSizePx": fs,
            "export": LegendExport(format=format, supersampling=supersampling),
        }
        if digest is not None:
            kwargs["font"] = digest
        tc = (
            _single_color(text_color)[0]
            if text_color is not None
            else self.text_color
        )
        if tc is not None:
            kwargs["textColor"] = tc
        for key, value in (
            ("swatchSizePx", self.swatch_size_px if swatch_size_px is None else swatch_size_px),
            ("paddingPx", self.padding_px if padding_px is None else padding_px),
            ("itemGapPx", self.item_gap_px if item_gap_px is None else item_gap_px),
            ("textGapPx", self.text_gap_px if text_gap_px is None else text_gap_px),
        ):
            if value is not None:
                kwargs[key] = value
        return LegendDocument(**kwargs).with_font_assets(assets)

    def compile_swatch(
        self,
        target: int | str | LegendEntry,
        *,
        size_px: float = 48,
        padding_px: float | None = None,
        background: str = "transparent",
        format: Literal["png", "pdf"] = "png",
        supersampling: Literal[1, 2, 4] = 2,
    ) -> LegendDocument:
        entry = target if isinstance(target, LegendEntry) else self[target]
        pad = max(2, round(size_px * 0.08)) if padding_px is None else padding_px
        return LegendDocument(
            version=1,
            entries=[entry.to_spec(resolved_scale=1.0, label="")],
            layout="horizontal",
            background=_background(background),
            fontSizePx=24.0,
            swatchSizePx=float(size_px),
            paddingPx=float(pad),
            export=LegendExport(format=format, supersampling=supersampling),
        )

    def render(
        self,
        output: str | Path | None = None,
        *,
        format: Literal["png", "pdf"] | None = None,
        layout: LegendLayout | None = None,
        swatch_sizing: LegendSwatchSizing | None = None,
        font_size_px: float | None = None,
        font: str | Path | None = None,
        text_color: Color | None = None,
        background: str | None = None,
        swatch_size_px: float | None = None,
        padding_px: float | None = None,
        item_gap_px: float | None = None,
        text_gap_px: float | None = None,
        supersampling: Literal[1, 2, 4] = 2,
        backend: Backend = "auto",
        browser: Path | None = None,
        timeout: float = 120,
        no_daemon: bool = False,
    ) -> LegendResult:
        """Render the legend block to PNG or vector-text PDF."""
        from .render_client import render_legend

        render_fn = partial(
            render_legend, backend=backend, browser=browser, timeout=timeout, no_daemon=no_daemon
        )
        return _render_legend(
            self,
            output,
            render_fn,
            format=format,
            layout=layout,
            swatch_sizing=swatch_sizing,
            font_size_px=font_size_px,
            font=font,
            text_color=text_color,
            background=background,
            swatch_size_px=swatch_size_px,
            padding_px=padding_px,
            item_gap_px=item_gap_px,
            text_gap_px=text_gap_px,
            supersampling=supersampling,
        )

    def render_swatch(
        self,
        target: int | str | LegendEntry,
        output: str | Path | None = None,
        *,
        size_px: float = 48,
        padding_px: float | None = None,
        background: str = "transparent",
        format: Literal["png", "pdf"] | None = None,
        supersampling: Literal[1, 2, 4] = 2,
        backend: Backend = "auto",
        browser: Path | None = None,
        timeout: float = 120,
        no_daemon: bool = False,
    ) -> LegendResult:
        """Render a single transparent swatch icon for custom Pillow/Matplotlib layouts."""
        from .render_client import render_legend

        render_fn = partial(
            render_legend, backend=backend, browser=browser, timeout=timeout, no_daemon=no_daemon
        )
        return _render_swatch(
            self,
            target,
            output,
            render_fn,
            size_px=size_px,
            padding_px=padding_px,
            background=background,
            format=format,
            supersampling=supersampling,
        )


def _resolve_output_format(
    output: str | Path | None, fmt: Literal["png", "pdf"] | None
) -> Literal["png", "pdf"]:
    suffix = Path(output).suffix.lower().lstrip(".") if output is not None else ""
    if fmt is not None and suffix and fmt != suffix:
        raise ValueError("Output extension conflicts with format.")
    resolved = fmt or suffix or "png"
    if resolved not in ("png", "pdf"):
        raise ValueError("Expected format 'png' or 'pdf'.")
    return resolved  # type: ignore[return-value]


def _render_compiled_legend(
    doc: LegendDocument, render_legend_fn, start: float, output=None
) -> LegendResult:
    figure = render_legend_fn(doc)
    meta = figure.result.meta
    result = LegendResult(
        data=figure.result.data,
        format=doc.export.format,
        width=meta.width or 1,
        height=meta.height or 1,
        warnings=meta.warnings,
        backend=figure.backend,
    )
    if output is not None:
        result.save(output)
    result.elapsed_ms = (time.monotonic() - start) * 1000
    return result


def _render_legend(
    legend: Legend | LegendDocument,
    output,
    render_legend_fn,
    *,
    format=None,
    layout=None,
    swatch_sizing=None,
    font_size_px=None,
    font=None,
    text_color=None,
    background=None,
    swatch_size_px=None,
    padding_px=None,
    item_gap_px=None,
    text_gap_px=None,
    supersampling=None,
) -> LegendResult:
    start = time.monotonic()
    if isinstance(legend, LegendDocument):
        overrides = {
            "layout": layout,
            "swatch_sizing": swatch_sizing,
            "font_size_px": font_size_px,
            "font": font,
            "text_color": text_color,
            "background": background,
            "swatch_size_px": swatch_size_px,
            "padding_px": padding_px,
            "item_gap_px": item_gap_px,
            "text_gap_px": text_gap_px,
            "supersampling": supersampling,
        }
        provided = [name for name, val in overrides.items() if val is not None]
        if provided:
            raise ValueError(
                f"Cannot override {', '.join(provided)} when rendering a compiled LegendDocument."
            )
        suffix = Path(output).suffix.lower().lstrip(".") if output is not None else ""
        if format is not None and format != legend.export.format:
            raise ValueError("format conflicts with the compiled LegendDocument export format.")
        if suffix and suffix != legend.export.format:
            raise ValueError(
                "Output extension conflicts with the compiled LegendDocument export format."
            )
        doc = legend
    else:
        doc = legend.compile(
            format=_resolve_output_format(output, format),
            supersampling=2 if supersampling is None else supersampling,
            layout=layout,
            swatch_sizing=swatch_sizing,
            font_size_px=font_size_px,
            font=font,
            text_color=text_color,
            background=background,
            swatch_size_px=swatch_size_px,
            padding_px=padding_px,
            item_gap_px=item_gap_px,
            text_gap_px=text_gap_px,
        )
    return _render_compiled_legend(doc, render_legend_fn, start, output)


def _render_swatch(
    legend: Legend,
    target: int | str | LegendEntry,
    output,
    render_legend_fn,
    *,
    size_px: float = 48,
    padding_px: float | None = None,
    background: str = "transparent",
    format=None,
    supersampling=2,
) -> LegendResult:
    start = time.monotonic()
    doc = legend.compile_swatch(
        target,
        size_px=size_px,
        padding_px=padding_px,
        background=background,
        format=_resolve_output_format(output, format),
        supersampling=supersampling,
    )
    return _render_compiled_legend(doc, render_legend_fn, start, output)
