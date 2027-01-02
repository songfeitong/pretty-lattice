import warnings
from pathlib import Path

import numpy as np
import pytest

import pretty_lattice as pl

SQUARE = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]]
INCONSISTENT = [[0, 1, 2], [0, 3, 2]]


def test_inconsistent_winding_warns_at_call_site_without_rewriting_triangles():
    scene = pl.Scene()
    with pytest.warns(UserWarning, match=r"winding.*scene.polyhedron") as caught:
        scene.mesh(SQUARE, INCONSISTENT)
    assert len(caught) == 1
    assert Path(caught[0].filename) == Path(__file__)
    assert scene.compile().meshes[0].triangles == INCONSISTENT


@pytest.mark.parametrize("scale", [1e-3, 1, 1e3])
def test_near_cancellation_even_with_oppositely_traversed_edge(scale):
    points = np.array([[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 1, 1e-8]]) * scale
    with pytest.warns(UserWarning, match=r"nearly cancel.*flat_shading"):
        pl.Scene().mesh(points, [[0, 1, 2], [1, 0, 3]])


@pytest.mark.parametrize(
    "options",
    [
        {"normals": [[0, 0, 1]] * 4},
        {"flat_shading": True},
        {"shading": "unlit"},
        {"material": "2d"},
        {"opacity": 0, "edges": {"width_px": 1}},
    ],
)
def test_mesh_without_automatic_lighting_is_quiet(options):
    with warnings.catch_warnings():
        warnings.simplefilter("error")
        pl.Scene().mesh(SQUARE, INCONSISTENT, **options)


def test_mesh_material_overrides_unlit_scene():
    scene = pl.Scene()
    scene.material = "2d"
    with warnings.catch_warnings():
        warnings.simplefilter("error")
        scene.mesh(SQUARE, INCONSISTENT)
    with pytest.warns(UserWarning, match="winding"):
        scene.mesh(SQUARE, INCONSISTENT, material="glossy")


def test_open_mesh_unused_vertices_and_nonmanifold_junction_are_quiet():
    points = [*SQUARE, [0, 0, 1]]
    scene = pl.Scene()
    with warnings.catch_warnings():
        warnings.simplefilter("error")
        scene.mesh(points, [[0, 1, 2], [0, 2, 3]])
        scene.mesh(points, [[0, 1, 2], [0, 2, 3], [2, 0, 4]])


def test_corner_sharing_triangles_can_cancel_without_a_shared_edge():
    # Kagome triangles point in opposite directions in the plane, but both
    # should face the same way when illuminated.
    points = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [-1, 0, 0], [0, -1, 0]]
    with pytest.warns(UserWarning, match="nearly cancel"):
        pl.Scene().mesh(points, [[0, 1, 2], [0, 4, 3]])
    with warnings.catch_warnings():
        warnings.simplefilter("error")
        pl.Scene().mesh(points, [[0, 1, 2], [0, 3, 4]])
