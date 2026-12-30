from __future__ import annotations

import hashlib
import json
import subprocess
import sys
from pathlib import Path

import pytest
from pymatgen.core import Lattice, Structure

from pretty_lattice.figure_spec import (
    BOND_ALGORITHMS,
    COLOR_SCHEMES,
    MATERIAL_PRESETS,
    validate_figure_spec,
)
from pretty_lattice.inspect_structure import inspect_structure_file
from pretty_lattice.structures.readers import StructureReadError
from pretty_lattice.structures.schema import LARGE_STRUCTURE_ATOM_COUNT

FIXTURE_DIR = Path(__file__).parent / "fixtures" / "structures"


def test_inspect_srtio3_returns_complete_v1_report() -> None:
    path = FIXTURE_DIR / "SrTiO3.cif"
    expected_sha256 = hashlib.sha256(path.read_bytes()).hexdigest()

    report = inspect_structure_file(path)

    assert report["version"] == 1
    assert report["source"] == {"name": "SrTiO3.cif", "sha256": expected_sha256}
    assert report["structure"] == {
        "formula": "SrTiO3",
        "atomCount": 5,
        "elementCounts": {"Sr": 1, "Ti": 1, "O": 3},
        "sizeTier": "small",
        "periodic": [True, True, True],
    }
    assert report["lattice"]["lengthUnit"] == "angstrom"
    assert report["lattice"]["angleUnit"] == "degree"
    assert report["lattice"]["parameters"]["a"] == pytest.approx(3.91270131)
    assert len(report["lattice"]["vectors"]) == 3

    assert report["symmetry"] == {
        "available": True,
        "spaceGroup": "Pm-3m",
        "spaceGroupNumber": 221,
        "pointGroup": "m-3m",
        "crystalSystem": "cubic",
        "latticeSystem": "cubic",
        "symprec": 1e-5,
        "reason": None,
    }
    assert report["connectivity"]["status"] == "ready"
    assert report["connectivity"]["algorithm"] == "crystal-nn"
    assert report["connectivity"]["bondCount"] > 0
    assert report["connectivity"]["bondRelationCount"] == 18
    assert [fam["key"] for fam in report["connectivity"]["bondFamilies"]] == ["Sr|O", "Ti|O"]

    assert report["polyhedra"]["status"] == "ready"
    assert report["polyhedra"]["canonicalCenterCount"] == 2
    assert set(report["polyhedra"]["centerElements"]) == {"Sr", "Ti"}

    assert report["views"]["default"] == "standard"
    suggested_cameras = [item["camera"] for item in report["views"]["suggestions"]]
    assert {"view": [0, 0, 1]} in suggested_cameras
    assert {"view": [1, 1, 0]} in suggested_cameras
    assert {"view": [1, 1, 1]} in suggested_cameras
    for suggestion in report["views"]["suggestions"]:
        validate_figure_spec({"version": 1, "camera": suggestion["camera"]})

    assert report["capabilities"] == {
        "materialPresets": list(MATERIAL_PRESETS),
        "colorSchemes": list(COLOR_SCHEMES),
        "bondAlgorithms": list(BOND_ALGORITHMS),
    }
    assert report["warnings"] == []
    assert "sites" not in report
    assert "bonds" not in report


def test_inspect_sites_and_bonds_flags_return_canonical_sites_and_deduplicated_relations() -> None:
    report = inspect_structure_file(
        FIXTURE_DIR / "SrTiO3.cif",
        include_sites=True,
        include_bonds=True,
    )

    sites = report["sites"]
    assert len(sites) == 5
    assert [site["siteId"] for site in sites] == ["Sr-0", "Ti-1", "O-2", "O-3", "O-4"]
    assert [site["siteIndex"] for site in sites] == [0, 1, 2, 3, 4]
    assert set(sites[0]) == {"siteId", "siteIndex", "element", "fractionalPosition", "position"}

    bonds = report["bonds"]
    assert len(bonds) == report["connectivity"]["bondRelationCount"]
    relation_ids = [bond["relationId"] for bond in bonds]
    assert len(relation_ids) == len(set(relation_ids))
    assert set(bonds[0]) == {
        "relationId",
        "familyKey",
        "elements",
        "length",
        "startSiteId",
        "endSiteId",
    }


def test_inspect_layered_and_monoclinic_view_suggestions(tmp_path: Path) -> None:
    monoclinic = Structure(
        Lattice.monoclinic(5.0, 4.0, 9.0, 105.0),
        ["Si", "O"],
        [[0.0, 0.0, 0.0], [0.5, 0.5, 0.5]],
    )
    mono_path = tmp_path / "monoclinic.cif"
    mono_path.write_text(monoclinic.to(fmt="cif"), encoding="utf-8")

    report = inspect_structure_file(mono_path)
    cameras = [item["camera"] for item in report["views"]["suggestions"]]
    assert {"view": [1, 0, 0]} in cameras
    assert {"view": [0, 1, 0]} in cameras
    assert {"view": [0, 0, 1]} in cameras
    assert {"plane": [0, 0, 1]} in cameras


