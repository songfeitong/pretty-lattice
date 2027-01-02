from __future__ import annotations

from pathlib import Path

import pytest

import pretty_lattice.structures.polyhedra as polyhedra_module
from pretty_lattice.structures.readers import read_structure
from pretty_lattice.structures.scene import build_scene_response

FIXTURE_DIR = Path(__file__).parent / "fixtures" / "structures"


def test_scene_response_generates_polyhedra_for_complete_coordination_environment() -> None:
    structure = read_structure(FIXTURE_DIR / "SrTiO3.cif")

    scene = build_scene_response(structure)
    atoms = scene["atoms"]
    ti_polyhedron = next(
        polyhedron
        for polyhedron in scene["polyhedra"]
        if atoms[polyhedron["centerAtomIndex"]]["id"] == "Ti-1"
    )

    assert atoms[ti_polyhedron["hullAtomIndices"][0]]["id"] == "Ti-1"
    assert len(ti_polyhedron["hullAtomIndices"]) == 7
    assert len(ti_polyhedron["faces"]) == 8
    assert "color" not in ti_polyhedron
    assert set(ti_polyhedron["hullAtomIndices"]).issubset(range(len(atoms)))
    assert all(len(face) == 3 for face in ti_polyhedron["faces"])
    assert all(
        0 <= vertex_index < len(ti_polyhedron["hullAtomIndices"])
        for face in ti_polyhedron["faces"]
        for vertex_index in face
    )


def test_polyhedron_faces_have_stable_coplanar_triangulation() -> None:
    cube_positions = [
        [0.0, 0.0, 0.0],
        [1.0, 0.0, 0.0],
        [0.0, 1.0, 0.0],
        [1.0, 1.0, 0.0],
        [0.0, 0.0, 1.0],
        [1.0, 0.0, 1.0],
        [0.0, 1.0, 1.0],
        [1.0, 1.0, 1.0],
    ]
    shuffled_positions = [cube_positions[index] for index in [7, 2, 5, 0, 6, 1, 4, 3]]

    cube_faces = polyhedra_module._polyhedron_faces_from_positions(cube_positions)
    shuffled_faces = polyhedra_module._polyhedron_faces_from_positions(shuffled_positions)

    assert len(cube_faces) == 12
    assert _face_coordinate_keys(cube_positions, cube_faces) == _face_coordinate_keys(
        shuffled_positions,
        shuffled_faces,
    )


def test_polyhedron_faces_cluster_coplanar_facets_across_rounding_boundaries() -> None:
    # Perturb vertices on a square face by 4e-8 so adjacent triangles straddle a
    # 1e-8 rounding boundary in both normal and offset, while remaining coplanar
    # within tolerance.
    perturbed_cube = [
        [0.0, 0.0, 0.0],
        [1.0, 0.0, 4e-8],
        [0.0, 1.0, 4e-8],
        [1.0, 1.0, 8e-8],
        [0.0, 0.0, 1.0],
        [1.0, 0.0, 1.0],
        [0.0, 1.0, 1.0],
        [1.0, 1.0, 1.0],
    ]
    # Also add an extra nearly-coplanar corner perturbation on the top face (z ≈ 1 + 4e-8).
    perturbed_cube[7] = [1.0, 1.0, 1.0 + 4e-8]

    faces = polyhedra_module._polyhedron_faces_from_positions(perturbed_cube)

    assert len(faces) == 12


def test_polyhedron_faces_ignore_interior_coplanar_hull_points() -> None:
    cube_positions_with_face_center = [
        [0.0, 0.0, 0.0],
        [1.0, 0.0, 0.0],
        [0.0, 1.0, 0.0],
        [1.0, 1.0, 0.0],
        [0.5, 0.5, 0.0],
        [0.0, 0.0, 1.0],
        [1.0, 0.0, 1.0],
        [0.0, 1.0, 1.0],
        [1.0, 1.0, 1.0],
    ]

    faces = polyhedra_module._polyhedron_faces_from_positions(cube_positions_with_face_center)

    assert len(faces) == 12
    assert all(4 not in face for face in faces)


