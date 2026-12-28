from __future__ import annotations

import json
import math
from pathlib import Path

import pytest

from pretty_lattice.figure_spec import (
    ATOM_RADIUS_MODELS,
    BOND_ALGORITHMS,
    BOND_COLOR_MODES,
    COLOR_SCHEMES,
    EXPORT_BACKGROUNDS,
    EXPORT_FORMATS,
    EXPORT_SUPERSAMPLING_VALUES,
    MATERIAL_PRESETS,
    MESH_QUALITIES,
    UNIT_CELL_LINE_STYLES,
    FigureSpec,
    FigureSpecValidationError,
    dump_figure_spec,
    figure_spec_json_schema,
    load_figure_spec,
    merge_cli_overrides_into_spec,
    parse_figure_spec,
)
from pretty_lattice.structures.contract import BOND_ALGORITHM_LABELS

PROJECT_ROOT = Path(__file__).resolve().parents[1]
MATERIAL_CATALOG_PATH = PROJECT_ROOT / "web" / "src" / "data" / "material-presets" / "catalog.json"
COLORMAP_CATALOG_PATH = PROJECT_ROOT / "web" / "src" / "data" / "colormaps" / "catalog.json"


def test_python_catalogs_stay_synced_with_frontend_json() -> None:
    material_catalog = json.loads(MATERIAL_CATALOG_PATH.read_text(encoding="utf-8"))
    colormap_catalog = json.loads(COLORMAP_CATALOG_PATH.read_text(encoding="utf-8"))

    assert list(MATERIAL_PRESETS) == material_catalog["presetOrder"]
    assert list(COLOR_SCHEMES) == [entry["id"] for entry in colormap_catalog["colormaps"]]
    assert list(BOND_ALGORITHMS) == list(BOND_ALGORITHM_LABELS.keys())
    assert list(EXPORT_BACKGROUNDS) == ["white", "black", "transparent"]
    assert list(EXPORT_FORMATS) == ["png", "jpg", "pdf"]
    assert list(EXPORT_SUPERSAMPLING_VALUES) == [1, 2, 4]
    assert list(MESH_QUALITIES) == ["low", "medium", "high", "xhigh"]
    assert list(ATOM_RADIUS_MODELS) == ["uniform", "atomic", "vdw", "ionic"]
    assert list(BOND_COLOR_MODES) == ["bicolor", "unicolor"]
    assert list(UNIT_CELL_LINE_STYLES) == ["solid", "dashed"]


def test_parse_and_dump_sparse_spec_preserves_false_and_zero() -> None:
    raw = {
        "version": 1,
        "source": {"sha256": "a" * 64},
        "bonding": {
            "algorithm": "crystal-nn",
            "cutoffs": {"Ti|O": {"min": 0, "max": 2.3}},
        },
        "camera": {"view": [1, 1, 0], "roll": 0},
        "display": {
            "visibility": {
                "atoms": True,
                "bonds": False,
                "polyhedra": False,
                "unitCell": True,
                "boundaryAtoms": False,
                "oneHopBondedAtoms": False,
            },
            "opacity": {"atoms": 100, "unitCell": 0, "bonds": 50, "polyhedra": 75},
            "showCrystalAxisLabels": False,
            "unitCellLineStyle": "dashed",
            "structureLineWidth": {"unitCell": 0.5, "polyhedra": 5.0},
        },
        "style": {
            "materialPreset": "modern-matte",
            "colorScheme": "vesta-soft",
            "distinctSimilarColors": False,
            "elementColors": {"Ti": "#3b82f6"},
            "atomRadiusModel": "vdw",
            "atomRadius": 0,
            "bondThickness": 200,
            "bondColorMode": "unicolor",
            "bondUniformColor": "#d2d2d2",
            "fogEnabled": False,
            "fogAffectsUnitCell": False,
            "fogStart": 0,
            "fogAmount": 100,
            "elements": {"O": {"visible": False, "opacity": 0, "radius": 0.5}},
            "atoms": {"Ti-1": {"visible": True, "opacity": 80, "radius": 0.7, "color": "#ff0000"}},
            "bondFamilies": {"Ti|O": {"visible": False, "opacity": 0, "radius": 0.12}},
            "bonds": {"bond-relation:Ti-1--O-2@0,0,0": {"visible": False}},
        },
        "lighting": {"strength": 1.25},
        "export": {
            "width": 1600,
            "height": 1200,
            "aspectRatioLocked": False,
            "format": "png",
            "background": "transparent",
            "supersampling": 2,
            "meshQuality": "xhigh",
            "combineComponents": False,
            "components": {"structure": True, "legend": False, "crystalAxes": False},
        },
    }

    spec = parse_figure_spec(raw)
    assert isinstance(spec, FigureSpec)
    dumped = dump_figure_spec(spec)

    assert dumped["display"]["visibility"]["bonds"] is False
    assert dumped["display"]["opacity"]["unitCell"] == 0.0
    assert dumped["style"]["fogEnabled"] is False
    assert dumped["style"]["fogStart"] == 0.0
    assert dumped["style"]["atomRadius"] == 0.0
    assert dumped["camera"] == {"view": [1.0, 1.0, 0.0], "roll": 0.0}
    assert dumped["export"]["aspectRatioLocked"] is False
    assert dumped["export"]["components"]["legend"] is False

    # Re-parsing dumped JSON preserves semantics losslessly.
    assert dump_figure_spec(parse_figure_spec(dumped)) == dumped


