from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from math import dist
from pathlib import Path

import numpy as np
import pytest
from pymatgen.core import Lattice, Structure
from pymatgen.core.local_env import CrystalNN, CutOffDictNN, MinimumDistanceNN

import pretty_lattice.structures.connectivity as connectivity_module
import pretty_lattice.structures.neighbors as neighbors_module
from pretty_lattice.structures.normalization import normalize_structure_for_preview
from pretty_lattice.structures.periodic_images import normalize_image_offset, site_element_symbol
from pretty_lattice.structures.preview_limits import PreviewLimitExceeded, PreviewLimits
from pretty_lattice.structures.readers import read_structure
from pretty_lattice.structures.scene import (
    SceneBuildOptions,
    build_scene_response,
    build_scene_spec,
)
from pretty_lattice.structures.schema import (
    CustomBondRecalculationError,
    InvalidBondCutoffOverridesError,
    UnsupportedBondAlgorithmError,
    parse_bond_cutoff_overrides,
)

FIXTURE_DIR = Path(__file__).parent / "fixtures" / "structures"
ALL_CIF_FIXTURES = [
    "Al2O3.cif",
    "Ba2Ca2Cu3HgO8.cif",
    "Hg3Cl4O.cif",
    "LiFePO4.cif",
    "MoS2.cif",
    "NaCl.cif",
    "Si.cif",
    "Sm(Mo3S4)2.cif",
    "SrTiO3.cif",
    "TiO2.cif",
]


def test_scene_response_supports_selected_bond_algorithms() -> None:
    structure = read_structure(FIXTURE_DIR / "SrTiO3.cif")

    default_scene = build_scene_response(structure)
    crystal_scene = build_scene_response(structure, bond_algorithm="crystal-nn")
    minimum_distance_scene = build_scene_response(structure, bond_algorithm="minimum-distance")
    cutoff_dict_scene = build_scene_response(structure, bond_algorithm="cut-off-dict")

    assert default_scene["bonds"]
    assert crystal_scene["bonds"]
    assert minimum_distance_scene["bonds"]
    assert cutoff_dict_scene["bonds"]
    assert default_scene["bonds"] == crystal_scene["bonds"]
    assert "warnings" not in default_scene
    assert "warnings" not in crystal_scene
    assert "warnings" not in minimum_distance_scene
    assert "warnings" not in cutoff_dict_scene


def test_scene_response_rejects_unsupported_bond_algorithm() -> None:
    structure = read_structure(FIXTURE_DIR / "SrTiO3.cif")

    with pytest.raises(UnsupportedBondAlgorithmError, match="Unsupported bond algorithm"):
        build_scene_response(structure, bond_algorithm="custom-cutoff")

    with pytest.raises(UnsupportedBondAlgorithmError, match="Unsupported bond algorithm"):
        build_scene_response(structure, bond_algorithm="voronoi-nn")


def test_custom_family_cutoff_replaces_only_that_family_and_keeps_stable_ids() -> None:
    structure = read_structure(FIXTURE_DIR / "SrTiO3.cif")

    base_scene = build_scene_response(structure, bond_algorithm="crystal-nn")
    custom_scene = build_scene_response(
        structure,
        bond_algorithm="crystal-nn",
        bond_cutoff_overrides={"Sr|O": {"min": 0.0, "max": 2.0}},
    )
    repeated_scene = build_scene_response(structure, bond_algorithm="crystal-nn")

    assert [bond["id"] for bond in repeated_scene["bonds"]] == [
        bond["id"] for bond in base_scene["bonds"]
    ]
    assert [bond["relationId"] for bond in repeated_scene["bonds"]] == [
        bond["relationId"] for bond in base_scene["bonds"]
    ]
    assert not any(bond["familyKey"] == "Sr|O" for bond in custom_scene["bonds"])
    assert {bond["id"] for bond in custom_scene["bonds"] if bond["familyKey"] == "Ti|O"} == {
        bond["id"] for bond in base_scene["bonds"] if bond["familyKey"] == "Ti|O"
    }
    assert custom_scene["bondFamilies"][0] == {
        "key": "Sr|O",
        "elements": ["Sr", "O"],
        "minLength": None,
        "maxLength": None,
    }
    assert len(custom_scene["atoms"]) < len(base_scene["atoms"])
    assert len(custom_scene["polyhedra"]) < len(base_scene["polyhedra"])


