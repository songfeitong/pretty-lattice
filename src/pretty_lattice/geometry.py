"""Cartesian geometry with row-vector cells and integer lattice shifts."""

from dataclasses import dataclass

import numpy as np
from numpy.typing import ArrayLike


def _array(values, shape, name, *, integer=False):
    a = np.asarray(values)
    if a.shape == (0,) and shape[0] == 0:
        return np.empty(shape, dtype=np.int64 if integer else np.float64)
    if (
        a.shape != shape
        or a.dtype.kind not in ("iu" if integer else "iuf")
        or not np.isfinite(a).all()
    ):
        kind = "integers" if integer else "finite numbers"
        raise ValueError(f"{name} must have shape {shape} and contain {kind}.")
    return a.astype(np.int64 if integer else np.float64, copy=False)


def _unit(v):
    length = np.linalg.norm(v)
    if length < 1e-10:
        raise ValueError("Expected non-zero, non-collinear vectors.")
    return v / length


def frame_from_edges(v1, v2):
    """Return a right-handed frame with e1 along v1 and e2 toward v2."""
    e1 = _unit(_array(v1, (3,), "v1"))
    e3 = _unit(np.cross(e1, _array(v2, (3,), "v2")))
    return e1, np.cross(e3, e1), e3


def image_positions(positions, cell, indices, images):
    """Return p[indices] + images @ cell, in the supplied order."""
    pos = _array(positions, (len(positions), 3), "positions")
    ids = _array(indices, (len(indices),), "indices", integer=True)
    if np.any((ids < 0) | (ids >= len(pos))):
        raise ValueError("Atom index out of bounds.")
    shifts = _array(images, (len(ids), 3), "images", integer=True)
    return pos[ids] + shifts @ _array(cell, (3, 3), "cell")


def unwrap_path(positions, cell, src_indices, shifts):
    """Unwrap N vertices with N-1 steps or N steps including a closing edge.

    The returned net shift includes the closing step, if supplied. The first
    vertex is never appended implicitly.
    """
    n = len(src_indices)
    if n == 0 or len(shifts) not in (n - 1, n):
        raise ValueError("Expected N-1 path shifts or N ring shifts.")
    shifts = _array(shifts, (len(shifts), 3), "shifts", integer=True)
    images = np.vstack((np.zeros(3, dtype=int), shifts.cumsum(axis=0)))
    return image_positions(positions, cell, src_indices, images[:n]), images[-1]


def _hull_vertices(vertices: ArrayLike, count: int | None = None) -> np.ndarray:
    points = np.asarray(vertices)
    if points.ndim != 2 or len(points) < 4:
        raise ValueError("A polyhedron requires at least four vertices of shape (N, 3).")
    points = _array(points, (count if count is not None else len(points), 3), "vertices")
    if len(set(map(tuple, points))) != len(points):
        raise ValueError("Polyhedron vertices must be distinct.")
    return points


def _check_outward(points: np.ndarray, triangles: np.ndarray) -> None:
    # Signed tetrahedral volumes detect a collapsed or inverted surface while
    # allowing a formerly planar face to flex without changing its diagonal.
    local = points - points.mean(axis=0)
    a, b, c = local[triangles].transpose(1, 0, 2)
    volumes = np.einsum("ij,ij->i", a, np.cross(b - a, c - a))
    if not np.all(volumes > 1e-12 * np.max(np.abs(local)) ** 3):
        raise ValueError(
            "Degenerate or inverted polyhedron. Check vertex order or rebuild the convex hull."
        )


@dataclass(frozen=True, eq=False)
class HullTopology:
    """Fixed connectivity for a convex polyhedron, created by `convex_hull`.

    Arrays are read-only. All indices refer to the original vertex order.
    `faces` contains outward polygon loops and `edges` contains their unique
    undirected edges, excluding internal triangulation diagonals.
    """

    vertices: np.ndarray
    triangles: np.ndarray
    faces: tuple[tuple[int, ...], ...]
    edges: np.ndarray

    def __init__(self, vertices: ArrayLike) -> None:
        from ._structure import _frozen
        from .structures.polyhedra import _hull_from_positions

        points = _hull_vertices(vertices)
        mesh = _hull_from_positions(points.tolist())
        if mesh is None:
            raise ValueError("A convex hull requires noncoplanar vertices spanning 3D.")
        triangles = np.asarray(mesh.triangles, dtype=np.int64)
        _check_outward(points, triangles)
        faces = tuple(tuple(face) for face in mesh.faces)
        edges = {
            (min(i, j), max(i, j))
            for face in faces
            for i, j in zip(face, face[1:] + face[:1], strict=True)
        }
        object.__setattr__(self, "vertices", _frozen(points))
        object.__setattr__(self, "triangles", _frozen(triangles))
        object.__setattr__(self, "faces", faces)
        object.__setattr__(self, "edges", _frozen(np.asarray(sorted(edges), dtype=np.int64)))

    def triangles_for(self, vertices: ArrayLike) -> np.ndarray:
        """Check a small deformation and return the fixed outward triangle indices.

        Supply the same points in the same order. Collapse and reversed winding
        are checked relative to the centroid. Rebuild if coordination changes.
        """
        points = _hull_vertices(vertices, len(self.vertices))
        _check_outward(points, self.triangles)
        return self.triangles


def convex_hull(vertices: ArrayLike) -> HullTopology:
    """Build an outward convex hull from distinct Cartesian points (N, 3) in Å.

    Supply at least four noncoplanar points. Interior points stay in `vertices`
    but are absent from the surface. Reuse the result as the `topology` of
    `scene.polyhedron` for small motions with unchanged coordination.
    """
    return HullTopology(vertices)
