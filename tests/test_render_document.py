import json
from pathlib import Path

import pytest
from pydantic import ValidationError

from pretty_lattice.render_document import ProjectionMetadata, RenderDocument


def test_wire_round_trip(document):
    doc = RenderDocument.model_validate_json(json.dumps(document))
    assert doc.spheres[0].color == "#abcdef"
    assert doc.background == "#ffffff"
    assert RenderDocument.model_validate_json(doc.model_dump_json()) == doc
    document.update(
        frame=dict(mode="fixed", widthPx=4096, heightPx=64, pixelsPerAngstrom=0.1),
        fog=dict(start=0, amount=1),
        background="transparent",
    )
    document["meshes"][0]["edges"] = dict(widthPx=1, color="#000000", opacity=0.3)
    document["lines"][0]["dash"] = dict(length=1, gap=2)
    RenderDocument.model_validate(document)


def test_optional_shading_and_vertical_alignment_serialize_defaults(document):
    defaults = RenderDocument.model_validate(document).model_dump(mode="json")
    for kind in ("spheres", "cylinders", "arrows", "meshes"):
        assert defaults[kind][0]["shading"] == "lit"
        document[kind][0]["shading"] = "unlit"
    assert defaults["labels"][0]["valign"] == "baseline"
    document["labels"][0]["valign"] = "middle"
    doc = RenderDocument.model_validate(document)
    wire = json.loads(doc.model_dump_json())
    for kind in ("spheres", "cylinders", "arrows", "meshes"):
        assert wire[kind][0]["shading"] == "unlit"
    assert wire["labels"][0]["valign"] == "middle"


def test_nullable_fields_are_required_and_exclusive(document):
    def check(node):
        if isinstance(node, list):
            for item in node:
                check(item)
        if isinstance(node, dict):
            for key, value in list(node.items()):
                del node[key]
                with pytest.raises(ValidationError):
                    RenderDocument.model_validate(document)
                if value is not None:
                    node[key] = None
                    with pytest.raises(ValidationError):
                        RenderDocument.model_validate(document)
                node[key] = value
                check(value)

    check(document)


@pytest.mark.parametrize(
    ("path", "value"),
    [
        ("version", True),
        ("version", 1.0),
        ("version", 2),
        ("other", 1),
        ("camera.outward", [0] * 3),
        ("camera.up", [0, 0, -1]),
        ("camera.target", [0, 0]),
        ("camera.target", [0, 0, float("inf")]),
        ("frame.widthPx", 63),
        ("frame.heightPx", 6001),
        ("frame.heightPx", 200.0),
        ("frame.paddingPx", 100),
        ("frame.paddingPx", -1),
        ("frame.mode", "fixed"),
        ("frame.widthPx", 4097),
        ("frame.pixelsPerAngstrom", 2),
        ("lighting.intensityScale", False),
        ("lighting.intensityScale", -1),
        ("export.supersampling", True),
        ("export.supersampling", 2.0),
        ("export.supersampling", 3),
        ("export.format", "jpg"),
        ("export.meshQuality", "ultra"),
        ("spheres.0.opacity", 1.1),
        ("spheres.0.opacity", float("nan")),
        ("spheres.0.radius", "1"),
        ("spheres.0.radius", 0),
        ("spheres.0.color", "#ffffff00"),
        ("background", "#aaa"),
        ("background", "white"),
        ("background", "black"),
        ("lines.0.shading", "unlit"),
        ("spheres.0.shading", None),
        ("cylinders.0.shading", None),
        ("arrows.0.shading", None),
        ("meshes.0.shading", None),
        ("labels.0.valign", None),
        ("cylinders.0.end", [1e-11, 0, 0]),
        ("arrows.0.end", [0, 0, 0]),
        ("arrows.0.headLength", 1),
        ("lines.0.end", [0, 0, 0]),
        ("lines.0.dash", dict(length=0, gap=1)),
        ("meshes.0.triangles", [[0, 1, 1]]),
        ("meshes.0.triangles", [[0, -1, 1]]),
        ("meshes.0.triangles", [[0, 1, 3]]),
        ("meshes.0.triangles", [[0, 1, True]]),
        ("meshes.0.vertices.2", [2, 0, 0]),
        ("meshes.0.depthMode", "solid"),
        ("labels.0.text", ""),
        ("labels.0.offsetPx", [1]),
        ("labels.0.align", "top"),
    ],
)
def test_invalid(document, path, value):
    node = document
    *keys, last = path.split(".")
    for key in keys:
        node = node[int(key) if key.isdigit() else key]
    node[int(last) if last.isdigit() else last] = value
    with pytest.raises(ValidationError):
        RenderDocument.model_validate(document)


@pytest.mark.parametrize(
    ("name", "limit"),
    [
        ("spheres", 100_000),
        ("arrows", 100_000),
        ("lines", 250_000),
        ("cylinders", 250_000),
        ("labels", 10_000),
    ],
)
def test_instance_limits(document, name, limit):
    doc = RenderDocument.model_validate(document)
    document[name] = getattr(doc, name) * (limit + 1)
    with pytest.raises(ValidationError):
        RenderDocument.model_validate(document)


def test_cumulative_triangle_limit(document):
    document["meshes"][0]["triangles"] *= 1000
    mesh = RenderDocument.model_validate(document).meshes[0]
    document["meshes"] = [mesh] * 501
    with pytest.raises(ValidationError, match="Total triangle"):
        RenderDocument.model_validate(document)


@pytest.mark.parametrize(
    ("name", "bad"),
    [
        ("right", [-1, 0, 0]),
        ("up", [1, 1, 0]),
        ("outward", [0, 0, 2]),
        ("up", [1, 0, 0]),
        ("target", [0, 0, float("nan")]),
        ("pixelsPerAngstrom", 0),
        ("pixelConvention", "center"),
    ],
)
def test_projection(projection, name, bad):
    ProjectionMetadata.model_validate(projection)
    with pytest.raises(ValidationError):
        ProjectionMetadata.model_validate({**projection, name: bad})


def test_cross_language_render_document_conformance():
    fixture_path = Path(__file__).parent / "fixtures" / "render_document_v1_conformance.json"
    fixtures = json.loads(fixture_path.read_text(encoding="utf-8"))
    base = fixtures["valid"][0]["document"]

    for case in fixtures["valid"]:
        doc = RenderDocument.model_validate(case["document"])
        assert doc.version == 1, case["name"]

    for case in fixtures["invalid"]:
        payload = {**base, **case["patch"]}
        with pytest.raises(ValidationError):
            RenderDocument.model_validate(payload)


def test_primitive_material_rejects_null_and_unknown(document):
    import copy

    for collection in ("spheres", "cylinders", "arrows", "meshes"):
        for bad in (None, "plastic", 123):
            mutated = copy.deepcopy(document)
            mutated[collection][0]["material"] = bad
            with pytest.raises(ValidationError):
                RenderDocument.model_validate(mutated)
        valid = copy.deepcopy(document)
        valid[collection][0]["material"] = "glossy"
        doc = RenderDocument.model_validate(valid)
        assert doc.model_dump()[collection][0]["material"] == "glossy"
    # Lines do not accept material.
    bad_line = copy.deepcopy(document)
    bad_line["lines"][0]["material"] = "glossy"
    with pytest.raises(ValidationError):
        RenderDocument.model_validate(bad_line)
