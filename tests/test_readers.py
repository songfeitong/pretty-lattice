from __future__ import annotations

import ast
import tomllib
from pathlib import Path

import pytest
from pymatgen.core import Structure

from pretty_lattice.structures.readers import (
    StructureReadError,
    read_structure,
    read_structure_bytes,
    safe_upload_name,
)
from pretty_lattice.structures.scene import build_scene_response

PROJECT_ROOT = Path(__file__).parents[1]
FIXTURE_DIR = Path(__file__).parent / "fixtures" / "structures"
BACKEND_STRUCTURE_MODULES = sorted(
    (PROJECT_ROOT / "src" / "pretty_lattice" / "structures").glob("*.py")
)

CIF_FIXTURES = [
    ("Al2O3.cif", 30, {"Al", "O"}, "Al2O3", 167, "trigonal", "D3d"),
    (
        "Ba2Ca2Cu3HgO8.cif",
        16,
        {"Ba", "Ca", "Cu", "Hg", "O"},
        "Ba2Ca2Cu3HgO8",
        123,
        "tetragonal",
        "D4h",
    ),
    ("Hg3Cl4O.cif", 32, {"Hg", "Cl", "O"}, "Hg3Cl4O", 198, "cubic", "T"),
    ("LiFePO4.cif", 28, {"Li", "Fe", "P", "O"}, "LiFePO4", 62, "orthorhombic", "D2h"),
    ("MoS2.cif", 6, {"Mo", "S"}, "MoS2", 194, "hexagonal", "D6h"),
    ("NaCl.cif", 8, {"Na", "Cl"}, "NaCl", 225, "cubic", "Oh"),
    ("Si.cif", 8, {"Si"}, "Si", 227, "cubic", "Oh"),
    ("Sm(Mo3S4)2.cif", 45, {"Sm", "Mo", "S"}, "Sm(Mo3S4)2", 148, "trigonal", "C3i"),
    ("SrTiO3.cif", 5, {"Sr", "Ti", "O"}, "SrTiO3", 221, "cubic", "Oh"),
    ("TiO2.cif", 6, {"Ti", "O"}, "TiO2", 136, "tetragonal", "D4h"),
]


@pytest.mark.parametrize(
    (
        "filename",
        "atom_count",
        "elements",
        "formula",
        "space_group_number",
        "crystal_system",
        "point_group_schoenflies",
    ),
    CIF_FIXTURES,
)
def test_read_cif_fixtures(
    filename: str,
    atom_count: int,
    elements: set[str],
    formula: str,
    space_group_number: int,
    crystal_system: str,
    point_group_schoenflies: str,
) -> None:
    structure = read_structure(FIXTURE_DIR / filename)
    scene = build_scene_response(structure)

    assert isinstance(structure, Structure)
    assert len(structure) == atom_count
    assert {element.symbol for element in structure.composition.elements} == elements
    assert scene["summary"]["formula"] == formula
    assert scene["summary"]["atomCount"] == atom_count
    assert scene["summary"]["symmetry"]["spaceGroupNumber"] == space_group_number
    assert scene["summary"]["symmetry"]["crystalSystem"] == crystal_system
    assert scene["summary"]["symmetry"]["pointGroupSchoenflies"] == point_group_schoenflies


def test_read_cif_fixture_from_bytes() -> None:
    payload = (FIXTURE_DIR / "NaCl.cif").read_bytes()

    structure = read_structure_bytes(payload, filename="NaCl.cif")

    assert isinstance(structure, Structure)
    assert len(structure) == 8
    assert {element.symbol for element in structure.composition.elements} == {"Na", "Cl"}


def test_read_poscar_named_bytes_uses_pymatgen_filename_detection() -> None:
    payload = b"""NaCl
1.0
5.64 0 0
0 5.64 0
0 0 5.64
Na Cl
1 1
Direct
0 0 0
0.5 0.5 0.5
"""

    structure = read_structure_bytes(payload, filename="POSCAR")

    assert len(structure) == 2
    assert structure.composition.reduced_formula == "NaCl"


def test_invalid_structure_bytes_raise_project_error() -> None:
    with pytest.raises(StructureReadError, match="Could not parse invalid.cif"):
        read_structure_bytes(b"not a structure", filename="invalid.cif")


def test_safe_upload_name_sanitizes_paths_and_special_names() -> None:
    assert safe_upload_name(r"C:\structures\POSCAR.gz") == "POSCAR.gz"
    assert safe_upload_name("nested/dir/sample@v2.cif") == "sample_v2.cif"
    assert safe_upload_name("..") == "uploaded-structure"
    assert safe_upload_name("") == "uploaded-structure"


def test_project_runtime_dependencies_are_pymatgen_core_level() -> None:
    dependencies = tomllib.loads((PROJECT_ROOT / "pyproject.toml").read_text())["project"][
        "dependencies"
    ]
    dependency_names = {_dependency_name(dependency) for dependency in dependencies}

    assert {"pymatgen-core", "scipy", "rich", "anyio"} <= dependency_names
    assert "pymatgen" not in dependency_names
    assert "ase" not in dependency_names
    assert "spglib" not in dependency_names


@pytest.mark.parametrize("module_path", BACKEND_STRUCTURE_MODULES)
def test_backend_structure_modules_avoid_direct_ase_and_spglib_imports(
    module_path: Path,
) -> None:
    imported_roots = _imported_roots(module_path.read_text())

    assert "ase" not in imported_roots
    assert "spglib" not in imported_roots


def _dependency_name(dependency: str) -> str:
    base_name = dependency.split("[", maxsplit=1)[0]
    for separator in (">", "<", "=", "~", "!"):
        base_name = base_name.split(separator, maxsplit=1)[0]
    return base_name.strip().lower()


def _imported_roots(source: str) -> set[str]:
    roots: set[str] = set()
    for node in ast.walk(ast.parse(source)):
        if isinstance(node, ast.Import):
            roots.update(alias.name.split(".", maxsplit=1)[0] for alias in node.names)
        elif isinstance(node, ast.ImportFrom) and node.module:
            roots.add(node.module.split(".", maxsplit=1)[0])
    return roots
