"""Sample Cartesian slice textures, bottom row first."""

from __future__ import annotations

import hashlib
import math
from dataclasses import dataclass
from itertools import product
from numbers import Integral

import numpy as np

from ._buffers import MAX_BUFFER_BYTES
from .geometry import _array, _unit
from .render_document import SlicePlane


@dataclass(frozen=True)
class SliceSummary:
    width: int
    height: int
    vmin: float
    vmax: float
    cmap: str
    origin: tuple[float, float, float]
    u: tuple[float, float, float]
    v: tuple[float, float, float]
    unit: str | None = None


# Coarse samples of the corresponding Matplotlib palettes for minimal installations.
_PALETTES = {
    "viridis": "440154 482475 414487 355f8d 2a788e 21918c 22a884 44bf70 7ad151 bddf26 fde725",
    "magma": "000004 140e36 3b0f70 641a80 8c2981 b73779 de4968 f7705c fe9f6d fecf92 fcfdbf",
    "inferno": "000004 160b39 420a68 6a176e 932667 bc3754 dd513a f37819 fca50a f6d746 fcffa4",
    "cividis": "00224e 083370 35456c 4f576c 666970 7d7c78 948e77 aea371 c8b866 e5cf52 fee838",
    "RdBu_r": "053061 2065ab 4393c3 90c4dd d1e5f0 f7f6f6 fddbc7 f3a481 d6604d b1182b 67001f",
    "coolwarm": "3b4cc0 5977e3 7b9ff9 9ebeff c0d4f5 dddcdc f2cbb7 f7ac8e ee8468 d65244 b40426",
}
_DIVERGING = {
    "RdBu",
    "coolwarm",
    "seismic",
    "bwr",
    "PiYG",
    "PRGn",
    "BrBG",
    "PuOr",
    "RdGy",
    "RdYlBu",
    "RdYlGn",
    "Spectral",
    "berlin",
    "managua",
    "vanimo",
}


def _colormap(cmap):
    if callable(cmap):
        return getattr(cmap, "name", getattr(cmap, "__name__", "callable")), cmap
    try:
        from matplotlib import colormaps
    except ImportError:
        if cmap not in _PALETTES:
            raise ValueError(f"Colormap {cmap!r} requires Matplotlib.") from None
        palette = np.frombuffer(bytes.fromhex(_PALETTES[cmap]), "u1").reshape(-1, 3) / 255

        def lookup(x):
            stops = np.linspace(0, 1, len(palette))
            return np.stack([np.interp(x, stops, channel) for channel in palette.T], axis=-1)

        return cmap, lookup
    if cmap not in colormaps:
        raise ValueError(f"Unknown colormap {cmap!r}.")
    return cmap, colormaps[cmap]


def _section(cell, hkl, through, bounds):
    points = []
    for axis in np.flatnonzero(hkl):
        for bits in product((0, 1), repeat=2):
            point = bounds[np.arange(3), np.insert(bits, axis, 0)]
            point[axis] += (through - point) @ hkl / hkl[axis]
            if bounds[axis, 0] - 1e-12 <= point[axis] <= bounds[axis, 1] + 1e-12:
                points.append(point)
    # Round only the duplicate keys. Snapping the actual vertices can move
    # the last sample plane outside a fine non-periodic grid.
    _, unique = np.unique(np.round(points, 14), axis=0, return_index=True)
    if len(unique) < 3:
        raise ValueError("Slice plane does not intersect the box in a polygon.")
    return np.asarray(points)[unique] @ cell


