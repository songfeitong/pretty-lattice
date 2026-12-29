from __future__ import annotations

import json
import math
from pathlib import Path

import pytest
from pydantic import ValidationError

from pretty_lattice.figure_spec import (
    BOND_ALGORITHMS,
    COLOR_SCHEMES,
    MATERIAL_PRESETS,
    FigureSpec,
    FigureSpecPatch,
    FigureSpecValidationError,
    dump_figure_spec,
    figure_spec_json_schema,
    load_figure_spec,
    merge_cli_overrides_into_spec,
    needs_connectivity_for_spec,
    to_backend_bond_cutoffs,
    validate_figure_spec,
)
from pretty_lattice.structures.contract import BOND_ALGORITHM_LABELS

WEB_CATALOGS = Path(__file__).resolve().parents[1] / "web/src/data"
PY_DATA = Path(__file__).resolve().parents[1] / "src/pretty_lattice/data"
CUTOFF = {"minAngstrom": 0, "maxAngstrom": 2.3}


def test_schema_matches_catalogs_and_describes_strict_objects():
    schema = figure_spec_json_schema()
    assert schema["$schema"] == "https://json-schema.org/draft/2020-12/schema"
    assert schema["required"] == ["version"]
    assert schema["properties"]["version"]["const"] == 1
    assert set(schema["properties"]) == {
        "version",
        "source",
        "structure",
        "bonding",
        "camera",
        "atoms",
        "bonds",
        "polyhedra",
        "unitCell",
        "scene",
        "legend",
        "axes",
        "export",
    }
    assert '"null"' not in json.dumps(schema)
    definitions = schema["$defs"]
    for obj in [schema, *definitions.values()]:
        assert obj["additionalProperties"] is False
        for prop in obj["properties"].values():
            assert prop["description"]
            if "patternProperties" in prop:
                assert prop["additionalProperties"] is False
                assert all("$ref" in value for value in prop["patternProperties"].values())
    assert definitions["FigureBondingSpec"]["properties"]["cutoffs"]["maxProperties"] == 1024
    assert definitions["FigureCameraSpec"]["not"] == {"required": ["view", "plane"]}
    assert definitions["FigureCameraSpec"]["if"] == {"required": ["up"]}
    assert definitions["FigureExportSpec"]["then"]["properties"]["background"] == {
        "not": {"const": "transparent"}
    }
    materials = json.loads((WEB_CATALOGS / "material-presets/catalog.json").read_text())
    colors = json.loads((PY_DATA / "colormaps/catalog.json").read_text())
    assert (
        definitions["FigureSceneSpec"]["properties"]["material"]["enum"]
        == list(MATERIAL_PRESETS)
        == materials["presetOrder"]
    )
    assert (
        definitions["FigureAtomsSpec"]["properties"]["colorScheme"]["enum"]
        == list(COLOR_SCHEMES)
        == [entry["id"] for entry in colors["colormaps"]]
    )
    assert (
        definitions["FigureBondingSpec"]["properties"]["algorithm"]["enum"]
        == list(BOND_ALGORITHMS)
        == list(BOND_ALGORITHM_LABELS)
    )
    for example in schema["examples"]:
        assert dump_figure_spec(validate_figure_spec(example)) == example


def test_standalone_version_required_but_patch_omits_unset_fields(tmp_path):
    path = tmp_path / "spec.json"
    path.write_text("{}")
    with pytest.raises(FigureSpecValidationError, match="/version"):
        load_figure_spec(path)
    with pytest.raises(FigureSpecValidationError, match="/version"):
        validate_figure_spec({})
    with pytest.raises(ValidationError):
        FigureSpec()
    assert dump_figure_spec(FigureSpecPatch()) == {}
    assert dump_figure_spec(FigureSpecPatch(version=1)) == {"version": 1}
    assert dump_figure_spec(merge_cli_overrides_into_spec(None, {})) == {"version": 1}
    path.write_text('{"version":1}')
    assert dump_figure_spec(load_figure_spec(path)) == {"version": 1}
    path.write_text("{bad json")
    with pytest.raises(FigureSpecValidationError, match="Invalid JSON"):
        load_figure_spec(path)
    with pytest.raises(FigureSpecValidationError, match="Could not read"):
        load_figure_spec(tmp_path / "missing.json")


