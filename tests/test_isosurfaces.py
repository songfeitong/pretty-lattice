from collections import Counter
from itertools import pairwise

import numpy as np
import pytest
from pymatgen.core import Structure

import pretty_lattice as pl
from pretty_lattice._marching_cubes import CORNERS, EDGES, SQUARE_TABLE
from pretty_lattice._mc_tables import EDGE_TABLE, TRI_TABLE

HEX = np.array([[1, 0, 0], [-0.5, np.sqrt(0.75), 0], [0, 0, 1.25]])


def boundary(row):
    triangles = row[row >= 0].reshape(-1, 3).tolist()
    edges = Counter(tuple(sorted(edge)) for tri in triangles for edge in pairwise(tri + tri[:1]))
    return {e for e, n in edges.items() if n == 1}


def test_all_1536_cube_face_contours_match_square_caps():
    edge_ids = {frozenset(pair): i for i, pair in enumerate(EDGES)}
    for case, triangles in enumerate(TRI_TABLE):
        edges = boundary(triangles)
        assert int(EDGE_TABLE[case]) == sum(1 << int(e) for e in set(triangles) if e >= 0)
        for dim in range(3):
            for high in (0, 1):
                corners = np.roll(CORNERS[:4], dim + 1, axis=1)
                corners[:, dim] = high
                ids = [np.flatnonzero((CORNERS == p).all(axis=1)).item() for p in corners]
                face_ids = [edge_ids[frozenset(e)] for e in pairwise(ids + ids[:1])]
                mask = sum(((case >> j) & 1) << i for i, j in enumerate(ids))
                segments = {
                    tuple(sorted((face_ids[a - 4], face_ids[b - 4])))
                    for a, b in boundary(SQUARE_TABLE[mask])
                    if a >= 4 and b >= 4
                }
                assert segments == {e for e in edges if set(e) <= set(face_ids)}, (case, dim, high)


def unpack(scene, index=0):
    doc = scene.compile()
    mesh = doc.meshBuffers[index]
    data = doc.buffer_assets[mesh.sha256]
    vertices, normals = np.frombuffer(data, "<f4", 6 * mesh.vertexCount).reshape(2, -1, 3)
    triangles = np.frombuffer(data, "<u4", offset=24 * mesh.vertexCount).reshape(-1, 3)
    assert len(triangles) == mesh.triangleCount
    assert np.array_equal(np.unique(triangles), np.arange(mesh.vertexCount))
    np.testing.assert_allclose(np.linalg.norm(normals, axis=1), 1, atol=1e-7)
    return vertices + mesh.meshOrigin, normals.astype(float), triangles


def closed(vertices, faces, euler):
    points, ix = np.unique(vertices, axis=0, return_inverse=True)
    f = ix[faces]
    edges = f[:, [[0, 1], [1, 2], [2, 0]]].reshape(-1, 2)
    undirected, n = np.unique(np.sort(edges, axis=1), axis=0, return_counts=True)
    assert (n == 2).all()
    assert len(np.unique(edges, axis=0)) == len(edges)
    assert len(points) - len(undirected) + len(faces) == euler


def outward(vertices, normals, faces):
    a, b, c = vertices[faces.T]
    cross = np.cross(b - a, c - a)
    assert ((cross * normals[faces].mean(axis=1)).sum(axis=1) > 0).all()


def corner_volume(cell=HEX, n=32):
    frac = np.moveaxis(np.indices((n,) * 3), 0, -1) / n
    xyz = ((frac + 0.5) % 1 - 0.5) @ cell
    return pl.Volume.from_array(-np.square(xyz).sum(axis=-1), cell=cell)