def test_scene_response_suppresses_reverse_and_same_species_polyhedron_centers() -> None:
    sr_tio3_scene = build_scene_response(read_structure(FIXTURE_DIR / "SrTiO3.cif"))
    si_scene = build_scene_response(read_structure(FIXTURE_DIR / "Si.cif"))

    sr_tio3_centers = {
        sr_tio3_scene["atoms"][polyhedron["centerAtomIndex"]]["id"]
        for polyhedron in sr_tio3_scene["polyhedra"]
    }

    assert "Ti-1" in sr_tio3_centers
    assert all(not center.startswith("O-") for center in sr_tio3_centers)
    assert si_scene["polyhedra"] == []
    assert "warnings" not in si_scene


def test_scene_response_polyhedra_follow_selected_bond_algorithm() -> None:
    structure = read_structure(FIXTURE_DIR / "Al2O3.cif")

    crystal_scene = build_scene_response(structure, bond_algorithm="crystal-nn")
    minimum_distance_scene = build_scene_response(structure, bond_algorithm="minimum-distance")
    cutoff_dict_scene = build_scene_response(structure, bond_algorithm="cut-off-dict")

    assert len(crystal_scene["polyhedra"]) == 24
    assert minimum_distance_scene["bonds"]
    assert minimum_distance_scene["polyhedra"]
    assert cutoff_dict_scene["bonds"]
    assert cutoff_dict_scene["polyhedra"]
    assert "warnings" not in crystal_scene
    assert "warnings" not in minimum_distance_scene
    assert "warnings" not in cutoff_dict_scene