def _rectangle(volume, hkl, through, bounds, extent):
    hkl = _array(hkl, (3,), "hkl", integer=True)
    if not hkl.any():
        raise ValueError("Expected non-zero Miller indices.")
    through = _array(through, (3,), "through")
    normal = _unit(np.linalg.solve(volume.cell, hkl))

    # Choose axes once from the central section. The longest edge of the
    # moving polygon can switch abruptly, rotating a face-on slice mid-scan.
    mid = bounds.mean(axis=1)
    xyz = _section(volume.cell, hkl, mid, bounds)
    center = xyz.mean(axis=0)
    e = np.eye(3)[np.argmin(abs(normal))]
    e = _unit(e - (e @ normal) * normal)
    order = np.argsort(np.arctan2((xyz - center) @ np.cross(normal, e), (xyz - center) @ e))
    edges = xyz[order] - xyz[np.roll(order, 1)]
    lengths = np.linalg.norm(edges, axis=1)
    # Break equal-length ties in favor of the Cartesian x direction.
    longest = edges[np.isclose(lengths, lengths.max(), rtol=1e-12, atol=1e-12)]
    e1 = _unit(longest[np.argmax(abs(longest[:, 0]))])
    if e1[np.argmax(abs(e1))] < 0:
        e1 = -e1
    basis = np.stack([e1, np.cross(normal, e1)])
    if extent == "box":
        widths = bounds[:, 1] - bounds[:, 0]
        if abs((through - mid) @ hkl) > 0.5 * (widths @ abs(hkl)) + 1e-12:
            raise ValueError("Slice plane does not intersect the box.")
        # Project the entire box onto the plane to keep pixel spacing and
        # in-plane position fixed even as the visible mask changes shape.
        spans = widths @ abs(volume.cell @ basis.T)
        vectors = spans[:, None] * basis
        offset = (through - mid) @ volume.cell @ normal
        center = mid @ volume.cell + offset * normal
        return center - vectors.sum(axis=0) / 2, vectors
    if not np.array_equal(through, mid):
        xyz = _section(volume.cell, hkl, through, bounds)
        center = xyz.mean(axis=0)
    xy = (xyz - center) @ basis.T
    spans = np.ptp(xy, axis=0)
    if np.prod(spans) <= 1e-10:
        raise ValueError("Slice plane has no area inside bounds.")
    return center + xy.min(axis=0) @ basis, spans[:, None] * basis


def _resolution(volume, vectors, resolution):
    lengths = np.linalg.norm(vectors, axis=1)
    if resolution is None:
        density = np.linalg.norm(vectors @ np.linalg.inv(volume.spacing), axis=1) / lengths
        pitch = np.clip(
            1 / (4 * density.max()),
            lengths.max() / 1024,
            max(lengths.min() / 128, lengths.max() / 1024),
        )
        size = np.clip(np.ceil(lengths / pitch - 1e-10), 128, 1024).astype(int)
    elif isinstance(resolution, Integral) and not isinstance(resolution, bool):
        if not 1 <= resolution <= 4096:
            raise ValueError("Expected a resolution in [1, 4096].")
        size = np.maximum(1, np.ceil(lengths / lengths.max() * resolution - 1e-10)).astype(int)
    else:
        size = _array(resolution, (2,), "resolution", integer=True)
        if min(size) < 1 or max(size) > 4096:
            raise ValueError("Expected width and height in [1, 4096].")
    if 4 * int(size[0]) * int(size[1]) > MAX_BUFFER_BYTES:
        raise ValueError("Slice exceeds 32 MiB.")
    return tuple(map(int, size))


def _limits(values, limits, name, volume):
    if limits is not None:
        lo, hi = _array(limits, (2,), "limits")
        if lo >= hi:
            raise ValueError("Expected increasing color limits.")
    elif volume.quantity == "elf":
        lo, hi = 0, 1
    elif not len(values):
        raise ValueError("Slice contains no finite samples. Specify limits or move the plane.")
    else:
        lo, hi = float(values.min()), float(values.max())
        field_scale = max(abs(volume.values.min()), abs(volume.values.max()))
        # Scale jitter tolerance by the source field magnitude (no fixed 1.0 floor) so
        # zero-crossing slices suppress rounding noise while tiny gradients keep contrast.
        span = hi - lo
        if math.isfinite(span) and span <= 1e-12 * field_scale:
            mid = lo + 0.5 * span if math.isfinite(lo + hi) else 0.5 * lo + 0.5 * hi
            lo = hi = lo if lo == hi else mid
        elif name.removesuffix("_r") in _DIVERGING and lo < 0 < hi:
            hi = max(abs(lo), hi)
            lo = -hi
    return float(lo), float(hi)