@pytest.mark.parametrize("left", [True, False])
@pytest.mark.parametrize("below", [False, True])
def test_hex_covariant_normals_centered_corner_atom_and_winding(left, below):
    cell = HEX.copy()
    if left:
        cell[2] *= -1
    vol = corner_volume(cell)
    scene = pl.Scene()
    summary = scene.isosurface(
        -vol if below else vol,
        level=0.04 if below else -0.04,
        inside="below" if below else "above",
        bounds=((-0.5, 0.5),) * 3,
    )
    assert not summary.warnings and not summary.touched_boundary
    xyz, normals, faces = unpack(scene)
    closed(xyz, faces, 2)
    outward(xyz, normals, faces)
    radial = xyz / np.linalg.norm(xyz, axis=1)[:, None]
    cosine = (radial * normals).sum(axis=1) / np.linalg.norm(normals, axis=1)
    assert np.degrees(np.arccos(np.clip(cosine, -1, 1))).max() < 0.5


def test_six_caps_and_exact_periodic_seam_normals():
    vol = corner_volume()
    scene = pl.Scene()
    result = scene.isosurface(vol, level=-0.04)
    assert result.touched_boundary and scene.compile().meshBuffers[0].side == "front"
    xyz, normals, faces = unpack(scene)
    closed(xyz, faces, 16)
    outward(xyz, normals, faces)
    frac = xyz @ np.linalg.inv(HEX)
    for axis, direction in enumerate(np.linalg.inv(HEX).T):
        for high in (0, 1):
            on_plane = faces[np.isclose(frac[faces, axis], high, atol=1e-7).all(axis=1)]
            assert len(on_plane) > 0
            expected = (1 if high else -1) * direction / np.linalg.norm(direction)
            np.testing.assert_allclose(
                normals[on_plane], np.broadcast_to(expected, on_plane.shape + (3,)), atol=1e-7
            )
    scene = pl.Scene()
    scene.isosurface(vol, level=-0.04, cap=False)
    assert scene.compile().meshBuffers[0].side == "double"
    xyz, normals, _ = unpack(scene)
    frac = xyz @ np.linalg.inv(HEX)
    for axis in range(3):

        def seam(x, axis=axis):
            mask = np.isclose(frac[:, axis], x, atol=1e-7)
            return {
                tuple(np.delete(p, axis).round(6)): tuple(n)
                for p, n in zip(frac[mask], normals[mask], strict=True)
            }

        assert seam(0) and seam(0) == seam(1)


def test_supercell_has_no_internal_caps():
    vol = corner_volume(n=20)
    scene = pl.Scene.from_structure(
        Structure(HEX, ["H"], [[0, 0, 0]]), repeat=(2, 2, 1), bonding=None
    )
    scene.isosurface(vol, level=-0.04)
    xyz, normals, faces = unpack(scene)
    closed(xyz, faces, 36)
    outward(xyz, normals, faces)
    frac = xyz @ np.linalg.inv(HEX)
    np.testing.assert_allclose(frac.max(axis=0), [2, 2, 1], atol=1e-7)
    for axis in (0, 1):
        assert not np.isclose(frac[faces, axis], 1, atol=1e-7).all(axis=1).any()


def test_fractional_clipping_interpolated_corners_and_caps():
    bounds = np.array([[-0.113, 0.143], [-0.091, 0.157], [-0.077, 0.129]])
    vol = corner_volume(n=24)
    scene = pl.Scene()
    scene.isosurface(vol, level=-0.028, bounds=bounds)
    xyz, normals, faces = unpack(scene)
    closed(xyz, faces, 2)
    outward(xyz, normals, faces)
    frac = xyz @ np.linalg.inv(HEX)
    np.testing.assert_allclose(frac.min(axis=0), bounds[:, 0], atol=1e-7)
    np.testing.assert_allclose(frac.max(axis=0), bounds[:, 1], atol=1e-7)
    interior = ((frac > bounds[:, 0] + 1e-7) & (frac < bounds[:, 1] - 1e-7)).all(axis=1)
    np.testing.assert_allclose(vol.sample(xyz[interior]), -0.028, atol=1e-8)


