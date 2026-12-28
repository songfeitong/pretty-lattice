from __future__ import annotations

import json
import warnings
from pathlib import Path

import pytest
from pymatgen.core import Lattice, Structure

import pretty_lattice.structures.connectivity as connectivity_module
from pretty_lattice.structures.contract import (
    BOND_FAMILY_KEY_SEPARATOR,
    IMAGE_REASON_ORDER,
    PREVIEW_LIMIT_ERROR_CODES,
    SCENE_CONTRACT,
    SCENE_CONTRACT_VERSION,
    VISIBILITY_DEPENDENCY_ORDER,
)
from pretty_lattice.structures.readers import read_structure
from pretty_lattice.structures.scene import build_scene_response
from pretty_lattice.structures.schema import (
    LARGE_STRUCTURE_ATOM_COUNT,
    MEDIUM_STRUCTURE_ATOM_COUNT,
    classify_structure_size,
    default_bond_algorithm_for_atom_count,
)
from pretty_lattice.structures.warning_policy import THIRD_PARTY_STRUCTURE_WARNING_PACKAGE_NAMES

PROJECT_ROOT = Path(__file__).parents[1]
FIXTURE_DIR = Path(__file__).parent / "fixtures" / "structures"
EXAMPLES_DIR = PROJECT_ROOT / "web" / "public" / "examples"


def test_scene_contract_loader_exposes_unified_constants() -> None:
    import pretty_lattice.structures as structures_pkg

    assert structures_pkg.build_scene_response is build_scene_response
    assert callable(structures_pkg.read_structure)
    assert structures_pkg.SceneBuildOptions is not None
    assert structures_pkg.PreviewLimits is not None
    assert SCENE_CONTRACT_VERSION == 2
    assert BOND_FAMILY_KEY_SEPARATOR == "|"
    assert IMAGE_REASON_ORDER == ("boundary", "bonded")
    assert VISIBILITY_DEPENDENCY_ORDER == ("boundaryAtoms", "oneHopBondedAtoms")
    assert PREVIEW_LIMIT_ERROR_CODES["bondSearchTooExpensive"] == "bond-search-too-expensive"
    assert (
        PREVIEW_LIMIT_ERROR_CODES["bondCutoffSearchTooExpensive"]
        == "bond-cutoff-search-too-expensive"
    )
    assert SCENE_CONTRACT["version"] == SCENE_CONTRACT_VERSION


def test_scene_response_shape_excludes_renderer_visual_data() -> None:
    structure = read_structure(FIXTURE_DIR / "SrTiO3.cif")

    scene = build_scene_response(structure)
    canonical_atoms = [atom for atom in scene["atoms"] if not atom["isPeriodicImage"]]
    periodic_image_atoms = [atom for atom in scene["atoms"] if atom["isPeriodicImage"]]
    boundary_image_atoms = [atom for atom in scene["atoms"] if "boundary" in atom["imageReasons"]]
    bonded_image_atoms = [atom for atom in scene["atoms"] if "bonded" in atom["imageReasons"]]

    assert scene["cell"]["vectors"][0] == [3.91270131, 0.0, 0.0]
    assert canonical_atoms[0] == {
        "id": "Sr-0",
        "siteId": "Sr-0",
        "siteIndex": 0,
        "element": "Sr",
        "position": [0.0, 0.0, 0.0],
        "fractionalPosition": [0.0, 0.0, 0.0],
        "imageOffset": [0, 0, 0],
        "isPeriodicImage": False,
        "imageReasons": [],
        "visibilityDependencies": [],
        "visibilityDependencyGroups": [],
    }
    assert "color" not in canonical_atoms[0]
    assert "radius" not in canonical_atoms[0]
    assert "radii" not in canonical_atoms[0]
    assert [atom["element"] for atom in canonical_atoms] == [
        "Sr",
        "Ti",
        "O",
        "O",
        "O",
    ]
    assert len(periodic_image_atoms) > 10
    assert len(boundary_image_atoms) == 10
    assert len(bonded_image_atoms) > 0
    assert scene["bonds"]
    assert scene["polyhedra"]
    assert 0 <= scene["bonds"][0]["startAtomIndex"] < len(scene["atoms"])
    assert 0 <= scene["bonds"][0]["endAtomIndex"] < len(scene["atoms"])
    assert scene["summary"] == {
        "formula": "SrTiO3",
        "atomCount": 5,
        "cell": {
            "a": "3.91",
            "b": "3.91",
            "c": "3.91",
            "alpha": "90.0",
            "beta": "90.0",
            "gamma": "90.0",
        },
        "parameters": {
            "a": pytest.approx(3.91270131),
            "b": pytest.approx(3.91270131),
            "c": pytest.approx(3.91270131),
            "alpha": pytest.approx(90.0),
            "beta": pytest.approx(90.0),
            "gamma": pytest.approx(90.0),
            "volume": pytest.approx(3.91270131**3),
        },
        "elementCounts": {"Sr": 1, "Ti": 1, "O": 3},
        "symmetry": {
            "available": True,
            "spaceGroup": "Pm-3m",
            "spaceGroupNumber": 221,
            "pointGroup": "m-3m",
            "pointGroupSchoenflies": "Oh",
            "crystalSystem": "cubic",
            "latticeSystem": "cubic",
        },
    }
    assert scene.keys() == {
        "cell",
        "atoms",
        "bonds",
        "bondFamilies",
        "polyhedra",
        "summary",
        "connectivity",
        "bondAlgorithm",
    }
    assert scene["bondFamilies"] == [
        {
            "key": "Sr|O",
            "elements": ["Sr", "O"],
            "minLength": pytest.approx(2.7666976290584877),
            "maxLength": pytest.approx(2.7666976290584886),
        },
        {
            "key": "Ti|O",
            "elements": ["Ti", "O"],
            "minLength": pytest.approx(1.956350655),
            "maxLength": pytest.approx(1.9563506550000005),
        },
    ]
    first_bond = scene["bonds"][0]
    assert first_bond["id"].startswith("bond:")
    assert first_bond["relationId"].startswith("bond-relation:")
    assert first_bond["familyKey"] == "Sr|O"
    assert first_bond["relativeImageOffset"] == [
        end - start
        for start, end in zip(
            first_bond["startImageOffset"],
            first_bond["endImageOffset"],
            strict=True,
        )
    ]
    assert first_bond["length"] == pytest.approx(2.7666976290584877)