def test_sparse_partial_spec_omits_unset_fields() -> None:
    spec = parse_figure_spec({"style": {"fogEnabled": False, "fogStart": 0}})
    assert dump_figure_spec(spec) == {"style": {"fogEnabled": False, "fogStart": 0.0}}


def test_camera_forms_and_mutual_exclusivity() -> None:
    assert dump_figure_spec(parse_figure_spec({"camera": {"standard": True}})) == {
        "camera": {"standard": True}
    }
    assert dump_figure_spec(parse_figure_spec({"camera": {"roll": 22.5}})) == {
        "camera": {"roll": 22.5}
    }
    assert dump_figure_spec(parse_figure_spec({"camera": {"plane": [0, 0, 1], "roll": 10}})) == {
        "camera": {"plane": [0.0, 0.0, 1.0], "roll": 10.0}
    }
    exact_state = {
        "camera": {
            "state": {
                "direct": [0, 0, 1],
                "reciprocal": [0, 1, 0],
                "primary": "outward",
                "secondary": "upward",
                "primaryBasis": "direct",
                "rollDegrees": 15,
            }
        }
    }
    parsed_state = dump_figure_spec(parse_figure_spec(exact_state))
    assert parsed_state["camera"]["state"]["rollDegrees"] == 15.0

    for invalid_camera in [
        {"standard": True, "view": [1, 0, 0]},
        {"view": [1, 0, 0], "plane": [0, 0, 1]},
        {"standard": True, "plane": [0, 0, 1]},
        {"state": exact_state["camera"]["state"], "roll": 5},
        {"state": exact_state["camera"]["state"], "standard": True},
        {"state": exact_state["camera"]["state"], "view": [1, 0, 0]},
        {"state": exact_state["camera"]["state"], "plane": [0, 0, 1]},
    ]:
        with pytest.raises(FigureSpecValidationError) as exc_info:
            parse_figure_spec({"camera": invalid_camera})
        assert "/camera" in str(exc_info.value)


def test_camera_rejects_zero_vectors_and_duplicate_screen_directions() -> None:
    with pytest.raises(FigureSpecValidationError) as exc_info:
        parse_figure_spec({"camera": {"view": [0, 0, 0]}})
    assert "/camera/view" in str(exc_info.value)

    with pytest.raises(FigureSpecValidationError) as exc_info:
        parse_figure_spec({"camera": {"plane": [0.0, 0.0, 0.0]}})
    assert "/camera/plane" in str(exc_info.value)

    with pytest.raises(FigureSpecValidationError) as exc_info:
        parse_figure_spec(
            {
                "camera": {
                    "state": {
                        "direct": [1, 0, 0],
                        "reciprocal": [0, 1, 0],
                        "primary": "outward",
                        "secondary": "outward",
                        "rollDegrees": 0,
                    }
                }
            }
        )
    assert "/camera/state" in str(exc_info.value)


