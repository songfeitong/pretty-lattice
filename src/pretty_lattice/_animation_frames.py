"""Prepare one orthographic frame for a stream of Cartesian documents."""

from __future__ import annotations

import math
from copy import copy
from itertools import chain, count, pairwise
from numbers import Integral
from pathlib import Path
from tempfile import TemporaryDirectory

import numpy as np

from ._buffers import buffer_ids, mesh_arrays
from .camera import Frame, _camera_axes
from .render_document import Arrow, FitFrame, Line, RenderDocument
from .scene import Scene


class _Bounds:
    """Union in screen-aligned Å, matching renderDocument/projection.ts."""

    def __init__(self):
        self.low = np.full(2, np.inf)
        self.high = np.full(2, -np.inf)
        self.stroke = 0.0

    def _extend(self, projected, radius=None):
        low = projected if radius is None else projected - radius
        high = projected if radius is None else projected + radius
        self.low = np.minimum(self.low, low.min(axis=1))
        self.high = np.maximum(self.high, high.max(axis=1))

    def include(self, doc: RenderDocument) -> None:
        xy = _camera_axes(doc.camera)[:2]
        target = np.asarray(doc.camera.target)
        points = []
        radii = []

        # Apply the same opacity cutoff and conservative end caps as a still.
        for sphere in doc.spheres:
            if sphere.opacity > 1e-4:
                points.append(sphere.center)
                radii.append(sphere.radius)
        for segment in chain(doc.cylinders, doc.arrows, doc.lines):
            if segment.opacity <= 1e-4:
                continue
            if isinstance(segment, Line):
                self.stroke = max(self.stroke, segment.widthPx)
                radius = 0
            elif isinstance(segment, Arrow):
                radius = max(segment.headRadius, segment.shaftRadius)
            else:
                radius = segment.radius
            points.extend((segment.start, segment.end))
            radii.extend((radius, radius))
        for mesh in doc.meshes:
            if not mesh.triangles:
                continue
            if mesh.edges and mesh.edges.opacity > 1e-4:
                self.stroke = max(self.stroke, mesh.edges.widthPx)
            elif mesh.opacity <= 1e-4:
                continue
            used = np.unique(mesh.triangles)
            points.extend(mesh.vertices[i] for i in used)
            radii.extend([0] * len(used))
        if points:
            self._extend(xy @ (np.asarray(points) - target).T, np.asarray(radii))

        # Subtract the camera target from the double-precision origin before
        # adding local vertices, just as in the browser. Ignore unused vertices.
        for mesh in doc.meshBuffers:
            if mesh.opacity <= 1e-4:
                continue
            data = doc.buffer_assets[mesh.sha256]
            positions, _, indices = mesh_arrays(data, mesh.vertexCount)
            used = np.zeros(mesh.vertexCount, dtype=bool)
            used[indices] = True
            origin = mesh.meshOrigin - target
            for start in range(0, len(positions), 65536):
                block = slice(start, start + 65536)
                vertices = positions[block]
                if not used[block].all():
                    vertices = vertices[used[block]]
                if len(vertices):
                    self._extend(xy @ (origin + vertices).T)
        for plane in doc.slices:
            if plane.opacity > 1e-4:
                p = plane.origin - target
                corners = np.array([p, p + plane.u, p + plane.u + plane.v, p + plane.v])
                self._extend(xy @ corners.T)

    def fit(self, frame: FitFrame):
        padding = frame.paddingPx + math.ceil(self.stroke / 2)
        size = np.array([frame.widthPx, frame.heightPx])
        if 2 * padding >= size.min():
            raise ValueError("Padding and stroke width leave no drawable area.")
        span = self.high - self.low
        if not np.isfinite(span).all() or not span.any():
            raise ValueError("Cannot fit animation without visible geometry of finite span.")
        mask = span > 0
        scale = ((size[mask] - 2 * padding) / span[mask]).min()
        fixed = Frame.fixed(frame.widthPx, frame.heightPx, pixels_per_angstrom=scale)
        return fixed, self.low + span / 2