@pytest.mark.parametrize("example_name", ["Al2O3", "LiFePO4"])
def test_static_example_scenes_conform_to_current_scene_contract(example_name: str) -> None:
    example_path = EXAMPLES_DIR / f"{example_name}.scene.json"
    scene = json.loads(example_path.read_text(encoding="utf-8"))

    assert scene.keys() == {
        "cell",
        "atoms",
        "bonds",
        "bondFamilies",
        "polyhedra",
        "summary",
        "connectivity",
        "bondAlgorithm",
    }
    assert scene["connectivity"] == "ready"
    assert scene["bondAlgorithm"] == "crystal-nn"
    assert scene["atoms"]
    assert scene["bonds"]
    assert scene["bondFamilies"]
    assert scene["polyhedra"]
    assert set(scene["summary"]["parameters"]) == {
        "a",
        "b",
        "c",
        "alpha",
        "beta",
        "gamma",
        "volume",
    }
    assert sum(scene["summary"]["elementCounts"].values()) == scene["summary"]["atomCount"]

    for record in [*scene["atoms"], *scene["bonds"], *scene["polyhedra"]]:
        groups = [frozenset(group) for group in record["visibilityDependencyGroups"]]
        for i, left in enumerate(groups):
            for j, right in enumerate(groups):
                if i != j:
                    assert not left.issubset(right)
        expected_union = set().union(*groups) if groups else set()
        assert set(record["visibilityDependencies"]) == expected_union


def test_third_party_structure_warnings_are_suppressed() -> None:
    structure_path = FIXTURE_DIR / "MoS2.cif"

    with warnings.catch_warnings(record=True) as captured_warnings:
        warnings.simplefilter("always")
        structure = read_structure(structure_path)
        scene = build_scene_response(structure, bond_algorithm="crystal-nn")

    leaked_third_party_warnings = [
        warning
        for warning in captured_warnings
        if _is_third_party_structure_warning(warning.filename)
    ]

    assert scene["bonds"]
    assert leaked_third_party_warnings == []


@pytest.mark.parametrize(
    ("atom_count", "expected_algorithm"),
    [
        (5, "crystal-nn"),
        (MEDIUM_STRUCTURE_ATOM_COUNT - 1, "crystal-nn"),
        (MEDIUM_STRUCTURE_ATOM_COUNT, "cut-off-dict"),
    ],
)
def test_scene_response_defaults_bonding_by_structure_size(
    monkeypatch: pytest.MonkeyPatch,
    atom_count: int,
    expected_algorithm: str,
) -> None:
    captured_algorithms: list[str] = []

    def capture_connectivity(**kwargs: object) -> connectivity_module.ConnectivityResult:
        captured_algorithms.append(str(kwargs["bond_algorithm"]))
        return connectivity_module.ConnectivityResult(bonds=[], connections_by_source={})

    monkeypatch.setattr(connectivity_module, "build_connectivity", capture_connectivity)
    structure = Structure(
        Lattice.cubic(1.0),
        ["C"] * atom_count,
        [[index / atom_count, 0.25, 0.25] for index in range(atom_count)],
    )

    build_scene_response(structure)

    assert captured_algorithms == [expected_algorithm]


@pytest.mark.parametrize(
    ("atom_count", "size", "algorithm"),
    [
        (255, "small", "crystal-nn"),
        (256, "medium", "cut-off-dict"),
        (1023, "medium", "cut-off-dict"),
        (1024, "large", "cut-off-dict"),
    ],
)
def test_structure_size_boundaries(atom_count: int, size: str, algorithm: str) -> None:
    assert classify_structure_size(atom_count) == size
    assert default_bond_algorithm_for_atom_count(atom_count) == algorithm


def test_large_scene_defers_connectivity(monkeypatch: pytest.MonkeyPatch) -> None:
    def fail_connectivity(**_kwargs: object) -> connectivity_module.ConnectivityResult:
        raise AssertionError("connectivity must be deferred")

    monkeypatch.setattr(connectivity_module, "build_connectivity", fail_connectivity)
    structure = Structure(
        Lattice.cubic(1.0),
        ["C"] * LARGE_STRUCTURE_ATOM_COUNT,
        [
            [index / LARGE_STRUCTURE_ATOM_COUNT, 0.25, 0.25]
            for index in range(LARGE_STRUCTURE_ATOM_COUNT)
        ],
    )

    scene = build_scene_response(structure)

    assert scene["connectivity"] == "deferred"
    assert scene["bondAlgorithm"] == "cut-off-dict"
    assert scene["bonds"] == []
    assert scene["bondFamilies"] == []
    assert scene["polyhedra"] == []
    assert all("bonded" not in atom["imageReasons"] for atom in scene["atoms"])


def _is_third_party_structure_warning(filename: str) -> bool:
    path_parts = set(Path(filename).parts)
    return any(
        package_name in path_parts for package_name in THIRD_PARTY_STRUCTURE_WARNING_PACKAGE_NAMES
    )