def test_json_pointer_errors_for_unknown_enums_and_extra_fields() -> None:
    with pytest.raises(FigureSpecValidationError) as exc_info:
        parse_figure_spec({"style": {"materialPreset": "ceramic"}})
    message = str(exc_info.value)
    assert "Invalid FigureSpec at /style/materialPreset:" in message
    assert "ceramic" in message
    assert "modern-matte" in message

    with pytest.raises(FigureSpecValidationError) as exc_info:
        parse_figure_spec({"style": {"unknownSetting": 123}})
    assert "Invalid FigureSpec at /style/unknownSetting:" in str(exc_info.value)

    with pytest.raises(FigureSpecValidationError) as exc_info:
        parse_figure_spec(["not", "an", "object"])
    assert "Invalid FigureSpec at /:" in str(exc_info.value)


def test_rejects_booleans_as_numbers_non_finite_and_unexpected_nulls() -> None:
    cases = [
        ({"version": True}, "/version"),
        ({"export": {"width": True}}, "/export/width"),
        ({"export": {"supersampling": True}}, "/export/supersampling"),
        ({"camera": {"standard": 1}}, "/camera/standard"),
        ({"camera": {"view": [True, 0, 0]}}, "/camera/view/0"),
        ({"lighting": {"strength": True}}, "/lighting/strength"),
        ({"lighting": {"strength": math.nan}}, "/lighting/strength"),
        ({"lighting": {"strength": math.inf}}, "/lighting/strength"),
        ({"camera": {"roll": -math.inf}}, "/camera/roll"),
        ({"style": None}, "/style"),
        ({"export": {"width": None}}, "/export/width"),
        ({"display": {"visibility": {"atoms": None}}}, "/display/visibility/atoms"),
    ]
    for payload, expected_pointer in cases:
        with pytest.raises(FigureSpecValidationError) as exc_info:
            parse_figure_spec(payload)
        assert expected_pointer in str(exc_info.value), (payload, str(exc_info.value))


def test_rejects_reversed_bond_family_duplicates_and_invalid_cutoffs() -> None:
    with pytest.raises(FigureSpecValidationError) as exc_info:
        parse_figure_spec(
            {
                "bonding": {
                    "cutoffs": {
                        "Ti|O": {"min": 1.0, "max": 2.3},
                        "O|Ti": {"min": 1.1, "max": 2.4},
                    }
                }
            }
        )
    assert "/bonding/cutoffs" in str(exc_info.value)
    assert "O|Ti" in str(exc_info.value)

    with pytest.raises(FigureSpecValidationError) as exc_info:
        parse_figure_spec(
            {
                "style": {
                    "bondFamilies": {
                        "Ti|O": {"visible": False},
                        "O|Ti": {"opacity": 50},
                    }
                }
            }
        )
    assert "/style/bondFamilies" in str(exc_info.value)

    invalid_cutoffs = [
        {"min": 2.0, "max": 2.0},
        {"min": 2.5, "max": 2.0},
        {"min": -0.5, "max": 2.0},
    ]
    for bad_cutoff in invalid_cutoffs:
        with pytest.raises(FigureSpecValidationError) as exc_info:
            parse_figure_spec({"bonding": {"cutoffs": {"Ti|O": bad_cutoff}}})
        assert "/bonding/cutoffs/Ti|O" in str(exc_info.value)


def test_export_cross_field_validation() -> None:
    with pytest.raises(FigureSpecValidationError) as exc_info:
        parse_figure_spec({"export": {"format": "jpg", "background": "transparent"}})
    assert "/export" in str(exc_info.value)

    with pytest.raises(FigureSpecValidationError) as exc_info:
        parse_figure_spec(
            {
                "export": {
                    "components": {
                        "structure": False,
                        "legend": False,
                        "crystalAxes": False,
                    }
                }
            }
        )
    assert "/export/components" in str(exc_info.value)

    # Partial override toggling only legend=True is valid.
    spec = parse_figure_spec({"export": {"components": {"legend": True}}})
    assert dump_figure_spec(spec) == {"export": {"components": {"legend": True}}}