def test_inspect_large_structure_defers_connectivity_and_marks_symmetry_skipped(
    tmp_path: Path,
) -> None:
    coords = [
        [(i % 16) / 16.0, ((i // 16) % 8) / 8.0, (i // 128) / 8.0]
        for i in range(LARGE_STRUCTURE_ATOM_COUNT)
    ]
    large = Structure(Lattice.cubic(40.0), ["Si"] * LARGE_STRUCTURE_ATOM_COUNT, coords)
    large_path = tmp_path / "large.cif"
    large_path.write_text(large.to(fmt="cif"), encoding="utf-8")

    deferred = inspect_structure_file(large_path, include_bonds=True)
    assert deferred["structure"]["sizeTier"] == "large"
    assert deferred["symmetry"]["available"] is False
    assert deferred["symmetry"]["reason"] == "skipped-large-structure"
    assert deferred["connectivity"] == {
        "status": "deferred",
        "algorithm": "cut-off-dict",
        "bondCount": None,
        "bondRelationCount": None,
        "bondFamilies": [],
    }
    assert deferred["polyhedra"] == {
        "status": "deferred",
        "centerElements": [],
        "canonicalCenterCount": None,
    }
    assert deferred["bonds"] == []

    forced = inspect_structure_file(large_path, include_connectivity=True)
    assert forced["connectivity"]["status"] == "ready"
    assert forced["connectivity"]["bondCount"] is not None
    assert forced["connectivity"]["bondRelationCount"] is not None


def test_inspect_distinguishes_unavailable_symmetry_and_bond_failure(tmp_path: Path) -> None:
    from typer.testing import CliRunner

    from pretty_lattice import Scene, cli

    disordered = Structure(
        Lattice.cubic(5.6),
        [{"Na": 0.6, "K": 0.4}, "Cl"],
        [[0.0, 0.0, 0.0], [0.5, 0.5, 0.5]],
    )
    path = tmp_path / "disordered.cif"
    path.write_text(disordered.to(fmt="cif"), encoding="utf-8")

    report = inspect_structure_file(path)
    assert report["connectivity"]["status"] == "unavailable"
    assert report["connectivity"]["bondCount"] is None
    assert report["connectivity"]["bondRelationCount"] is None
    assert report["connectivity"]["bondFamilies"] == []
    assert report["polyhedra"]["status"] == "unavailable"
    assert report["warnings"][0]["code"] == "bond-analysis-failed"
    assert "bonding=None" in report["warnings"][0]["message"]
    scene = Scene.from_structure(path, bonding=None)
    assert len(scene.atoms) == 2 and len(scene.bonds) == 0
    assert {"Na": 0.6, "K": 0.4} in scene.atoms.compositions
    runner = CliRunner()
    result = runner.invoke(cli.app, ["inspect", str(path), "--json"])
    assert result.exit_code == 0
    assert "bonding=None" in json.loads(result.stdout)["warnings"][0]["message"]
    forced = runner.invoke(cli.app, ["inspect", str(path), "--connectivity"])
    assert forced.exit_code == 1 and "Connectivity calculation failed" in forced.output


def test_inspect_rejects_missing_file_and_invalid_symprec(tmp_path: Path) -> None:
    with pytest.raises(StructureReadError, match="not found"):
        inspect_structure_file(tmp_path / "missing.cif")

    with pytest.raises(ValueError, match="symprec"):
        inspect_structure_file(FIXTURE_DIR / "SrTiO3.cif", symprec=0.0)


def test_inspect_module_does_not_import_fastapi_or_uvicorn() -> None:
    result = subprocess.run(
        [
            sys.executable,
            "-c",
            (
                "import json, sys; "
                "from pretty_lattice.inspect_structure import inspect_structure_file; "
                f"report = inspect_structure_file({str(FIXTURE_DIR / 'SrTiO3.cif')!r}); "
                "print(json.dumps({"
                "'formula': report['structure']['formula'], "
                "'fastapi': 'fastapi' in sys.modules, "
                "'uvicorn': 'uvicorn' in sys.modules"
                "}))"
            ),
        ],
        check=True,
        capture_output=True,
        text=True,
    )
    payload = json.loads(result.stdout)
    assert payload == {"formula": "SrTiO3", "fastapi": False, "uvicorn": False}