def rasterize(
    volume, *, hkl, through, origin, u, v, bounds, extent, cmap, limits, opacity, resolution, filter
):
    if extent not in ("tight", "box"):
        raise ValueError("Expected slice extent 'tight' or 'box'.")
    if hkl is not None:
        if any(x is not None for x in (origin, u, v)):
            raise ValueError("Specify either hkl or origin, u and v.")
        local_origin, vectors = _rectangle(volume, hkl, through, bounds, extent)
    else:
        if extent == "box":
            raise ValueError("extent='box' requires Miller indices (hkl).")
        if any(x is None for x in (origin, u, v)) or bounds is not None:
            raise ValueError("Specify hkl with bounds, or a Cartesian origin, u and v.")
        origin = _array(origin, (3,), "origin")
        local_origin = origin - volume.origin
        vectors = _array([u, v], (2, 3), "slice axes")
        if np.linalg.norm(np.cross(*vectors)) <= 1e-10:
            raise ValueError("Slice axes must span a non-zero area.")
    width, height = _resolution(volume, vectors, resolution)
    if hkl is not None:
        # Integer dimensions require a small symmetric margin to keep pixels square.
        lengths = np.linalg.norm(vectors, axis=1)
        pitch = max(lengths / [width, height])
        expanded = vectors * (pitch * np.array([width, height]) / lengths)[:, None]
        local_origin = local_origin + (vectors - expanded).sum(axis=0) / 2
        origin = volume.origin + local_origin
        vectors = expanded
    u, v = vectors
    name, lookup = _colormap(cmap)
    samples = np.empty((height, width))
    visible = np.empty_like(samples, dtype=bool)
    # Stay relative to the grid. Round-tripping per-pixel world coordinates
    # can push an entire boundary plane just outside a translated open grid.
    inv = np.linalg.inv(volume.spacing)
    tolerance = volume._boundary_tolerance(inv, local=hkl is not None)
    columns = local_origin + ((np.arange(width) + 0.5) / width)[:, None] * u
    for start in range(0, height, 64):
        rows = slice(start, min(height, start + 64))
        points = columns + ((np.arange(rows.start, rows.stop) + 0.5) / height)[:, None, None] * v
        coords = points @ inv
        samples[rows] = volume._interpolate(coords, tolerance=tolerance)
        visible[rows] = np.isfinite(samples[rows])
        if bounds is not None:
            # On the plane these six halfspaces are exactly the convex intersection polygon.
            frac = coords / volume.shape
            visible[rows] &= ((frac >= bounds[:, 0] - 1e-12) & (frac <= bounds[:, 1] + 1e-12)).all(
                axis=-1
            )
    lo, hi = _limits(samples[visible], limits, name, volume)
    span = hi - lo
    use_half = not math.isfinite(span)
    scale = 0.5 * hi - 0.5 * lo if use_half else span
    rgba = np.full((height, width, 4), 255, dtype=np.uint8)
    for start in range(0, height, 64):
        rows = slice(start, start + 64)
        x = samples[rows]
        if lo == hi:
            x = np.full_like(x, 0.5)
        else:
            clamped = np.clip(x, lo, hi)
            x = (0.5 * clamped - 0.5 * lo) / scale if use_half else (clamped - lo) / scale
        mapped = np.asarray(lookup(np.nan_to_num(x, nan=0.5)))
        if mapped.shape not in (x.shape + (3,), x.shape + (4,)) or not np.isfinite(mapped).all():
            raise ValueError("Colormap must return finite RGB or RGBA for each sample.")
        rgba[rows, :, : mapped.shape[-1]] = np.rint(np.clip(mapped, 0, 1) * 255)
    rgba[~visible, 3] = 0
    if visible.any() and (~visible).any():
        from scipy.ndimage import distance_transform_edt

        # Fill masked RGB with the nearest valid texel to avoid fringes under linear filtering.
        ny, nx = distance_transform_edt(~visible, return_distances=False, return_indices=True)
        rgba[~visible, :3] = rgba[ny[~visible], nx[~visible], :3]
    data = rgba.tobytes()
    plane = SlicePlane(
        sha256=hashlib.sha256(data).hexdigest(),
        layout="rgba8-srgb",
        width=width,
        height=height,
        origin=origin.tolist(),
        u=u.tolist(),
        v=v.tolist(),
        opacity=opacity,
        filter=filter,
    )
    summary = SliceSummary(
        width,
        height,
        lo,
        hi,
        name,
        tuple(plane.origin),
        tuple(plane.u),
        tuple(plane.v),
        volume.unit,
    )
    return summary, plane, data