def _fit_all(documents, frame: FitFrame, indices):
    # A one-shot source can mutate and yield the same scene at each step. Snapshot
    # it once, without retaining the full trajectory or duplicating shared assets.
    bounds = _Bounds()
    with TemporaryDirectory(prefix="prl-frames-") as tmp:
        directory = Path(tmp)
        with (directory / "frames.jsonl").open("w+b") as cache:
            for doc in _select(documents, indices, bounds):
                cache.write(doc.model_dump_json().encode() + b"\n")
                for digest, data in chain(doc.font_assets.items(), doc.buffer_assets.items()):
                    path = directory / digest
                    if not path.exists():
                        path.write_bytes(data)
            fixed, offset = bounds.fit(frame)
            cache.seek(0)
            assets = {}
            for i, raw in enumerate(cache):
                try:
                    doc = RenderDocument.model_validate_json(raw)
                    fonts = doc._font_ids()
                    buffers = buffer_ids(doc.meshBuffers, doc.slices)
                    # Keep at most one frame's assets warm when orbiting a large surface.
                    assets = {
                        k: assets[k] if k in assets else (directory / k).read_bytes()
                        for k in fonts | buffers
                    }
                    if fonts:
                        doc = doc.with_font_assets({k: assets[k] for k in fonts})
                    if buffers:
                        doc = doc.with_buffer_assets({k: assets[k] for k in buffers})
                except Exception as exc:
                    index = i if indices is None else indices[i]
                    exc.add_note(f"While restoring animation frame {index} (zero-based).")
                    raise
                axes = _camera_axes(doc.camera)
                target = doc.camera.target + offset @ axes[:2]
                camera = doc.camera.model_copy(update={"target": target.tolist()})
                yield doc.model_copy(update={"frame": fixed, "camera": camera})


def _compile(frames, *, camera=None, frame, video, **options):
    if isinstance(frames, (str, Path, Scene)) or hasattr(frames, "get_positions"):
        raise TypeError("Pass an iterable of scenes or structures, e.g. ase.io.iread('md.traj').")
    first_camera = None
    first_frame = None
    iterator = iter(frames)
    end = object()
    for i in count():
        try:
            source = next(iterator, end)
            if source is end:
                return
            if isinstance(source, Scene):
                scene = copy(source)
            else:
                scene = Scene.from_structure(source, bonding=None)
                # A deforming simulation box should not rotate the viewer.
                if first_camera is None:
                    first_camera = scene.camera
                scene.camera = first_camera
            if camera is not None:
                scene.camera = camera
            doc = scene.compile(frame=frame, **options)
            if first_frame is None:
                first_frame = doc.frame
            elif doc.frame != first_frame:
                raise ValueError("All frames must share a Frame. Pass frame= or size= to override.")
            if video:
                if doc.frame.widthPx % 2 or doc.frame.heightPx % 2:
                    raise ValueError("MP4 requires even width and height.")
                if doc.background == "transparent":
                    raise ValueError("MP4 requires an opaque background. Pass background='white'.")
        except Exception as exc:
            exc.add_note(f"While preparing animation frame {i} (zero-based).")
            raise
        yield doc


def _select(documents, indices, bounds=None):
    # Unselected frames contribute to fitting, but need no disk or GPU work.
    selected = 0
    for i, doc in enumerate(documents):
        if bounds is not None:
            bounds.include(doc)
        if indices is None:
            yield doc
        elif selected < len(indices) and i == indices[selected]:
            yield doc
            selected += 1
            if selected == len(indices) and bounds is None:
                return
    if indices is not None and selected < len(indices):
        raise IndexError(f"Animation frame {indices[selected]} is out of range.")


def prepare_frames(
    frames, *, frame=None, size=None, padding_px=48, video=False, indices=None, **options
):
    if indices is not None and (
        not indices
        or any(isinstance(i, bool) or not isinstance(i, Integral) or i < 0 for i in indices)
        or any(b <= a for a, b in pairwise(indices))
    ):
        raise ValueError("Use increasing non-negative integer frame indices.")
    if size is not None:
        if frame is not None:
            raise ValueError("Use frame or size, not both.")
        frame = Frame.fit(*size, padding_px=padding_px)
    documents = _compile(frames, frame=frame, video=video, **options)
    first = next(documents, None)
    if first is None:
        raise ValueError("Expected at least one animation frame.")
    all_docs = chain((first,), documents)
    if isinstance(first.frame, FitFrame):
        yield from _fit_all(all_docs, first.frame, indices)
    else:
        yield from _select(all_docs, indices)