@pytest.mark.parametrize("version", [True, False, None, "1", 2, 1.0])
def test_versions_are_strict_in_both_models(version):
    for model in (FigureSpec, FigureSpecPatch):
        with pytest.raises(ValidationError):
            model.model_validate({"version": version})


def test_sparse_round_trip_preserves_false_and_zero_and_canonicalizes():
    raw = {
        "version": 1,
        "source": {"sha256": "AB" * 32},
        "structure": {"periodicImages": {"boundary": False, "bondedNeighbors": True}},
        "bonding": {"algorithm": "crystal-nn", "cutoffs": {"Ti|O": CUTOFF}},
        "camera": {"view": [1, 0, 1], "up": [0, 1, 0], "rollDegrees": 540},
        "atoms": {
            "visible": True,
            "opacity": 0,
            "colorScheme": "jmol",
            "autoDistinguishColors": False,
            "radiusModel": "vdw",
            "radiusScale": 0,
            "elements": {"Ti": {"color": "#ab01CD", "visible": False, "opacity": 1}},
            "sites": {"a/1": {"radiusAngstrom": 120, "color": "#0099ee"}},
        },
        "bonds": {
            "visible": False,
            "opacity": 0.5,
            "radiusAngstrom": 0,
            "color": "#0099ee",
            "families": {"Ti|O": {"radiusAngstrom": 1}},
            "relations": {"id": {}, "id-2": {"visible": False}},
        },
        "polyhedra": {"visible": True, "opacity": 1, "edgeWidthScale": 0.5},
        "unitCell": {"visible": False, "opacity": 0, "lineStyle": "dashed", "lineWidthScale": 5},
        "scene": {
            "material": "metallic",
            "lighting": {"intensityScale": 2},
            "fog": {"enabled": False, "affectUnitCell": True, "start": 0, "amount": 1},
        },
        "legend": {"visible": True, "layout": "vertical"},
        "axes": {"visible": True, "labels": False},
        "export": {
            "widthPx": 64,
            "heightPx": 6000,
            "sizing": "fit",
            "format": "jpg",
            "background": "white",
            "supersampling": 1,
            "meshQuality": "xhigh",
            "composition": "separate",
        },
    }
    dumped = dump_figure_spec(validate_figure_spec(raw))
    assert dumped == {
        **raw,
        "source": {"sha256": "ab" * 32},
        "camera": {**raw["camera"], "rollDegrees": -180},
        "bonding": {**raw["bonding"], "cutoffs": {"O|Ti": CUTOFF}},
        "bonds": {**raw["bonds"], "families": {"O|Ti": {"radiusAngstrom": 1}}},
    }
    assert dump_figure_spec(validate_figure_spec(dumped)) == dumped
    assert to_backend_bond_cutoffs(dumped) == {"O|Ti": {"min": 0, "max": 2.3}}