def test_load_figure_spec_from_disk(tmp_path: Path) -> None:
    valid_path = tmp_path / "figure.json"
    valid_path.write_text(
        json.dumps({"version": 1, "style": {"materialPreset": "glossy"}}),
        encoding="utf-8",
    )
    loaded = load_figure_spec(valid_path)
    assert dump_figure_spec(loaded) == {"version": 1, "style": {"materialPreset": "glossy"}}

    bad_json = tmp_path / "broken.json"
    bad_json.write_text("{not valid json", encoding="utf-8")
    with pytest.raises(FigureSpecValidationError, match="Invalid JSON"):
        load_figure_spec(bad_json)

    with pytest.raises(FigureSpecValidationError, match="Could not read FigureSpec"):
        load_figure_spec(tmp_path / "missing.json")


def test_figure_spec_json_schema_is_rich_and_non_nullable() -> None:
    schema = figure_spec_json_schema()
    assert schema["$schema"] == "https://json-schema.org/draft/2020-12/schema"
    assert schema["title"] == "Pretty Lattice FigureSpec v1"
    assert schema["additionalProperties"] is False
    assert len(schema["examples"]) >= 2

    style_schema = schema["$defs"]["FigureStyleSpec"]
    assert style_schema["properties"]["materialPreset"]["enum"] == list(MATERIAL_PRESETS)
    assert style_schema["properties"]["colorScheme"]["enum"] == list(COLOR_SCHEMES)
    # Optional fields must not advertise null as valid.
    assert "anyOf" not in style_schema["properties"]["materialPreset"]
    assert "default" not in style_schema["properties"]["materialPreset"]


def test_merge_cli_overrides_precedence_and_camera_replacement() -> None:
    base = parse_figure_spec(
        {
            "version": 1,
            "camera": {"view": [1, 0, 0], "roll": 15},
            "bonding": {"cutoffs": {"Ti|O": {"min": 1.0, "max": 2.3}}},
            "style": {"materialPreset": "modern-matte", "fogEnabled": True},
            "export": {"width": 1000, "height": 1000, "format": "png", "background": "transparent"},
        }
    )

    merged = merge_cli_overrides_into_spec(
        base,
        {
            "camera": {"plane": [0, 0, 1]},
            "bonding": {"cutoffs": {"O|Ti": {"min": 1.2, "max": 2.4}}},
            "style": {"fogEnabled": False},
            "export": {"format": "jpg", "background": "white"},
        },
    )
    dumped = dump_figure_spec(merged)
    assert dumped["camera"] == {"plane": [0.0, 0.0, 1.0], "roll": 15.0}
    assert dumped["bonding"]["cutoffs"] == {"O|Ti": {"min": 1.2, "max": 2.4}}
    assert dumped["style"] == {"materialPreset": "modern-matte", "fogEnabled": False}
    assert dumped["export"] == {
        "width": 1000,
        "height": 1000,
        "format": "jpg",
        "background": "white",
    }

    # Overriding camera.view onto camera.state drops state cleanly.
    with_state = parse_figure_spec(
        {
            "camera": {
                "state": {
                    "direct": [0, 0, 1],
                    "reciprocal": [0, 1, 0],
                    "primary": "outward",
                    "secondary": "upward",
                    "rollDegrees": 0,
                }
            }
        }
    )
    replaced = merge_cli_overrides_into_spec(with_state, {"camera": {"standard": True}})
    assert dump_figure_spec(replaced) == {"camera": {"standard": True}}

    # Final validation still catches cross-field conflicts after merge.
    with pytest.raises(FigureSpecValidationError) as exc_info:
        merge_cli_overrides_into_spec(base, {"export": {"format": "jpg"}})
    assert "/export" in str(exc_info.value)