def test_custom_family_cutoff_validates_unknown_family_before_expensive_search(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    structure = read_structure(FIXTURE_DIR / "SrTiO3.cif")

    def fail_override_search(*_args: object, **_kwargs: object):
        pytest.fail("Unknown family keys must fail before custom neighbor search runs.")

    monkeypatch.setattr(
        connectivity_module,
        "cutoff_override_neighbor_records_by_site",
        fail_override_search,
    )

    with pytest.raises(
        InvalidBondCutoffOverridesError,
        match="does not exist in the base connectivity",
    ):
        build_scene_response(
            structure,
            bond_algorithm="crystal-nn",
            bond_cutoff_overrides={"Sr|Ti": {"min": 0.0, "max": 1_000.0}},
        )


def test_custom_family_cutoff_rejects_expensive_periodic_neighbor_search() -> None:
    structure = read_structure(FIXTURE_DIR / "SrTiO3.cif")

    with pytest.raises(PreviewLimitExceeded, match="Custom bond cutoffs") as exc_info:
        build_scene_response(
            structure,
            bond_algorithm="crystal-nn",
            bond_cutoff_overrides={"Sr|O": {"min": 0.0, "max": 1_000.0}},
        )

    assert exc_info.value.code == "bond-cutoff-search-too-expensive"


def test_custom_family_cutoff_rejects_clustered_search_before_neighbor_allocation(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    atom_count = 1_100
    structure = Structure(
        Lattice.cubic(1_000),
        ["H"] * atom_count,
        [[index / (atom_count - 1) * 0.0002, 0, 0] for index in range(atom_count)],
    )

    def unexpected_neighbor_list(*_args: object, **_kwargs: object):
        pytest.fail("The bounded preflight must reject before get_neighbor_list.")

    monkeypatch.setattr(structure, "get_neighbor_list", unexpected_neighbor_list)

    with pytest.raises(PreviewLimitExceeded, match="Custom bond cutoffs") as exc_info:
        neighbors_module.bounded_neighbor_list(structure, 1.0, custom_cutoffs=True)

    assert exc_info.value.code == "bond-cutoff-search-too-expensive"


def test_fast_path_preflight_skips_python_loop_for_normal_structures(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    structure = read_structure(FIXTURE_DIR / "SrTiO3.cif") * (4, 4, 4)

    def unexpected_exact_loop(*_args: object, **_kwargs: object) -> int:
        pytest.fail("Fast O(N) subcell upper bound should skip exact Python preflight.")

    monkeypatch.setattr(neighbors_module, "neighbor_candidate_count", unexpected_exact_loop)

    scene = build_scene_response(structure, bond_algorithm="cut-off-dict")

    assert scene["bonds"]


def test_skewed_triclinic_dense_cell_is_rejected_by_preflight(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Highly skewed cell where perpendicular plane spacing is tiny, producing >1M pairs.
    skewed_lattice = Lattice.from_parameters(20.0, 20.0, 0.5, 90.0, 90.0, 5.0)
    structure = Structure(
        skewed_lattice,
        ["H"] * 60,
        [[i / 60.0, 0.0, 0.0] for i in range(60)],
    )

    def unexpected_neighbor_list(*_args: object, **_kwargs: object):
        pytest.fail("Skewed cell with huge image count must be rejected before get_neighbor_list.")

    monkeypatch.setattr(structure, "get_neighbor_list", unexpected_neighbor_list)

    with pytest.raises(PreviewLimitExceeded, match="Periodic neighbor search") as exc_info:
        neighbors_module.bounded_neighbor_list(structure, 20.0, custom_cutoffs=False)

    assert exc_info.value.code == "bond-search-too-expensive"


@pytest.mark.parametrize(
    ("filename", "cutoff"),
    [
        ("SrTiO3.cif", 3.0),
        ("LiFePO4.cif", 2.5),
        ("Al2O3.cif", 2.0),
    ],
)
def test_custom_neighbor_preflight_matches_periodic_neighbor_count(
    filename: str,
    cutoff: float,
) -> None:
    structure = normalize_structure_for_preview(read_structure(FIXTURE_DIR / filename))
    center_indices, *_ = structure.get_neighbor_list(cutoff)

    assert neighbors_module.neighbor_candidate_count(
        structure,
        cutoff,
    ) == len(center_indices)


def test_cutoff_dict_rejects_clustered_search_before_neighbor_allocation(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    atom_count = 1_100
    structure = Structure(
        Lattice.cubic(1_000),
        ["H"] * atom_count,
        [[index / (atom_count - 1) * 0.0002, 0, 0] for index in range(atom_count)],
    )

    def unexpected_neighbor_list(*_args: object, **_kwargs: object):
        pytest.fail("The bounded preflight must reject before get_neighbor_list.")

    monkeypatch.setattr(structure, "get_neighbor_list", unexpected_neighbor_list)

    with pytest.raises(PreviewLimitExceeded, match="Periodic neighbor search") as exc_info:
        neighbors_module.vesta_neighbor_records_by_site(structure)

    assert exc_info.value.code == "bond-search-too-expensive"
    assert "Custom bond cutoffs" not in str(exc_info.value)


@pytest.mark.parametrize("bond_algorithm", ["crystal-nn", "minimum-distance"])
def test_neighbor_analyzers_reject_clustered_search_before_neighbor_allocation(
    monkeypatch: pytest.MonkeyPatch,
    bond_algorithm: str,
) -> None:
    atom_count = 1_100
    structure = Structure(
        Lattice.cubic(1_000),
        ["H"] * atom_count,
        [[0.4 + index / (atom_count - 1) * 0.0002, 0.123, 0.234] for index in range(atom_count)],
    )

    def unexpected_neighbors(*_args: object, **_kwargs: object):
        pytest.fail("The bounded preflight must reject before analyzer neighbor allocation.")

    monkeypatch.setattr(Structure, "get_neighbors", unexpected_neighbors)

    with pytest.raises(PreviewLimitExceeded, match="Periodic neighbor search") as exc_info:
        build_scene_response(
            structure,
            bond_algorithm=bond_algorithm,
            include_connectivity=True,
        )

    assert exc_info.value.code == "bond-search-too-expensive"
    assert "Custom bond cutoffs" not in str(exc_info.value)


def test_custom_family_cutoff_range_is_inclusive_and_cannot_add_a_new_family() -> None:
    structure = read_structure(FIXTURE_DIR / "SrTiO3.cif")
    base_scene = build_scene_response(structure, bond_algorithm="crystal-nn")
    sr_o_maximum = next(
        family["maxLength"] for family in base_scene["bondFamilies"] if family["key"] == "Sr|O"
    )
    sr_o_minimum = next(
        family["minLength"] for family in base_scene["bondFamilies"] if family["key"] == "Sr|O"
    )
    assert sr_o_minimum is not None and sr_o_maximum is not None

    inclusive_scene = build_scene_response(
        structure,
        bond_algorithm="crystal-nn",
        bond_cutoff_overrides={
            "O|Sr": {"min": sr_o_minimum, "max": sr_o_maximum + 1e-3}
        },
    )
    exclude_short_scene = build_scene_response(
        structure,
        bond_algorithm="crystal-nn",
        bond_cutoff_overrides={
            "Sr|O": {"min": sr_o_minimum + 1e-6, "max": sr_o_maximum + 1e-3}
        },
    )

    assert sum(bond["familyKey"] == "Sr|O" for bond in inclusive_scene["bonds"]) == sum(
        bond["familyKey"] == "Sr|O" for bond in base_scene["bonds"]
    )
    assert sum(bond["familyKey"] == "Sr|O" for bond in exclude_short_scene["bonds"]) < sum(
        bond["familyKey"] == "Sr|O" for bond in base_scene["bonds"]
    )
    with pytest.raises(
        InvalidBondCutoffOverridesError,
        match="does not exist in the base connectivity",
    ):
        build_scene_response(
            structure,
            bond_algorithm="crystal-nn",
            bond_cutoff_overrides={"Sr|Ti": {"min": 0.0, "max": 3.0}},
        )


@pytest.mark.parametrize(
    ("raw_value", "error_pattern"),
    [
        ("not-json", "JSON object"),
        ("[]", "JSON object"),
        ('{"": {"min": 0, "max": 2}}', "needs a family key"),
        ('{"Sr|O": {"min": 0}}', "must contain min and max"),
        ('{"Sr|O": {"min": 0, "max": 2, "extra": 1}}', "must contain min and max"),
        ('{"Sr|O": {"min": true, "max": 2}}', "numeric bounds"),
        ('{"Sr|O": {"min": 0, "max": "2"}}', "numeric bounds"),
        ('{"Sr|O": {"min": -0.1, "max": 2}}', "0 <= min < max"),
        ('{"Sr|O": {"min": 2, "max": 2}}', "0 <= min < max"),
        ('{"Sr|O": {"min": 3, "max": 2}}', "0 <= min < max"),
        ('{"Sr|O": {"min": 0, "max": NaN}}', "0 <= min < max"),
        ('{"Sr|O": {"min": 0, "max": Infinity}}', "0 <= min < max"),
        (f'{{"Sr|O": {{"min": 0, "max": {10**400}}}}}', "0 <= min < max"),
    ],
)
def test_parse_bond_cutoff_overrides_rejects_malformed_inputs(
    raw_value: str,
    error_pattern: str,
) -> None:
    with pytest.raises(InvalidBondCutoffOverridesError, match=error_pattern):
        parse_bond_cutoff_overrides(raw_value)


def test_parse_bond_cutoff_overrides_handles_empty_and_too_many_families() -> None:
    assert parse_bond_cutoff_overrides(None) == {}
    assert parse_bond_cutoff_overrides("") == {}
    assert parse_bond_cutoff_overrides('{" Sr|O ": {"min": 0, "max": 2.5}}') == {
        "Sr|O": {"min": 0.0, "max": 2.5}
    }

    too_many = "{" + ",".join(f'"A{i}|B{i}":{{"min":0,"max":1}}' for i in range(1025)) + "}"
    with pytest.raises(InvalidBondCutoffOverridesError, match="too many families"):
        parse_bond_cutoff_overrides(too_many)


def test_cutoff_dict_bonding_uses_batched_neighbor_table(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    structure = read_structure(FIXTURE_DIR / "SrTiO3.cif")
    captured_calls: list[tuple[int, float]] = []
    original_get_neighbor_list = Structure.get_neighbor_list

    def capture_get_neighbor_list(
        self: Structure,
        radius: float,
        *args: object,
        **kwargs: object,
    ) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
        captured_calls.append((len(self), radius))
        return original_get_neighbor_list(self, radius, *args, **kwargs)

    def fail_get_all_neighbors(*_args: object, **_kwargs: object) -> None:
        pytest.fail("Cutoff connectivity should not create PeriodicNeighbor tables.")

    monkeypatch.setattr(Structure, "get_neighbor_list", capture_get_neighbor_list)
    monkeypatch.setattr(Structure, "get_all_neighbors", fail_get_all_neighbors)

    scene = build_scene_response(structure, bond_algorithm="cut-off-dict")

    assert captured_calls == [
        (len(structure), neighbors_module._VESTA_CUTOFF_CONFIG.max_distance)
    ]
    assert scene["bonds"]
    assert "warnings" not in scene


def test_vesta_cutoff_config_is_immutable_and_reused_between_requests(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    structure = read_structure(FIXTURE_DIR / "SrTiO3.cif")

    def fail_reload(*_args: object, **_kwargs: object) -> None:
        pytest.fail("VESTA cutoffs should not be parsed during a request.")

    monkeypatch.setattr(CutOffDictNN, "from_preset", fail_reload)

    first_scene = build_scene_response(structure, bond_algorithm="cut-off-dict")
    second_scene = build_scene_response(structure, bond_algorithm="cut-off-dict")

    assert first_scene == second_scene
    with pytest.raises(TypeError):
        neighbors_module._VESTA_CUTOFF_CONFIG.symbol_codes["X"] = 0  # type: ignore[index]
    with pytest.raises(ValueError):
        neighbors_module._VESTA_CUTOFF_CONFIG.cutoff_matrix[0, 0] = 0.0
    with pytest.raises(ValueError):
        neighbors_module._VESTA_CUTOFF_CONFIG.cutoff_matrix.setflags(write=True)


def test_vesta_cutoff_config_is_safe_for_concurrent_neighbor_tables() -> None:
    structure = read_structure(FIXTURE_DIR / "SrTiO3.cif")

    with ThreadPoolExecutor(max_workers=4) as executor:
        neighbor_tables = list(
            executor.map(
                lambda _index: neighbors_module.vesta_neighbor_records_by_site(structure),
                range(8),
            )
        )

    assert all(table == neighbor_tables[0] for table in neighbor_tables)


@pytest.mark.parametrize(
    ("bond_algorithm", "analyzer_type"),
    [
        ("crystal-nn", CrystalNN),
        ("minimum-distance", MinimumDistanceNN),
    ],
)
def test_site_neighbor_analysis_is_reused_for_boundary_images(
    monkeypatch: pytest.MonkeyPatch,
    bond_algorithm: str,
    analyzer_type: type[CrystalNN] | type[MinimumDistanceNN],
) -> None:
    structure = read_structure(FIXTURE_DIR / "SrTiO3.cif")
    analyzed_site_indices: list[int] = []
    original_get_nn_info = analyzer_type.get_nn_info

    def capture_get_nn_info(
        self: object,
        structure_arg: Structure,
        site_index: int,
    ) -> list[dict[str, object]]:
        analyzed_site_indices.append(site_index)
        return original_get_nn_info(self, structure_arg, site_index)

    monkeypatch.setattr(analyzer_type, "get_nn_info", capture_get_nn_info)

    scene = build_scene_response(structure, bond_algorithm=bond_algorithm)

    assert analyzed_site_indices == list(range(len(structure)))
    assert scene["bonds"]
    assert "warnings" not in scene


def test_vesta_cutoff_filter_is_strict_and_keeps_neighbor_order(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    structure = Structure(
        Lattice.cubic(10.0),
        ["C", "H"],
        [[0.0, 0.0, 0.0], [0.1, 0.0, 0.0]],
    )
    config = neighbors_module._VESTA_CUTOFF_CONFIG
    cutoff = config.cutoff_matrix[config.symbol_codes["C"], config.symbol_codes["H"]]

    def cutoff_boundary_neighbor_list(
        *_args: object,
        **_kwargs: object,
    ) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
        return (
            np.array([0, 0, 0]),
            np.array([1, 1, 1]),
            np.array([[2, 0, 0], [3, 0, 0], [4, 0, 0]]),
            np.array([np.nextafter(cutoff, -np.inf), cutoff, np.nextafter(cutoff, np.inf)]),
        )

    monkeypatch.setattr(Structure, "get_neighbor_list", cutoff_boundary_neighbor_list)

    neighbors = neighbors_module.vesta_neighbor_records_by_site(structure)

    assert neighbors == [
        [neighbors_module.NeighborRecord(site_index=1, image=(2, 0, 0))],
        [],
    ]


def test_vesta_cutoff_records_match_legacy_order_for_all_fixtures() -> None:
    analyzer = CutOffDictNN.from_preset("vesta_2019")

    for filename in ALL_CIF_FIXTURES:
        structure = read_structure(FIXTURE_DIR / filename)
        expected: list[list[tuple[int, tuple[int, int, int]]]] = []
        for site, neighbors in zip(
            structure,
            structure.get_all_neighbors(analyzer._max_dist),
            strict=True,
        ):
            site_symbol = site_element_symbol(site)
            expected.append(
                [
                    (
                        int(neighbor.index),
                        normalize_image_offset(neighbor.image),
                    )
                    for neighbor in neighbors
                    if neighbor.nn_distance
                    < analyzer._lookup_dict.get(site_symbol, {}).get(
                        site_element_symbol(neighbor), 0.0
                    )
                ]
            )

        actual = [
            [(neighbor.site_index, neighbor.image) for neighbor in site_neighbors]
            for site_neighbors in neighbors_module.vesta_neighbor_records_by_site(structure)
        ]

        assert actual == expected, filename


def test_vesta_cutoff_uses_dominant_element_for_disordered_sites() -> None:
    structure = Structure(
        Lattice.cubic(10.0),
        [{"Na": 0.6, "K": 0.4}, "Cl"],
        [[0.0, 0.0, 0.0], [0.35, 0.0, 0.0]],
    )

    neighbors = neighbors_module.vesta_neighbor_records_by_site(structure)

    assert site_element_symbol(structure[0]) == "Na"
    assert neighbors == [[], []]


def test_vesta_cutoff_uses_element_symbols_for_oxidized_sites() -> None:
    structure = Structure(
        Lattice.cubic(4.0),
        ["Na", "Cl"],
        [[0.0, 0.0, 0.0], [0.5, 0.0, 0.0]],
    )
    structure.add_oxidation_state_by_element({"Na": 1, "Cl": -1})

    neighbors = neighbors_module.vesta_neighbor_records_by_site(structure)

    assert [[neighbor.site_index for neighbor in row] for row in neighbors] == [
        [1, 1],
        [0, 0],
    ]


def test_cutoff_dict_bonding_keeps_boundary_bonds_local_after_canonicalizing_sites() -> None:
    structure = read_structure(FIXTURE_DIR / "SrTiO3.cif") * (2, 2, 2)

    scene = build_scene_response(structure, bond_algorithm="cut-off-dict")
    atoms = scene["atoms"]
    bond_lengths = [
        dist(
            atoms[bond["startAtomIndex"]]["position"],
            atoms[bond["endAtomIndex"]]["position"],
        )
        for bond in scene["bonds"]
    ]

    assert bond_lengths
    assert max(bond_lengths) == pytest.approx(2.76669762905849)
    assert all(length < 3.0 for length in bond_lengths)


@pytest.mark.parametrize("bond_algorithm", ["crystal-nn", "minimum-distance", "cut-off-dict"])
def test_scene_response_normalizes_out_of_cell_sites_before_bonding(
    bond_algorithm: str,
) -> None:
    structure = Structure(
        Lattice.cubic(10.0),
        ["C", "C"],
        [[-0.1, 0.5, 0.5], [0.0, 0.5, 0.5]],
        coords_are_cartesian=False,
        to_unit_cell=False,
    )

    scene = build_scene_response(structure, bond_algorithm=bond_algorithm)
    atoms = scene["atoms"]
    bond_lengths = [
        dist(
            atoms[bond["startAtomIndex"]]["position"],
            atoms[bond["endAtomIndex"]]["position"],
        )
        for bond in scene["bonds"]
    ]

    assert [[float(value) for value in site.frac_coords] for site in structure] == [
        [-0.1, 0.5, 0.5],
        [0.0, 0.5, 0.5],
    ]
    assert bond_lengths
    assert max(bond_lengths) == pytest.approx(1.0)
    assert all(length < 2.0 for length in bond_lengths)


def test_normalized_boundary_bonded_images_keep_independent_visibility_groups() -> None:
    structure = Structure(
        Lattice.cubic(10.0),
        ["C", "C"],
        [[-0.1, 0.5, 0.5], [0.0, 0.5, 0.5]],
        coords_are_cartesian=False,
        to_unit_cell=False,
    )

    scene = build_scene_response(structure, bond_algorithm="cut-off-dict")
    atoms = scene["atoms"]
    boundary_bonded_atom = next(
        atom for atom in atoms if atom["imageReasons"] == ["boundary", "bonded"]
    )
    boundary_bonded_bond = next(
        bond
        for bond in scene["bonds"]
        if bond["visibilityDependencyGroups"] == [["boundaryAtoms"], ["oneHopBondedAtoms"]]
    )

    assert boundary_bonded_atom["visibilityDependencyGroups"] == [
        ["boundaryAtoms"],
        ["oneHopBondedAtoms"],
    ]
    assert (
        "boundary" in atoms[boundary_bonded_bond["startAtomIndex"]]["imageReasons"]
        or "boundary" in atoms[boundary_bonded_bond["endAtomIndex"]]["imageReasons"]
    )


def test_scene_response_marks_one_hop_bonded_images_without_recursive_expansion() -> None:
    structure = read_structure(FIXTURE_DIR / "SrTiO3.cif")

    scene = build_scene_response(structure)
    bonded_image_atoms = [
        atom
        for atom in scene["atoms"]
        if atom["imageReasons"] == ["bonded"]
        and atom["visibilityDependencies"] == ["oneHopBondedAtoms"]
    ]
    boundary_source_bonds = [
        bond
        for bond in scene["bonds"]
        if bond["visibilityDependencies"] == ["boundaryAtoms", "oneHopBondedAtoms"]
    ]

    assert bonded_image_atoms
    assert boundary_source_bonds
    assert all(
        any(
            scene["atoms"][atom_index]["imageReasons"] != ["bonded"]
            for atom_index in (bond["startAtomIndex"], bond["endAtomIndex"])
        )
        for bond in boundary_source_bonds
    )


def test_scene_response_marks_boundary_bonds_independently_from_one_hop() -> None:
    structure = read_structure(FIXTURE_DIR / "SrTiO3.cif")

    scene = build_scene_response(structure)
    boundary_only_bonds = [
        bond for bond in scene["bonds"] if bond["visibilityDependencyGroups"] == [["boundaryAtoms"]]
    ]

    assert boundary_only_bonds
    assert all(
        (
            "boundary" in scene["atoms"][bond["startAtomIndex"]]["imageReasons"]
            or "boundary" in scene["atoms"][bond["endAtomIndex"]]["imageReasons"]
        )
        for bond in boundary_only_bonds
    )


def test_scene_response_returns_warning_when_bond_analysis_fails(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    structure = read_structure(FIXTURE_DIR / "SrTiO3.cif")

    def fail_bonds(**_kwargs: object) -> list[dict[str, object]]:
        raise RuntimeError("neighbor graph unavailable")

    monkeypatch.setattr(connectivity_module, "build_bonds", fail_bonds)

    scene = build_scene_response(structure)

    assert scene["bonds"] == []
    assert scene["warnings"] == [
        {
            "code": "bond-analysis-failed",
            "message": "Bond analysis with CrystalNN failed: neighbor graph unavailable",
        }
    ]


def test_scene_builder_does_not_swallow_internal_programming_errors(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    structure = read_structure(FIXTURE_DIR / "SrTiO3.cif")

    def internal_bug(**_kwargs: object) -> list[dict[str, object]]:
        raise KeyError("unexpected internal key error")

    monkeypatch.setattr(connectivity_module, "build_bonds", internal_bug)

    with pytest.raises(KeyError, match="unexpected internal key error"):
        build_scene_response(structure)


def test_explicit_connectivity_recalculation_fails_atomically_when_bond_build_fails(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    structure = read_structure(FIXTURE_DIR / "SrTiO3.cif")

    def fail_bonds(**_kwargs: object) -> list[dict[str, object]]:
        raise RuntimeError("bond serialization unavailable")

    monkeypatch.setattr(connectivity_module, "build_bonds", fail_bonds)

    with pytest.raises(CustomBondRecalculationError, match="bond serialization unavailable"):
        build_scene_response(structure, include_connectivity=True)


@pytest.mark.parametrize(
    ("module", "attribute", "failure"),
    [
        (connectivity_module, "build_connectivity", "neighbor graph unavailable"),
        (connectivity_module, "build_bonds", "bond serialization unavailable"),
    ],
)
def test_custom_recalculation_fails_atomically(
    monkeypatch: pytest.MonkeyPatch,
    module: object,
    attribute: str,
    failure: str,
) -> None:
    structure = read_structure(FIXTURE_DIR / "SrTiO3.cif")

    def fail_analysis(**_kwargs: object):
        raise RuntimeError(failure)

    monkeypatch.setattr(module, attribute, fail_analysis)

    with pytest.raises(CustomBondRecalculationError, match=failure):
        build_scene_response(
            structure,
            bond_algorithm="crystal-nn",
            bond_cutoff_overrides={"Sr|O": {"min": 0.0, "max": 2.0}},
        )


def test_empty_bond_result_is_not_a_warning(monkeypatch: pytest.MonkeyPatch) -> None:
    structure = read_structure(FIXTURE_DIR / "SrTiO3.cif")

    monkeypatch.setattr(connectivity_module, "build_bonds", lambda **_kwargs: [])

    scene = build_scene_response(structure)

    assert scene["bonds"] == []
    assert "warnings" not in scene


def test_custom_family_cutoff_max_boundary_includes_float_rounding_edge() -> None:
    # In an 8 Å cubic cell, 2.74 - 2.0 rounds to 0.7400000000000002, causing raw
    # get_neighbor_list(0.74) to drop the bond unless the query radius includes tolerance.
    structure = Structure(
        Lattice.cubic(8.0),
        ["H", "H"],
        [[2.0, 4.0, 4.0], [2.74, 4.0, 4.0]],
        coords_are_cartesian=True,
    )
    assert structure.get_distance(0, 1) > 0.74
    assert len(structure.get_neighbor_list(0.74)[0]) == 0

    scene = build_scene_response(
        structure,
        bond_algorithm="minimum-distance",
        bond_cutoff_overrides={"H|H": {"min": 0.0, "max": 0.74}},
    )

    assert len(scene["bonds"]) == 1
    assert scene["bonds"][0]["length"] == pytest.approx(0.74)


@pytest.mark.parametrize(
    "structure",
    [
        Structure(
            Lattice.cubic(5.6),
            [{"Na": 0.6, "K": 0.4}, "Cl"],
            [[0.0, 0.0, 0.0], [0.5, 0.5, 0.5]],
        ),
        Structure(
            Lattice.cubic(5.0),
            ["Og", "Og"],
            [[0.0, 0.0, 0.0], [0.5, 0.5, 0.5]],
        ),
    ],
    ids=["disordered-Na0.6K0.4Cl", "missing-radius-Og"],
)
def test_crystal_nn_incompatible_structures_degrade_by_default_and_fail_recalculation(
    structure: Structure,
) -> None:
    default_scene = build_scene_response(structure, bond_algorithm="crystal-nn")

    assert default_scene["atoms"]
    assert default_scene["bonds"] == []
    assert default_scene["warnings"][0]["code"] == "bond-analysis-failed"

    with pytest.raises(CustomBondRecalculationError, match="CrystalNN"):
        build_scene_response(
            structure,
            bond_algorithm="crystal-nn",
            include_connectivity=True,
        )


def test_crystal_nn_voronoi_expansion_on_vacuum_slab_trips_bond_search_limit() -> None:
    slab = Structure(
        Lattice.orthorhombic(4.0, 4.0, 32.0),
        ["Cu"],
        [[0.0, 0.0, 0.5]],
    )

    with pytest.raises(PreviewLimitExceeded, match="Periodic neighbor search") as exc_info:
        build_scene_spec(
            slab,
            options=SceneBuildOptions(
                bond_algorithm="crystal-nn",
                limits=PreviewLimits(max_bond_search_candidates=90),
            ),
        )

    assert exc_info.value.code == "bond-search-too-expensive"


def test_scene_build_options_supports_custom_and_disabled_limits() -> None:
    structure = read_structure(FIXTURE_DIR / "SrTiO3.cif")

    with pytest.raises(PreviewLimitExceeded) as exc_info:
        build_scene_spec(
            structure,
            options=SceneBuildOptions(limits=PreviewLimits(max_structure_atoms=4)),
        )
    assert exc_info.value.code == "structure-too-many-atoms"

    scene_no_poly = build_scene_spec(
        structure,
        options=SceneBuildOptions(
            bond_algorithm="cut-off-dict",
            connectivity="always",
            include_polyhedra=False,
            limits=None,
        ),
    )
    assert scene_no_poly["bonds"]
    assert scene_no_poly["polyhedra"] == []

    scene_never = build_scene_spec(
        structure,
        options=SceneBuildOptions(connectivity="never"),
    )
    assert scene_never["connectivity"] == "deferred"
    assert scene_never["bonds"] == []
