"""Python document rendering and projection into exported image coordinates."""

from __future__ import annotations

import time
from collections.abc import Generator
from contextlib import closing
from dataclasses import dataclass, field
from io import BytesIO
from pathlib import Path
from typing import TYPE_CHECKING, Literal, Self
from weakref import WeakSet

import numpy as np

from .camera import Frame
from .render_document import ProjectionMetadata

if TYPE_CHECKING:
    from .legend import Legend, LegendEntry, LegendResult
    from .render_document import LegendDocument
    from .render_protocol import Backend, RenderWarning
    from .scene import Scene


class RenderProjection(ProjectionMetadata):
    def project(self, points_xyz, *, convention="matplotlib") -> np.ndarray:
        points = np.asarray(points_xyz, dtype=float)
        if points.ndim not in (1, 2) or points.shape[-1] != 3 or not np.isfinite(points).all():
            raise ValueError("Expected finite points with shape (3,) or (N, 3).")
        if convention not in ("canvas", "matplotlib"):
            raise ValueError("Expected canvas or matplotlib convention.")
        xy = (points - self.target) @ np.array([self.right, self.up]).T
        xy -= self.centerOffsetAngstrom
        xy *= (self.pixelsPerAngstrom, -self.pixelsPerAngstrom)
        xy += (self.widthPx / 2, self.heightPx / 2)
        return xy - 0.5 if convention == "matplotlib" else xy


@dataclass
class RenderResult:
    data: bytes
    format: Literal["png", "pdf"]
    width: int
    height: int
    projection: RenderProjection
    warnings: tuple[RenderWarning, ...] = ()
    webgl_renderer: str | None = None
    backend: Backend = "auto"
    elapsed_ms: float = 0
    path: Path | None = None
    _slices: tuple[tuple[int, int, bytes], ...] = field(default=(), repr=False, compare=False)

    def project(self, points_xyz, *, convention="matplotlib") -> np.ndarray:
        """Project Cartesian Å to (right, down) pixels in the exported image.

        Matplotlib imshow(origin="upper") puts the top-left pixel center at
        (0, 0). Use convention="canvas" for its top-left corner instead.
        """
        return self.projection.project(points_xyz, convention=convention)

    def save(self, path) -> Path:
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
            from PIL import Image
        except ImportError as exc:
            raise ImportError("Install Pillow to use RenderResult.image.") from exc
        image = Image.open(BytesIO(self.data))
        image.load()
        return image

    def slice_image(self, index: int = 0):
        """Return a face-on Pillow RGBA image of a slice in insertion order.

        Uses the original color map and pixel mask before scene opacity,
        lighting or occlusion. The plane's u axis points right and v points up.
        """
        try:
            width, height, data = self._slices[index]
        except IndexError:
            raise IndexError(
                f"Slice {index} is out of range for {len(self._slices)} slices."
            ) from None
        try:
            from PIL import Image
        except ImportError as exc:
            raise ImportError("Install Pillow to use RenderResult.slice_image().") from exc
        # Texture bytes start at the bottom edge. Pillow starts at the top.
        return Image.frombytes("RGBA", (width, height), data, "raw", "RGBA", 0, -1)


def _render(
    scene: Scene,
    output,
    render_document,
    *,
    format=None,
    frame=None,
    size=None,
    pixels_per_angstrom=None,
    padding_px=48,
    background=None,
    legend=None,
    supersampling=2,
    mesh_quality="high",
) -> RenderResult:
    start = time.monotonic()
    suffix = Path(output).suffix.lower().lstrip(".") if output is not None else ""
    if format is not None and suffix and format != suffix:
        raise ValueError("Output extension conflicts with format.")
    if frame is not None and (size is not None or pixels_per_angstrom is not None):
        raise ValueError("Use frame or size/pixels_per_angstrom.")
    if pixels_per_angstrom is not None:
        if size is None:
            size = (scene.frame.widthPx, scene.frame.heightPx)
        frame = Frame.fixed(*size, pixels_per_angstrom=pixels_per_angstrom)
    elif size is not None:
        frame = Frame.fit(*size, padding_px=padding_px)
    doc = scene.compile(
        format=format or suffix or "png",
        frame=frame,
        background=background,
        legend=legend,
        supersampling=supersampling,
        mesh_quality=mesh_quality,
    )
    return _render_compiled(doc, render_document, start, output)


def _render_compiled(doc, render_document, start, output=None) -> RenderResult:
    figure = render_document(doc)
    meta = figure.result.meta
    result = RenderResult(
        data=figure.result.data,
        format=doc.export.format,
        width=meta.width,
        height=meta.height,
        projection=RenderProjection.model_validate(meta.projection.model_dump()),
        warnings=meta.warnings,
        webgl_renderer=meta.webglRenderer,
        backend=figure.backend,
        _slices=tuple((s.width, s.height, doc.buffer_assets[s.sha256]) for s in doc.slices),
    )
    if output is not None:
        result.save(output)
    result.elapsed_ms = (time.monotonic() - start) * 1000
    return result


class Session:
    """Reuse one local browser for successive scene renders."""

    def __init__(self, browser=None, backend="auto", timeout=120):
        from .server.render_session import RenderSession

        self._session = RenderSession(browser=browser, backend=backend, timeout=timeout)
        self._previews = WeakSet()

    def __enter__(self) -> Self:
        self._session.__enter__()
        return self

    def __exit__(self, *args):
        self.close()

    def close(self):
        self._session.close()
        # A notebook may retain a partially consumed iterator and its fit cache.
        for preview in list(self._previews):
            if not preview.gi_running:
                preview.close()

    def render(self, scene: Scene, output=None, **options) -> RenderResult:
        return _render(scene, output, self._session.render_document, **options)

    def render_legend(
        self, legend: Legend | LegendDocument, output=None, **options
    ) -> LegendResult:
        """Render a standalone Legend or LegendDocument inside this warm browser session."""
        from .legend import _render_legend

        return _render_legend(legend, output, self._session.render_legend, **options)

    def render_swatch(
        self,
        legend: Legend,
        target: int | str | LegendEntry,
        output=None,
        **options,
    ) -> LegendResult:
        """Render one transparent swatch icon inside this warm browser session."""
        from .legend import _render_swatch

        return _render_swatch(legend, target, output, self._session.render_legend, **options)

    def render_frames(
        self,
        frames,
        *,
        camera=None,
        frame=None,
        size=None,
        padding_px=48,
        background=None,
        supersampling=2,
        mesh_quality="high",
        indices=None,
    ) -> Generator[RenderResult, None, None]:
        """Yield PNG results with a shared frame. No video encoder is needed.

        Pass scenes or structures as for animate(). Use increasing zero-based
        indices to preview selected frames with the full animation's framing.
        Consume the iterator inside the session.
        """
        if self._session.closing:
            raise RuntimeError("Render session is closed.")
        preview = self._render_frames(
            frames,
            camera=camera,
            frame=frame,
            size=size,
            padding_px=padding_px,
            background=background,
            supersampling=supersampling,
            mesh_quality=mesh_quality,
            indices=indices,
        )
        self._previews.add(preview)
        return preview

    def _render_frames(self, frames, *, indices=None, **options):
        from ._animation_frames import prepare_frames

        indices = None if indices is None else tuple(indices)
        with closing(prepare_frames(frames, indices=indices, **options)) as documents:
            for i, doc in enumerate(documents):
                try:
                    result = _render_compiled(doc, self._session.render_document, time.monotonic())
                except Exception as exc:
                    i = i if indices is None else indices[i]
                    exc.add_note(f"While rendering animation frame {i} (zero-based).")
                    raise
                yield result