@pytest.mark.parametrize(
    "patch,pointer",
    [
        ({"style": {}}, "/style"),
        ({"display": {}}, "/display"),
        ({"lighting": {}}, "/lighting"),
        ({"source": {}}, "/source/sha256"),
        ({"source": {"sha256": "x" * 64}}, "/source/sha256"),
        ({"structure": {"visible": 1}}, "/structure/visible"),
        ({"camera": {"standard": True}}, "/camera/standard"),
        ({"camera": {"state": {}}}, "/camera/state"),
        ({"camera": {"roll": 1}}, "/camera/roll"),
        ({"camera": {"up": [1, 0, 0]}}, "/camera/up"),
        ({"camera": {"view": [0, 0, 0]}}, "/camera/view"),
        ({"camera": {"plane": [-1e-11, 0, 0]}}, "/camera/plane"),
        ({"camera": {"view": [1, 2, 3], "up": [0, 0, 0]}}, "/camera/up"),
        ({"camera": {"view": [1, 0, 0], "plane": [0, 1, 0]}}, "/camera"),
        ({"camera": {"view": [1, 0]}}, "/camera/view"),
        ({"camera": {"view": [True, 0, 0]}}, "/camera/view/0"),
        ({"camera": {"view": [1, math.inf, 0]}}, "/camera/view/1"),
        ({"camera": {"rollDegrees": -math.inf}}, "/camera/rollDegrees"),
        ({"camera": {"rollDegrees": "10"}}, "/camera/rollDegrees"),
        ({"atoms": None}, "/atoms"),
        ({"atoms": {"elements": {"Ti": {"opacity": 50}}}}, "/atoms/elements/Ti/opacity"),
        ({"atoms": {"sites": {"a~/b": {"color": "#12345678"}}}}, "/atoms/sites/a~0~1b/color"),
        ({"atoms": {"elements": {"": {}}}}, "/atoms/elements/"),
        ({"atoms": {"sites": {" ": {}}}}, "/atoms/sites/ "),
        ({"atoms": {"sites": {"a": None}}}, "/atoms/sites/a"),
        ({"atoms": {"radiusScale": -0.1}}, "/atoms/radiusScale"),
        ({"bonds": {"color": "#12345678"}}, "/bonds/color"),
        ({"bonds": {"color": "byatom"}}, "/bonds/color"),
        ({"bonds": {"relations": {" ": {}}}}, "/bonds/relations/ "),
        ({"bonds": {"relations": {"r": {"color": "#FF0000"}}}}, "/bonds/relations/r/color"),
        (
            {"bonds": {"families": {"O|O": {"radiusAngstrom": 0}}}},
            "/bonds/families/O|O/radiusAngstrom",
        ),
        ({"polyhedra": {"opacity": True}}, "/polyhedra/opacity"),
        ({"polyhedra": {"edgeWidthScale": 5.1}}, "/polyhedra/edgeWidthScale"),
        ({"unitCell": {"lineWidthScale": 0.49}}, "/unitCell/lineWidthScale"),
        ({"scene": {"material": "ceramic"}}, "/scene/material"),
        ({"scene": {"lighting": {"intensityScale": math.nan}}}, "/scene/lighting/intensityScale"),
        ({"scene": {"fog": {"start": None}}}, "/scene/fog/start"),
        ({"scene": {"fog": {"amount": 1.01}}}, "/scene/fog/amount"),
        ({"axes": {"visible": "true"}}, "/axes/visible"),
        ({"legend": {"layout": True}}, "/legend/layout"),
        ({"export": {"width": 500}}, "/export/width"),
        ({"export": {"format": "jpeg"}}, "/export/format"),
        ({"export": {"widthPx": 64.0}}, "/export/widthPx"),
        ({"export": {"heightPx": True}}, "/export/heightPx"),
        ({"export": {"widthPx": 63}}, "/export/widthPx"),
        ({"export": {"heightPx": 6001}}, "/export/heightPx"),
        ({"export": {"supersampling": True}}, "/export/supersampling"),
        ({"export": {"supersampling": 2.0}}, "/export/supersampling"),
        ({"export": {"supersampling": 3}}, "/export/supersampling"),
        ({"export": {"format": "jpg", "background": "transparent"}}, "/export/background"),
    ],
)
def test_strict_values_and_json_pointers(patch, pointer):
    with pytest.raises(FigureSpecValidationError) as exc:
        validate_figure_spec({"version": 1, **patch})
    assert [error["pointer"] for error in exc.value.errors] == [pointer]
    with pytest.raises(ValidationError):
        FigureSpecPatch.model_validate(patch)


