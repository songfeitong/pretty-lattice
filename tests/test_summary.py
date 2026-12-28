from __future__ import annotations

from pathlib import Path

import pytest
from pymatgen.core import Lattice, Structure

import pretty_lattice.structures.summary as summary_module
from pretty_lattice.structures.readers import read_structure
from pretty_lattice.structures.scene import (
    SceneBuildOptions,
    build_scene_response,
    build_scene_spec,
)
from pretty_lattice.structures.schema import LARGE_STRUCTURE_ATOM_COUNT
from pretty_lattice.structures.symmetry import (
    POINT_GROUP_SCHOENFLIES,
    point_group_schoenflies_symbol,
)

FIXTURE_DIR = Path(__file__).parent / "fixtures" / "structures"


def test_point_group_schoenflies_mapping_covers_crystallographic_point_groups() -> None:
    assert len(POINT_GROUP_SCHOENFLIES) == 32
    assert point_group_schoenflies_symbol("m-3m") == "Oh"
    assert point_group_schoenflies_symbol("-3m") == "D3d"
    assert point_group_schoenflies_symbol("-42m") == "D2d"
    assert point_group_schoenflies_symbol("-6m2") == "D3h"
    assert point_group_schoenflies_symbol(None) is None
    assert point_group_schoenflies_symbol("not-a-point-group") is None


def test_structure_summary_includes_numeric_parameters_and_element_counts() -> None:
    structure = read_structure(FIXTURE_DIR / "SrTiO3.cif")

    summary = summary_module.build_structure_summary(structure)

    assert summary["cell"] == {
        "a": "3.91",
        "b": "3.91",
        "c": "3.91",
        "alpha": "90.0",
        "beta": "90.0",
        "gamma": "90.0",
    }
    assert summary["parameters"] == {
        "a": pytest.approx(3.91270131),
        "b": pytest.approx(3.91270131),
        "c": pytest.approx(3.91270131),
        "alpha": pytest.approx(90.0),
        "beta": pytest.approx(90.0),
        "gamma": pytest.approx(90.0),
        "volume": pytest.approx(3.91270131**3),
    }
    assert summary["elementCounts"] == {"Sr": 1, "Ti": 1, "O": 3}


def test_disordered_structure_element_counts_use_dominant_species() -> None:
    structure = Structure(
        Lattice.cubic(5.0),
        [{"Na": 0.6, "K": 0.4}, "Cl"],
        [[0.0, 0.0, 0.0], [0.5, 0.5, 0.5]],
    )

    summary = summary_module.build_structure_summary(structure)

    assert summary["elementCounts"] == {"Na": 1, "Cl": 1}
    assert sum(summary["elementCounts"].values()) == summary["atomCount"]


def test_scene_summary_marks_non_periodic_symmetry_unavailable() -> None:
    structure = Structure(
        Lattice.cubic(4.0, pbc=(False, False, False)),
        ["H", "O"],
        [[0.0, 0.0, 0.0], [0.0, 0.0, 1.0]],
        coords_are_cartesian=True,
    )

    scene = build_scene_response(structure)

    assert scene["summary"]["symmetry"] == {
        "available": False,
        "spaceGroup": None,
        "spaceGroupNumber": None,
        "pointGroup": None,
        "pointGroupSchoenflies": None,
        "crystalSystem": None,
        "latticeSystem": None,
    }


def test_large_structure_summary_skips_symmetry_analysis(monkeypatch: pytest.MonkeyPatch) -> None:
    def fail_spacegroup_analysis(*_args: object, **_kwargs: object) -> None:
        pytest.fail("Large structure summaries should skip SpacegroupAnalyzer.")

    monkeypatch.setattr(summary_module, "SpacegroupAnalyzer", fail_spacegroup_analysis)
    structure = Structure(
        Lattice.cubic(1.0),
        ["Na"] * LARGE_STRUCTURE_ATOM_COUNT,
        [
            [index / LARGE_STRUCTURE_ATOM_COUNT, 0.25, 0.25]
            for index in range(LARGE_STRUCTURE_ATOM_COUNT)
        ],
    )

    summary = summary_module.build_structure_summary(structure)

    assert summary["atomCount"] == LARGE_STRUCTURE_ATOM_COUNT
    assert summary["elementCounts"] == {"Na": LARGE_STRUCTURE_ATOM_COUNT}
    assert summary["symmetry"] == {
        "available": False,
        "spaceGroup": None,
        "spaceGroupNumber": None,
        "pointGroup": None,
        "pointGroupSchoenflies": None,
        "crystalSystem": None,
        "latticeSystem": None,
    }


def test_scene_build_options_passes_symprec_to_summary(monkeypatch: pytest.MonkeyPatch) -> None:
    captured_symprecs: list[float] = []
    original_analyzer = summary_module.SpacegroupAnalyzer

    def capture_analyzer(structure: Structure, *, symprec: float = 1e-5):
        captured_symprecs.append(symprec)
        return original_analyzer(structure, symprec=symprec)

    monkeypatch.setattr(summary_module, "SpacegroupAnalyzer", capture_analyzer)
    structure = read_structure(FIXTURE_DIR / "SrTiO3.cif")

    build_scene_spec(structure, options=SceneBuildOptions(symprec=1e-2))

    assert captured_symprecs == [1e-2]