def test_scene_response_returns_warning_when_polyhedra_analysis_fails(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    structure = read_structure(FIXTURE_DIR / "SrTiO3.cif")

    def fail_polyhedra(**_kwargs: object) -> list[dict[str, object]]:
        raise RuntimeError("polyhedra hull unavailable")

    monkeypatch.setattr(polyhedra_module, "build_polyhedra", fail_polyhedra)

    scene = build_scene_response(structure)

    assert scene["bonds"]
    assert scene["polyhedra"] == []
    assert scene["warnings"] == [
        {
            "code": "polyhedra-analysis-failed",
            "message": "Polyhedra analysis with CrystalNN failed: polyhedra hull unavailable",
        }
    ]


def test_explicit_connectivity_recalculation_keeps_polyhedra_failure_nonfatal(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    structure = read_structure(FIXTURE_DIR / "SrTiO3.cif")

    def fail_polyhedra(**_kwargs: object) -> list[dict[str, object]]:
        raise RuntimeError("polyhedra hull unavailable")

    monkeypatch.setattr(polyhedra_module, "build_polyhedra", fail_polyhedra)

    scene = build_scene_response(structure, include_connectivity=True)

    assert scene["connectivity"] == "ready"
    assert scene["bonds"]
    assert scene["polyhedra"] == []
    assert scene["warnings"] == [
        {
            "code": "polyhedra-analysis-failed",
            "message": "Polyhedra analysis with CrystalNN failed: polyhedra hull unavailable",
        }
    ]


def test_empty_polyhedra_result_is_not_a_warning() -> None:
    structure = read_structure(FIXTURE_DIR / "Si.cif")

    scene = build_scene_response(structure)

    assert scene["bonds"]
    assert scene["polyhedra"] == []
    assert "warnings" not in scene


def test_degenerate_polyhedron_centers_are_skipped_without_warning(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    structure = read_structure(FIXTURE_DIR / "SrTiO3.cif")

    monkeypatch.setattr(polyhedra_module, "_polyhedron_faces_from_positions", lambda _positions: [])

    scene = build_scene_response(structure)

    assert scene["bonds"]
    assert scene["polyhedra"] == []
    assert "warnings" not in scene


def test_polyhedron_faces_are_translation_invariant_and_closed_manifold() -> None:
    center = [2.0, 0.0, 2.0]
    relative_ligands = [
        [-1.0, -1.0, -1.0],
        [-1.0, -1.0, 1.0],
        [-1.0, 1.0, -1.0],
        [-1.0, 1.0, 1.0],
        [1.0, -1.0, -1.0],
        [1.0, -1.0, 1.0],
        [1.0, 1.0, -1.0],
        [1.0, 1.0, 1.0],
        [-1.0, 0.0, 1.0002],
    ]
    original_positions = [
        center,
        *([center[axis] + delta[axis] for axis in range(3)] for delta in relative_ligands),
    ]
    periodic_shift = [12.0, 0.0, 0.0]
    shifted_positions = [
        [position[axis] + periodic_shift[axis] for axis in range(3)]
        for position in original_positions
    ]

    original_faces = polyhedra_module._polyhedron_faces_from_positions(original_positions)
    shifted_faces = polyhedra_module._polyhedron_faces_from_positions(shifted_positions)

    assert original_faces == shifted_faces
    assert _edge_incidence_counts(original_faces) == {2}
    assert _edge_incidence_counts(shifted_faces) == {2}
    assert polyhedra_module._is_closed_oriented_manifold(original_faces)
    assert polyhedra_module._is_closed_oriented_manifold(shifted_faces)


def test_polyhedron_faces_fall_back_to_convex_hull_when_merge_is_not_manifold(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    cube_positions = [
        [0.0, 0.0, 0.0],
        [1.0, 0.0, 0.0],
        [0.0, 1.0, 0.0],
        [1.0, 1.0, 0.0],
        [0.0, 0.0, 1.0],
        [1.0, 0.0, 1.0],
        [0.0, 1.0, 1.0],
        [1.0, 1.0, 1.0],
    ]
    monkeypatch.setattr(
        polyhedra_module,
        "_merge_coplanar_hull_faces",
        lambda _positions, _triangles: polyhedra_module._HullMesh([[0, 1, 2]], [[0, 1, 2]]),
    )

    faces = polyhedra_module._polyhedron_faces_from_positions(cube_positions)

    assert len(faces) == 12
    assert _edge_incidence_counts(faces) == {2}
    assert polyhedra_module._is_closed_oriented_manifold(faces)


def test_polyhedron_faces_never_return_open_mesh_for_sub_picometer_near_coplanar_vertex() -> None:
    # Regression test: 9th O at +3e-13 produces a near-zero-area sliver on ConvexHull.
    # Fallback must preserve a closed oriented manifold (or skip), never return open edges.
    offsets = [
        [-1.0, -1.0, -1.0],
        [-1.0, -1.0, 1.0],
        [-1.0, 1.0, -1.0],
        [-1.0, 1.0, 1.0],
        [1.0, -1.0, -1.0],
        [1.0, -1.0, 1.0],
        [1.0, 1.0, -1.0],
        [1.0, 1.0, 1.0],
        [-1.0, 0.0, 1.0 + 3e-13],
    ]
    positions = [[2.0 + dx, 0.0 + dy, 2.0 + dz] for dx, dy, dz in offsets]

    faces = polyhedra_module._polyhedron_faces_from_positions(positions)

    assert faces == [] or (
        _edge_incidence_counts(faces) == {2}
        and polyhedra_module._is_closed_oriented_manifold(faces)
    )


def _edge_incidence_counts(faces: list[list[int]]) -> set[int]:
    counts: dict[tuple[int, int], int] = {}
    for face in faces:
        for index in range(3):
            start = face[index]
            end = face[(index + 1) % 3]
            edge = (start, end) if start < end else (end, start)
            counts[edge] = counts.get(edge, 0) + 1
    return set(counts.values())


def _face_coordinate_keys(
    positions: list[list[float]],
    faces: list[list[int]],
) -> set[tuple[tuple[float, float, float], ...]]:
    return {
        tuple(
            sorted(
                (
                    round(positions[index][0], 8),
                    round(positions[index][1], 8),
                    round(positions[index][2], 8),
                )
                for index in face
            )
        )
        for face in faces
    }
