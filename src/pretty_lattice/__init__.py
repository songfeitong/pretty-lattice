"""Build and render publication figures from crystals or Cartesian data.

Scene holds atoms, bonds, geometry and labels. Camera sets the view, Frame
controls output size and scale, and Session reuses a browser across renders.
Volume supplies scalar fields for isosurfaces and slices. animate() renders
structures or scenes to MP4. The geometry module provides convex hulls,
periodic images, paths and local frames.

    import pretty_lattice as pl

    scene = pl.Scene.from_arrays([[0, 0, 0], [2, 0, 0]], ["Si", "O"], edges=[[0, 1]])
    scene.camera = pl.Camera.cartesian(outward=(0, 0, 1), up=(0, 1, 0))
    scene.frame = pl.Frame.fit(800, 600)
    result = scene.render("pair.png")
    xy = result.project(scene.atoms.positions)

Use scene.compile() to inspect the RenderDocument without launching a browser.
"""

from importlib import import_module
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from . import geometry, palettes
    from .animation import AnimationResult, animate
    from .camera import Camera, Frame
    from .legend import Legend, LegendEntry, LegendResult
    from .render_document import LegendDocument, RenderDocument
    from .rendering import RenderProjection, RenderResult, Session
    from .scene import Scene
    from .volume import Volume

__version__ = "0.3.0"

__all__ = [
    "AnimationResult",
    "Camera",
    "Frame",
    "Legend",
    "LegendDocument",
    "LegendEntry",
    "LegendResult",
    "RenderDocument",
    "RenderProjection",
    "RenderResult",
    "Scene",
    "Session",
    "Volume",
    "animate",
    "geometry",
    "palettes",
]

_MODULES = {
    "AnimationResult": "animation",
    "animate": "animation",
    "Camera": "camera",
    "Frame": "camera",
    "Legend": "legend",
    "LegendDocument": "render_document",
    "LegendEntry": "legend",
    "LegendResult": "legend",
    "RenderDocument": "render_document",
    "RenderProjection": "rendering",
    "RenderResult": "rendering",
    "Session": "rendering",
    "Scene": "scene",
    "Volume": "volume",
}


def __getattr__(name):
    if name in ("geometry", "palettes"):
        return import_module(f".{name}", __name__)
    if name not in _MODULES:
        raise AttributeError(name)
    value = getattr(import_module(f".{_MODULES[name]}", __name__), name)
    globals()[name] = value
    return value
