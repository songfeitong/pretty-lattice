"""Cartesian geometry with row-vector cells and integer lattice shifts."""

import numpy as np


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
