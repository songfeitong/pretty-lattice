from __future__ import annotations

from pathlib import Path

import pytest
from pymatgen.core import Lattice, Structure

from pretty_lattice.structures.normalization import normalize_structure_for_preview
from pretty_lattice.structures.periodic_images import (
    AtomRecord,
    SceneSite,
    merge_atom_visibility_dependencies,
)
from pretty_lattice.structures.readers import read_structure
from pretty_lattice.structures.scene import build_scene_response

FIXTURE_DIR = Path(__file__).parent / "fixtures" / "structures"


@pytest.mark.parametrize(
    ("fractional_position", "expected_offsets"),
    [
        ([0.0, 0.5, 0.5], {(0, 0, 0), (1, 0, 0)}),
        ([0.0, 0.0, 0.5], {(0, 0, 0), (1, 0, 0), (0, 1, 0), (1, 1, 0)}),
        (
            [0.0, 0.0, 0.0],
            {
                (0, 0, 0),
                (0, 0, 1),
                (0, 1, 0),
                (0, 1, 1),
                (1, 0, 0),
                (1, 0, 1),
                (1, 1, 0),
                (1, 1, 1),
            },
        ),
    ],
)
def test_periodic_boundary_images_close_faces_edges_and_corners(
    fractional_position: list[float],
    expected_offsets: set[tuple[int, int, int]],
) -> None:
    structure = _structure_from_fractional_positions(["C"], [fractional_position])

    scene = build_scene_response(structure)
    boundary_atoms = [atom for atom in scene["atoms"] if "boundary" in atom["imageReasons"]]

    assert {tuple(atom["imageOffset"]) for atom in boundary_atoms} == (
        expected_offsets - {(0, 0, 0)}
    )
    assert {atom["siteId"] for atom in boundary_atoms} <= {"C-0"}
    assert len(boundary_atoms) == len(expected_offsets) - 1
    assert scene["summary"]["atomCount"] == 1


def test_near_upper_boundary_canonicalizes_to_half_open_cell() -> None:
    structure = _structure_from_fractional_positions(["C"], [[1.0 - 1e-8, 0.5, 0.5]])

    scene = build_scene_response(structure)

    canonical_atom = next(atom for atom in scene["atoms"] if not atom["isPeriodicImage"])
    image_atom = next(atom for atom in scene["atoms"] if atom["isPeriodicImage"])

    assert canonical_atom["fractionalPosition"] == [0.0, 0.5, 0.5]
    assert canonical_atom["position"] == [0.0, 0.5, 0.5]
    assert image_atom["imageOffset"] == [1, 0, 0]
    assert image_atom["fractionalPosition"] == [1.0, 0.5, 0.5]
    assert image_atom["position"] == [1.0, 0.5, 0.5]
    assert "boundary" in image_atom["imageReasons"]
    assert "boundaryAtoms" in image_atom["visibilityDependencies"]


def test_non_periodic_structure_keeps_only_canonical_atom_instances() -> None:
    structure = _structure_from_fractional_positions(
        ["C"],
        [[0.25, 0.25, 0.25]],
        pbc=False,
    )

    scene = build_scene_response(structure)

    assert len(scene["atoms"]) == 1
    assert scene["atoms"][0]["siteId"] == "C-0"
    assert scene["atoms"][0]["imageOffset"] == [0, 0, 0]
    assert scene["atoms"][0]["isPeriodicImage"] is False
    assert scene["atoms"][0]["imageReasons"] == []
    assert scene["atoms"][0]["visibilityDependencies"] == []
    assert scene["atoms"][0]["visibilityDependencyGroups"] == []
    assert scene["bonds"] == []
    assert scene["summary"]["atomCount"] == 1


def test_preview_normalization_folds_periodic_sites_without_sanitizing() -> None:
    structure = Structure(
        Lattice.from_parameters(2.0, 3.0, 4.0, 80.0, 90.0, 100.0),
        ["O", "C"],
        [[1.2, -0.1, 0.5], [0.25, 0.25, 0.25]],
        charge=1,
        site_properties={"magmom": [2.0, 1.0]},
        labels=["O-outside", "C-inside"],
        properties={"source": "normalization-test"},
        to_unit_cell=False,
    )

    normalized = normalize_structure_for_preview(structure)

    assert [[float(value) for value in site.frac_coords] for site in structure] == [
        [1.2, -0.1, 0.5],
        [0.25, 0.25, 0.25],
    ]
    assert [[float(value) for value in site.frac_coords] for site in normalized] == [
        [pytest.approx(0.2), pytest.approx(0.9), 0.5],
        [0.25, 0.25, 0.25],
    ]
    assert [site.species_string for site in normalized] == ["O", "C"]
    assert normalized.lattice == structure.lattice
    assert normalized.site_properties == {"magmom": [2.0, 1.0]}
    assert normalized.labels == ["O-outside", "C-inside"]
    assert normalized.properties == {"source": "normalization-test"}
    assert normalized._charge == 1


def test_merge_atom_visibility_dependencies_minimizes_superset_groups() -> None:
    site = SceneSite(
        index=0,
        site_id="O-0",
        element_symbol="O",
        fractional_position=[0.0, 0.5, 0.5],
        canonical_image_offset=(0, 0, 0),
    )

    # Boundary first, then boundary + one-hop superset.
    first = AtomRecord(site=site, image_offset=(1, 0, 0))
    merge_atom_visibility_dependencies(first, ("boundaryAtoms",))
    merge_atom_visibility_dependencies(first, ("boundaryAtoms", "oneHopBondedAtoms"))

    assert first.visibility_dependency_groups == [frozenset({"boundaryAtoms"})]
    assert first.visibility_dependencies == {"boundaryAtoms"}

    # Superset first, then narrower subset.
    second = AtomRecord(site=site, image_offset=(1, 0, 0))
    merge_atom_visibility_dependencies(second, ("boundaryAtoms", "oneHopBondedAtoms"))
    merge_atom_visibility_dependencies(second, ("oneHopBondedAtoms",))

    assert second.visibility_dependency_groups == [frozenset({"oneHopBondedAtoms"})]
    assert second.visibility_dependencies == {"oneHopBondedAtoms"}


@pytest.mark.parametrize("filename", ["SrTiO3.cif", "Al2O3.cif", "LiFePO4.cif", "NaCl.cif"])
def test_atom_and_bond_visibility_dependency_groups_are_always_minimal(filename: str) -> None:
    scene = build_scene_response(read_structure(FIXTURE_DIR / filename))

    for record in [*scene["atoms"], *scene["bonds"], *scene["polyhedra"]]:
        groups = [frozenset(group) for group in record["visibilityDependencyGroups"]]
        for i, left in enumerate(groups):
            for j, right in enumerate(groups):
                if i != j:
                    assert not left.issubset(right), f"Non-minimal groups in {filename}: {groups}"
        expected_union = set().union(*groups) if groups else set()
        assert set(record["visibilityDependencies"]) == expected_union


def _structure_from_fractional_positions(
    species: list[str],
    fractional_positions: list[list[float]],
    *,
    pbc: bool = True,
) -> Structure:
    return Structure(
        Lattice.cubic(1.0, pbc=(pbc, pbc, pbc)),
        species,
        fractional_positions,
        coords_are_cartesian=False,
        to_unit_cell=False,
    )
