import os
from itertools import product

import numpy as np
import pytest

import pretty_lattice as pl

CUBE = np.array(list(product([-1.0, 1.0], repeat=3)))


def test_polyhedron_styles_and_fixed_boundary_round_trip():
    scene = pl.Scene()
    hull = pl.geometry.convex_hull(CUBE)
    points = CUBE.copy()
    points[0, 2] -= 0.15
    scene.polyhedron(
        points,
        topology=hull,
        color="#00abcd",
        material="glossy",
        opacity=0.24,
        edges={"width_px": 2.5},
        legend="Cage",
    )
    scene.polyhedron(points, flat_shading=False, side="front")
    doc = scene.compile()
    fixed, dynamic = doc.meshes
    assert fixed.triangles == hull.triangles.tolist()
    assert fixed.edgeIndices == hull.edges.tolist()
    assert fixed.vertices == points.tolist()
    assert fixed.flatShading and fixed.side == "double" and fixed.opacity == 0.24
    assert fixed.color == "#00abcd" and fixed.material == "glossy"
    assert scene.legend()["Cage"].edge_width_px == 2.5
    assert not dynamic.flatShading and dynamic.side == "front"
    assert "edgeIndices" not in dynamic.model_dump()
    assert pl.RenderDocument.model_validate_json(doc.model_dump_json()) == doc


@pytest.mark.parametrize("pairs", [[], [[0, 0]], [[0, 3]], [[1, 0], [0, 1]], [[-1, 1]], [[2, 4]]])
def test_explicit_edges_are_unique_triangle_edges(pairs):
    scene = pl.Scene()
    with pytest.raises(ValueError, match="edgeIndices"):
        scene.mesh(CUBE[:4], [[0, 1, 2], [2, 1, 3]], edges={}, edge_indices=pairs)
    assert not scene.compile().meshes


def test_invalid_inputs_leave_scene_unchanged():
    scene = pl.Scene()
    with pytest.raises(ValueError, match="edge style"):
        scene.mesh(CUBE, [[0, 1, 2]], edge_indices=[[0, 1]])
    with pytest.raises(TypeError, match="topology"):
        scene.polyhedron(CUBE, topology=[[0, 1, 2]])
    with pytest.raises(ValueError, match="inverted"):
        scene.polyhedron(-CUBE, topology=pl.geometry.convex_hull(CUBE), legend="Cage")
    assert not scene.compile().meshes and not list(scene.legend())


@pytest.mark.skipif(not os.getenv("PRETTY_LATTICE_BROWSER"), reason="Needs a browser and web build")
def test_oscillating_octahedron_has_stable_face_lighting():
    # A polar mode displaces the apical and equatorial oxygens unequally.
    ref = np.repeat(np.eye(3)[[1, 0, 2]], 2, axis=0) * [1.985, 1.985, 2.035]
    ref[1::2] *= -1
    ref[4:, 2] -= 0.049
    hull = pl.geometry.convex_hull(ref)
    frame = pl.Frame.fixed(240, 240, pixels_per_angstrom=50)

    def scenes():
        for i in (6, 7, 8, 9, 10):
            points = ref.copy()
            points[:, 2] -= np.sin(i * np.pi / 60) * np.array([0.235] * 4 + [0.104] * 2)
            scene = pl.Scene()
            scene.camera = pl.Camera.cartesian([0.48, -1, 0.32], up=[0, 0, 1])
            scene.polyhedron(points, topology=hull, color="#729cdd", opacity=0.5, edges={})
            yield scene

    with pl.Session(backend="software") as session:
        images = [
            np.asarray(r.image.convert("RGB"), dtype=np.int16)
            for r in session.render_frames(scenes(), frame=frame, supersampling=1)
        ]
    assert len(images) == 5
    interior = np.all(np.max(images, axis=3) < 254, axis=0)
    assert interior.sum() > 5000
    # Moving edges affect a narrow band. A normal flip recolors whole faces.
    changed = np.max(np.abs(np.diff(images, axis=0)), axis=3) > 8
    assert np.max(changed[:, interior].mean(axis=1)) < 0.1
