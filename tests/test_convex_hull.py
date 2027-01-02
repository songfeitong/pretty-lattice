from dataclasses import FrozenInstanceError
from itertools import product

import numpy as np
import pytest

import pretty_lattice as pl

CUBE = np.array(list(product([-1.0, 1.0], repeat=3)))


def test_cube_has_oriented_polygon_faces_without_diagonals() -> None:
    vertices = np.vstack(([0, 0, 0], CUBE, [0, 0, 1]))
    hull = pl.geometry.convex_hull(vertices)
    assert isinstance(hull, pl.geometry.HullTopology)
    np.testing.assert_array_equal(hull.vertices, vertices)
    assert hull.triangles.shape == (12, 3)
    assert set(hull.triangles.ravel()) == set(range(1, 9))
    assert len(hull.faces) == 6
    assert hull.edges.shape == (12, 2)
    assert np.all(hull.edges[:, 0] < hull.edges[:, 1])
    np.testing.assert_allclose(np.linalg.norm(np.diff(vertices[hull.edges], axis=1), axis=2), 2)
    directed = set()
    for face in hull.faces:
        assert len(face) == 4
        a, b, c, _ = vertices[list(face)]
        assert np.cross(b - a, c - a) @ a > 0
        directed.update(zip(face, face[1:] + face[:1], strict=True))
    assert len(directed) == 24
    assert all((a, b) in directed and (b, a) in directed for a, b in hull.edges)


def test_hull_owns_read_only_snapshots() -> None:
    vertices = CUBE.copy()
    hull = pl.geometry.convex_hull(vertices)
    vertices[:] = 0
    np.testing.assert_array_equal(hull.vertices, CUBE)
    for array in (hull.vertices, hull.triangles, hull.edges):
        with pytest.raises(ValueError):
            array.setflags(write=True)
    with pytest.raises(FrozenInstanceError):
        hull.faces = ()


def test_fixed_topology_allows_nonplanar_deformations_and_rigid_motion() -> None:
    hull = pl.geometry.convex_hull(CUBE)
    moved = CUBE.copy()
    moved[0, 0] -= 0.1
    moved = moved[:, [2, 0, 1]] + [25, -76, 50]
    assert hull.triangles_for(moved) is hull.triangles
    assert len(hull.edges) == 12
    assert len(pl.geometry.convex_hull(moved).edges) > len(hull.edges)


def test_vibrating_octahedron_keeps_outward_winding() -> None:
    # Equatorial and axial oxygens move by different amounts in a polar mode.
    reference = np.vstack((np.eye(3), -np.eye(3))) * [1.98, 1.98, 2.04]
    hull = pl.geometry.convex_hull(reference)
    assert hull.triangles.shape == (8, 3)
    for phase in np.linspace(0, 2 * np.pi, 61):
        points = reference.copy()
        points[:, 2] += np.sin(phase) * np.array([0.23, 0.23, 0.10] * 2)
        for triangles in (hull.triangles_for(points), pl.geometry.convex_hull(points).triangles):
            a, b, c = points[triangles].transpose(1, 0, 2)
            assert np.all(np.einsum("ij,ij->i", np.cross(b - a, c - a), a) > 0)


@pytest.mark.parametrize(
    "bad",
    [
        None,
        CUBE[:3],
        CUBE[:4],
        CUBE[:, :2],
        CUBE * np.nan,
        CUBE * [0, 0, 1],
        np.vstack((CUBE, CUBE[0])),
    ],
)
def test_invalid_hull(bad) -> None:
    with pytest.raises(ValueError):
        pl.geometry.convex_hull(bad)


def test_reused_topology_rejects_changed_count_collapse_and_inversion() -> None:
    hull = pl.geometry.convex_hull(CUBE)
    collapsed = CUBE.copy()
    collapsed[0] = (CUBE[1] + CUBE[3]) / 2
    for points in [CUBE[:-1], CUBE * np.nan, collapsed, -CUBE]:
        with pytest.raises(ValueError):
            hull.triangles_for(points)
