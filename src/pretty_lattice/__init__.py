"""Pretty Lattice package."""

from importlib import import_module
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from . import geometry, palettes
    from .camera import Camera, Frame
    from .render_document import RenderDocument
    from .rendering import RenderProjection, RenderResult, Session
    from .scene import Scene

__version__ = "0.2.0"

__all__ = [
    "Camera",
    "Frame",
    "RenderDocument",
    "RenderProjection",
    "RenderResult",
    "Scene",
    "Session",
    "geometry",
    "palettes",
]

_MODULES = {
    "Camera": "camera",
    "Frame": "camera",
    "RenderDocument": "render_document",
    "RenderProjection": "rendering",
    "RenderResult": "rendering",
    "Session": "rendering",
    "Scene": "scene",
}


def __getattr__(name):
    if name in ("geometry", "palettes"):
        return import_module(f".{name}", __name__)
    if name not in _MODULES:
        raise AttributeError(name)
    value = getattr(import_module(f".{_MODULES[name]}", __name__), name)
    globals()[name] = value
    return value
