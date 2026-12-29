"""Python document rendering and projection into exported image coordinates."""

from __future__ import annotations

import time
from dataclasses import dataclass
from io import BytesIO
from pathlib import Path
from typing import TYPE_CHECKING, Literal, Self

import numpy as np

from .camera import Frame
from .render_document import ProjectionMetadata

if TYPE_CHECKING:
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
        supersampling=supersampling,
        mesh_quality=mesh_quality,
    )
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

    def __enter__(self) -> Self:
        self._session.__enter__()
        return self

    def __exit__(self, *args):
        self._session.__exit__(*args)

    def close(self):
        self._session.close()

    def render(self, scene: Scene, output=None, **options) -> RenderResult:
        return _render(scene, output, self._session.render_document, **options)