def test_exact_hits_culling_and_open_boundary_warning():
    i, j, k = np.indices((9, 9, 9))
    v = pl.Volume.from_array(i + j + k, spacing=[1, 1, 1], pbc=False, origin=[1e8, -1e8, 0])
    scene = pl.Scene()
    summary = scene.isosurface(v, level=10)
    assert summary.touched_boundary and "boundary" in summary.warnings[0]
    assert scene.compile().meshBuffers[0].side == "double"
    xyz, normals, faces = unpack(scene)
    assert len(np.unique(xyz, axis=0)) == len(xyz)
    np.testing.assert_allclose((xyz - v.origin).sum(axis=1), 10)
    outward(xyz, normals, faces)
    closed_scene = pl.Scene()
    closed_scene.isosurface(v, level=10, cap=True)
    xyz, normals, faces = unpack(closed_scene)
    closed(xyz, faces, 2)
    outward(xyz, normals, faces)
    assert scene.isosurface(v, level=30).warnings
    assert len(scene.compile().meshBuffers) == 1


def test_bipolar_defaults_and_zero_gradient_fallback():
    values = np.broadcast_to([1, -1], (2, 2, 2))
    v = pl.Volume.from_array(values, cell=np.eye(3))
    scene = pl.Scene()
    with pytest.raises(ValueError, match="positive"):
        scene.isosurface(v, level=0, bipolar=True)
    summary = scene.isosurface(v, level=0.2, bipolar=True, flat_shading=True)
    assert summary.levels == (0.2, -0.2)
    a, b = scene.compile().meshBuffers
    assert (a.color, b.color) == ("#ba9240", "#247184")
    assert a.flatShading and b.flatShading
    for i in [0, 1]:
        outward(*unpack(scene, i))


def test_coincident_opposite_faces_are_removed():
    field = np.abs(np.indices((4, 4, 4))[0] - 1)
    volume = pl.Volume.from_array(field, spacing=(1, 1, 1), pbc=False)
    scene = pl.Scene()
    result = scene.isosurface(volume, level=0, cap=False)
    assert result.triangle_count == 0 and result.warnings
    assert not scene.compile().buffer_assets


@pytest.mark.parametrize("cap", [False, True])
def test_constant_field_fractional_bounds_produce_no_spurious_isosurface(cap):
    volume = pl.Volume.from_array(np.full((3, 3, 3), 0.1), cell=np.eye(3))
    scene = pl.Scene()
    result = scene.isosurface(volume, level=0.1, bounds=((0.07, 0.93),) * 3, cap=cap)
    assert result.triangle_count == 0
    assert result.warnings
    assert not scene.compile().meshBuffers


def test_isosurface_default_glossy_in_modern_matte_and_explicit_override():
    import copy
    import pickle

    values = np.broadcast_to([1.0, -1.0], (2, 2, 2))
    vol = pl.Volume.from_array(values, cell=np.eye(3))
    scene = pl.Scene()
    scene.isosurface(vol, level=0.2, bipolar=True)
    scene.isosurface(vol, level=0.2, material="modern-matte")

    # Under default modern-matte, auto isosurfaces compile as explicit "glossy",
    # while explicit material="modern-matte" stays "modern-matte".
    doc_matte = scene.compile()
    assert [mb.material for mb in doc_matte.meshBuffers] == ["glossy", "glossy", "modern-matte"]

    # Switching scene.material later updates auto isosurfaces (e.g. inherits 2d),
    # without touching explicit overrides.
    scene.material = "2d"
    doc_2d = scene.compile()
    assert [mb.material for mb in doc_2d.meshBuffers] == [None, None, "modern-matte"]
    dumped_2d = doc_2d.model_dump()
    assert "material" not in dumped_2d["meshBuffers"][0]
    assert dumped_2d["meshBuffers"][2]["material"] == "modern-matte"

    # Deepcopy and pickle retain auto-material tracking.
    scene.material = "modern-matte"
    for clone in (copy.deepcopy(scene), pickle.loads(pickle.dumps(scene))):
        assert [mb.material for mb in clone.compile().meshBuffers] == [
            "glossy",
            "glossy",
            "modern-matte",
        ]