@pytest.mark.parametrize("radius", [-1, 0.001, 0.009999, 0.201, True, math.inf])
def test_reject_invalid_bond_radius(radius):
    with pytest.raises(FigureSpecValidationError, match="/bonds/radiusAngstrom"):
        validate_figure_spec({"version": 1, "bonds": {"radiusAngstrom": radius}})


@pytest.mark.parametrize("radius", [0, 0.01, 0.2])
def test_valid_bond_radius(radius):
    validate_figure_spec({"version": 1, "bonds": {"radiusAngstrom": radius, "color": "byAtom"}})


@pytest.mark.parametrize("key", ["Ti", "Ti|", "|O", "A|B|C", " Ti|O", "Ti |O", "Ti| O", "Ti|O "])
@pytest.mark.parametrize(
    "domain,field,value", [("bonding", "cutoffs", CUTOFF), ("bonds", "families", {})]
)
def test_invalid_pair_symbols(key, domain, field, value):
    with pytest.raises(FigureSpecValidationError, match=f"/{domain}/{field}"):
        validate_figure_spec({"version": 1, domain: {field: {key: value}}})


@pytest.mark.parametrize(
    "domain,field,value", [("bonding", "cutoffs", CUTOFF), ("bonds", "families", {})]
)
def test_reversed_duplicates_rejected_before_merge(domain, field, value):
    patch = {domain: {field: {"Ti|O": value, "O|Ti": value}}}
    with pytest.raises(FigureSpecValidationError, match="Duplicate unordered"):
        merge_cli_overrides_into_spec(None, patch)


@pytest.mark.parametrize("minimum,maximum", [(2, 2), (2.1, 2), (-1, 1), (False, 1), (0, math.inf)])
def test_invalid_cutoffs(minimum, maximum):
    bounds = {"minAngstrom": minimum, "maxAngstrom": maximum}
    with pytest.raises(FigureSpecValidationError, match="/bonding/cutoffs/Ti"):
        validate_figure_spec({"version": 1, "bonding": {"cutoffs": {"Ti|O": bounds}}})


def test_cutoff_count_limit():
    ranges = {f"A|B{i}": CUTOFF for i in range(1024)}
    data = {"version": 1, "bonding": {"cutoffs": ranges}}
    validate_figure_spec(data)
    ranges["Ti|O"] = CUTOFF
    with pytest.raises(FigureSpecValidationError, match="/bonding/cutoffs"):
        validate_figure_spec(data)


def test_deep_merge_canonicalizes_both_sides_without_mutating_base():
    base = validate_figure_spec(
        {
            "version": 1,
            "bonding": {"cutoffs": {"Ti|O": CUTOFF}},
            "bonds": {"families": {"O|Ti": {"visible": False}}},
            "scene": {"fog": {"start": 0.1, "amount": 0}},
        }
    )
    patch = FigureSpecPatch.model_validate(
        {
            "bonding": {"cutoffs": {"O|Ti": {"minAngstrom": 1, "maxAngstrom": 3}}},
            "bonds": {"families": {"Ti|O": {"opacity": 0.3}}},
            "scene": {"fog": {"enabled": False}},
        }
    )
    spec = dump_figure_spec(merge_cli_overrides_into_spec(base, patch))
    assert spec["bonding"]["cutoffs"] == {"O|Ti": {"minAngstrom": 1, "maxAngstrom": 3}}
    assert spec["bonds"]["families"] == {"O|Ti": {"opacity": 0.3, "visible": False}}
    assert spec["scene"]["fog"] == {"enabled": False, "start": 0.1, "amount": 0}
    assert dump_figure_spec(base)["bonds"]["families"] == {"O|Ti": {"visible": False}}


@pytest.mark.parametrize(
    "override,expected",
    [
        ({"standard": True}, {}),
        ({"standard": True, "rollDegrees": 22}, {"rollDegrees": 22}),
        ({"plane": [0, 0, 1]}, {"plane": [0, 0, 1], "rollDegrees": 15}),
        ({"view": [0, 0, 1]}, {"view": [0, 0, 1], "rollDegrees": 15}),
        (
            {"plane": [0, 0, 1], "up": [1, 0, 0]},
            {"plane": [0, 0, 1], "up": [1, 0, 0], "rollDegrees": 15},
        ),
        ({"rollDegrees": -370}, {"view": [1, 0, 0], "up": [0, 1, 0], "rollDegrees": -10}),
    ],
)
def test_merge_camera(override, expected):
    base = validate_figure_spec(
        {"version": 1, "camera": {"view": [1, 0, 0], "up": [0, 1, 0], "rollDegrees": 15}}
    )
    assert (
        dump_figure_spec(merge_cli_overrides_into_spec(base, {"camera": override}))["camera"]
        == expected
    )


def test_render_defaults_and_cross_field_checks_apply_after_inheritance():
    validate_figure_spec({"version": 1, "camera": {"view": [-1e-10, 0, 0]}})
    validate_figure_spec({"version": 1, "export": {"format": "jpg", "supersampling": 4}})
    validate_figure_spec({"version": 1, "export": {"widthPx": 4096, "heightPx": 4096}})
    for dimensions in [{"widthPx": 4097}, {"heightPx": 2049, "supersampling": 4}]:
        with pytest.raises(FigureSpecValidationError, match="8192"):
            validate_figure_spec({"version": 1, "export": dimensions})
    base = validate_figure_spec(
        {
            "version": 1,
            "legend": {"visible": True},
            "export": {"supersampling": 1, "background": "transparent"},
        }
    )
    merged = merge_cli_overrides_into_spec(
        base, {"structure": {"visible": False}, "export": {"widthPx": 6000}}
    )
    with pytest.raises(FigureSpecValidationError, match="8192"):
        merge_cli_overrides_into_spec(merged, {"export": {"supersampling": 2}})
    with pytest.raises(FigureSpecValidationError, match="/export/background"):
        merge_cli_overrides_into_spec(base, {"export": {"format": "jpg"}})
    with pytest.raises(FigureSpecValidationError) as exc:
        merge_cli_overrides_into_spec(merged, {"legend": {"visible": False}})
    assert exc.value.errors[0]["pointer"] == ""
    with pytest.raises(FigureSpecValidationError):
        validate_figure_spec({"version": 1, "structure": {"visible": False}})


def test_sparse_defaults_do_not_force_connectivity():
    spec = dump_figure_spec(
        validate_figure_spec(
            {
                "version": 1,
                "bonds": {"opacity": 0.5},
                "structure": {"periodicImages": {}},
                "bonding": {"cutoffs": {}},
                "polyhedra": {"opacity": 0.4},
            }
        )
    )
    assert needs_connectivity_for_spec(spec) is False
    assert needs_connectivity_for_spec({"bonds": {"visible": True}}) is True
    assert to_backend_bond_cutoffs(spec) == {}


@pytest.mark.parametrize(
    "fmt,background", [("jpg", "white"), ("png", "transparent"), ("pdf", "transparent")]
)
def test_effective_background_does_not_become_an_explicit_override(fmt, background):
    original = {"version": 1, "export": {"format": fmt}}
    spec = validate_figure_spec(original)
    assert spec.export.background == background
    assert dump_figure_spec(spec) == original


def test_cross_language_conformance_fixtures():
    fixture_path = Path(__file__).parent / "fixtures" / "figure_spec_v1_conformance.json"
    fixtures = json.loads(fixture_path.read_text(encoding="utf-8"))

    for case in fixtures["valid"]:
        spec = validate_figure_spec(case["spec"])
        assert dump_figure_spec(spec)["version"] == 1, case["name"]

    for case in fixtures["invalid"]:
        with pytest.raises(FigureSpecValidationError) as exc_info:
            validate_figure_spec(case["spec"])
        pointers = [err["pointer"] for err in exc_info.value.errors]
        assert case["expectedPath"] in pointers, (
            f"{case['name']}: expected pointer {case['expectedPath']!r}, got {pointers!r}"
        )
