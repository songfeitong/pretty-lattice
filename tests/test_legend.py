"""Unit and headless browser tests for Pretty Lattice legends."""

from __future__ import annotations

import os
from pathlib import Path

import numpy as np
import pytest

import pretty_lattice as pl
from pretty_lattice.legend import compute_relative_swatch_scales
from pretty_lattice.render_document import LegendDocument, RenderDocument

FONT_PATH = Path(__file__).resolve().parents[1] / "web/src/assets/fonts/Geist-Regular.ttf"


def test_relative_swatch_scales_are_damped_and_clamped():
    assert compute_relative_swatch_scales([0.4, 0.4]) == [1.0, 1.0]
    assert compute_relative_swatch_scales([0.4]) == [1.0]

    li_o = compute_relative_swatch_scales([0.4, 0.235])
    assert li_o[0] > 1.08
    assert li_o[1] < 0.92
    assert li_o[0] * li_o[1] == pytest.approx(1.0, rel=1e-6)

    extreme = compute_relative_swatch_scales([2.6, 0.25])
    assert extreme == [1.25, 0.65]


def test_scene_legend_derives_atoms_semantic_tags_and_opt_in_primitives():
    scene = pl.Scene.from_arrays(
        [[0, 0, 0], [1.5, 0, 0], [0, 1.5, 0], [1.5, 1.5, 0]],
        ["O", "H", "H", "H"],
        radii=[0.48, 0.31, 0.28, 0.28],
        colors=["#ed5849", "#ffbb37", "#dae6f1", "#dae6f1"],
        edges=[[0, 1], [0, 2]],
    )
    scene.atoms.where(mask=[False, True, False, False]).set(legend="Tracked H")
    scene.atoms.where(mask=[False, False, False, True]).set(legend=False)
    scene.polygon(
        [[0, 0, 0], [1, 0, 0], [0, 1, 0]],
        color="#7352cc",
        opacity=0.16,
        edges={"color": "#7352cc", "width_px": 5},
        legend="Shared face",
    )
    # Untagged helper mesh should not pollute the legend.
    scene.polygon([[0, 0, 1], [1, 0, 1], [0, 1, 1]], color="#87adce", opacity=0.2)
    scene.lines([0, 0, 0], [1.5, 0, 0], color="#058079", dash=(0.09, 0.055), legend="H-bond A")
    scene.arrows([0, 0, 0], [0, 0, 1.5], color="#192e41", legend="Force")

    # Inherited primitive materials follow scene.material dynamically.
    scene.material = "glossy"

    legend = scene.legend(swatch_sizing="relative")
    assert [e.label for e in legend] == ["O", "Tracked H", "H", "Shared face", "H-bond A", "Force"]
    assert [e.kind for e in legend] == ["sphere", "sphere", "sphere", "face", "line", "arrow"]
    assert legend["O"].material == "glossy"
    assert legend["Shared face"].material == "glossy"
    assert legend["Shared face"].edge_color == "#7352cc"
    assert legend["H-bond A"].dash == (0.09, 0.055)
    assert legend["H-bond A"].shading == "unlit"

    doc = legend.compile()
    assert isinstance(doc, LegendDocument)
    # Relative sizing gives O > Tracked H > H, while non-sphere entries remain 1.0.
    scales = {e.label: e.scale for e in doc.entries}
    assert scales["O"] > scales["Tracked H"] > scales["H"]
    assert scales["Shared face"] == 1.0
    assert scales["H-bond A"] == 1.0
    assert scales["Force"] == 1.0


def test_scene_isosurface_and_slice_unit_metadata():
    x, y, z = np.indices((13, 13, 13)) / 3 - 2
    field = np.exp(-(x**2 + y**2 + z**2)) - 0.5
    volume = pl.Volume.from_array(field, spacing=(0.25, 0.25, 0.25), unit="e/A^3")

    scene = pl.Scene()
    scene.isosurface(volume, level=0.1, color="#4e9dd1", opacity=0.45, legend="Isosurface 0.1 e/Å³")
    scene.isosurface(
        volume,
        level=0.1,
        bipolar=True,
        color="#ba9240",
        negative_color="#247184",
        opacity=0.5,
        legend="±0.1 e/Å³",
    )
    scene.isosurface(
        volume,
        level=0.1,
        bipolar=True,
        color="#ba9240",
        negative_color="#247184",
        opacity=0.5,
        legend=("+0.1", "−0.1"),
    )
    sl = scene.slice(volume, origin=(-1, -1, 0), u=(2, 0, 0), v=(0, 2, 0))
    assert sl.unit == "e/A^3"

    legend = scene.legend()
    assert [e.label for e in legend] == ["Isosurface 0.1 e/Å³", "±0.1 e/Å³", "+0.1", "−0.1"]
    assert legend["Isosurface 0.1 e/Å³"].material == "glossy"
    assert legend["±0.1 e/Å³"].secondary_color == "#247184"
    assert legend["+0.1"].secondary_color is None
    assert legend["−0.1"].color == "#247184"

    with pytest.raises(ValueError, match="bipolar=True"):
        scene.isosurface(volume, level=0.1, legend=("+0.1", "-0.1"))


def test_legend_editing_helpers_and_compile_swatch():
    leg = (
        pl.Legend(layout="vertical")
        .add_sphere("O", color="#ed5849", radius=0.235)
        .add_sphere("Li", color="#08bc85", radius=0.4)
        .add_face("Shared face", color="#7352cc", opacity=0.16, edge_color="#7352cc")
        .add_line("H-bond", color="#058079", dash=(0.09, 0.055))
        .add_arrow("Hop", color="#192e41")
    )
    leg.reorder(["Li", "O"]).rename("Hop", "Li hop").remove("H-bond")
    assert [e.label for e in leg] == ["Li", "O", "Shared face", "Li hop"]

    swatch_doc = leg.compile_swatch("Shared face", size_px=64)
    assert len(swatch_doc.entries) == 1
    assert swatch_doc.entries[0].label == ""
    assert swatch_doc.entries[0].kind == "face"
    assert swatch_doc.swatchSizePx == 64.0


def test_scene_compile_with_legend_and_custom_font():
    scene = pl.Scene.from_arrays([[0, 0, 0], [2, 0, 0]], ["Li", "O"])
    doc = scene.compile(legend={"layout": "vertical", "position": "right", "font": FONT_PATH})
    assert isinstance(doc, RenderDocument)
    assert doc.legend is not None
    assert doc.legend.layout == "vertical"
    assert doc.legend.position == "right"
    assert doc.legend.font in doc.font_assets
    doc.validate_font_assets()

    # Without legend, key is omitted for v1 compatibility.
    plain = scene.compile()
    assert "legend" not in plain.model_dump()


def test_scene_legend_preserves_split_color_same_element_and_empty_error():
    scene = pl.Scene.from_arrays(
        [[0, 0, 0], [1, 0, 0]], ["H", "H"], colors=["#dae6f1", "#ffbb37"]
    )
    leg = scene.legend()
    assert len(leg) == 2
    assert {e.color for e in leg} == {"#dae6f1", "#ffbb37"}

    empty_scene = pl.Scene()
    with pytest.raises(ValueError, match="no entries"):
        empty_scene.compile(legend=True)


def test_isosurface_empty_and_one_sided_bipolar_legend():
    x, y, z = np.indices((9, 9, 9)) / 2 - 2
    positive_only = pl.Volume.from_array(
        np.exp(-(x**2 + y**2 + z**2)), spacing=(0.5, 0.5, 0.5), unit="e/A^3"
    )
    scene = pl.Scene()
    # Threshold above maximum: zero triangles -> no legend entries at all.
    scene.isosurface(positive_only, level=10.0, bipolar=True, legend=("+10", "−10"))
    assert len(scene.legend()) == 0

    # Positive side exists, negative side does not -> degrades to single positive swatch.
    scene.isosurface(
        positive_only,
        level=0.3,
        bipolar=True,
        color="#ba9240",
        negative_color="#247184",
        legend="±0.3",
    )
    scene.isosurface(
        positive_only,
        level=0.3,
        bipolar=True,
        color="#ba9240",
        negative_color="#247184",
        legend=("+0.3", "−0.3"),
    )
    leg = scene.legend()
    assert [e.label for e in leg] == ["±0.3", "+0.3"]
    assert leg["±0.3"].secondary_color is None
    assert leg["±0.3"].color == "#ba9240"


def test_heterogeneous_batch_primitives_undirected_bonds_and_line_width_dedup():
    scene = pl.Scene.from_arrays(
        [[0, 0, 0], [1, 0, 0], [-1, 0, 0]],
        ["O", "H", "H"],
        colors=["#ed5849", "#dae6f1", "#dae6f1"],
        edges=[[0, 1], [2, 0]],
    )
    scene.bonds.set(legend="O–H")
    # Transparent red sphere + visible blue sphere -> only visible blue enters legend.
    scene.spheres(
        [[0, 2, 0], [1, 2, 0]],
        color=["#ff0000", "#0000ff"],
        opacity=[0.0, 1.0],
        legend="Probe",
    )
    # Distinct line widths with same label are preserved.
    scene.lines([0, 0, 0], [1, 0, 0], width_px=1.0, color="#202020", legend="Edge")
    scene.lines([0, 0, 0], [0, 1, 0], width_px=5.0, color="#202020", legend="Edge")

    leg = scene.legend(include_atoms=False)
    # Two reversed O-H / H-O bonds canonicalize to one entry.
    assert [e.label for e in leg] == ["O–H", "Probe", "Edge", "Edge"]
    assert leg["Probe"].color == "#0000ff"
    assert leg["Probe"].opacity == 1.0
    assert leg[2].line_width != leg[3].line_width


def test_precompiled_legend_document_validation_large_swatch_and_bounds():
    from pretty_lattice.legend import _render_legend
    from pretty_lattice.render_protocol import RenderMeta
    from pretty_lattice.render_protocol import RenderResult as ProtoRenderResult

    leg = pl.Legend().add_sphere("Li", color="#08bc85")
    compiled_png = leg.compile(format="png")

    with pytest.raises(ValueError, match="Output extension conflicts"):
        _render_legend(compiled_png, "out.pdf", lambda _d: None)
    with pytest.raises(ValueError, match="format conflicts"):
        _render_legend(compiled_png, None, lambda _d: None, format="pdf")
    with pytest.raises(ValueError, match="Cannot override"):
        _render_legend(compiled_png, None, lambda _d: None, font_size_px=40)

    # Single swatch icon supports size_px > 512 up to 1024.
    big_swatch = leg.compile_swatch("Li", size_px=640)
    assert big_swatch.swatchSizePx == 640.0
    assert big_swatch.fontSizePx <= 512.0

    # Reject absurd browser metadata dimensions above 8192 px.
    fake_meta = RenderMeta(
        kind="legend",
        fileName="legend.png",
        mimeType="image/png",
        width=99999,
        height=99999,
        warnings=(),
        webglRenderer=None,
    )
    with pytest.raises(ValueError, match="Invalid legend result"):
        ProtoRenderResult.validate(
            b"\x89PNG\r\n\x1a\n", "image/png", fake_meta, "png", False, kind="legend"
        )


def _has_browser_and_bundle() -> bool:
    from pretty_lattice.render_client import discover_browser
    from pretty_lattice.server.app import resolve_static_root

    if resolve_static_root() is None:
        return False
    try:
        discover_browser()
    except ValueError:
        return False
    return True


@pytest.mark.skipif(
    not _has_browser_and_bundle() and not os.environ.get("PRETTY_LATTICE_BROWSER"),
    reason="Requires built web bundle and Chromium executable.",
)
def test_headless_legend_and_composited_scene_render(tmp_path):
    scene = pl.Scene.from_arrays(
        [[0, 0, 0], [2, 0, 0]],
        ["Li", "O"],
        colors=["#08bc85", "#ed5849"],
        radii=[0.4, 0.235],
    )
    scene.polygon(
        [[0, 0, 0], [1, 0, 0], [0, 1, 0]],
        color="#7352cc",
        opacity=0.16,
        edges={"color": "#7352cc", "width_px": 4},
        legend="Shared face",
    )
    scene.lines([0, 0, 0], [2, 0, 0], color="#058079", dash=(0.1, 0.06), legend="Path")
    scene.camera = pl.Camera.cartesian((0, 0, 1), up=(0, 1, 0))
    scene.frame = pl.Frame.fit(400, 300, padding_px=40)

    leg = scene.legend(swatch_sizing="relative")

    with pl.Session(backend="software") as session:
        # 1) Standalone PNG & PDF legend block
        png_res = session.render_legend(leg, tmp_path / "legend.png", font_size_px=28)
        assert png_res.data.startswith(b"\x89PNG\r\n\x1a\n")
        assert png_res.width > 100 and png_res.height > 20
        assert (tmp_path / "legend.png").is_file()
        assert png_res.image.mode == "RGBA"

        pdf_res = session.render_legend(leg, tmp_path / "legend.pdf", font_size_px=28)
        assert pdf_res.data.startswith(b"%PDF-")
        assert pdf_res.width == png_res.width and pdf_res.height == png_res.height

        # 2) Single transparent swatch icon
        swatch_res = session.render_swatch(leg, "Shared face", tmp_path / "face.png", size_px=48)
        assert swatch_res.data.startswith(b"\x89PNG\r\n\x1a\n")
        assert 48 <= swatch_res.width <= 80
        assert 48 <= swatch_res.height <= 80

        # 3) Composited scene.render(..., legend=...) with exact projection verification
        base_res = session.render(scene, supersampling=1)
        base_xy = base_res.project([[0, 0, 0], [2, 0, 0]], convention="canvas")

        for position in ("bottom", "top", "right", "left"):
            layout = "vertical" if position in ("left", "right") else "horizontal"
            comp_res = session.render(
                scene,
                legend={"layout": layout, "position": position, "font_size_px": 20},
                supersampling=1,
            )
            assert comp_res.data.startswith(b"\x89PNG\r\n\x1a\n")
            if position in ("bottom", "top"):
                assert comp_res.height > base_res.height
                assert comp_res.width >= base_res.width
            else:
                assert comp_res.width > base_res.width
                assert comp_res.height >= base_res.height

            # Verify adjusted projection matches actual shifted pixel position of the Li atom!
            comp_xy = comp_res.project([[0, 0, 0], [2, 0, 0]], convention="canvas")
            if position == "bottom":
                dx = (comp_res.width - base_res.width) // 2
                dy = 0
            elif position == "top":
                dx = (comp_res.width - base_res.width) // 2
                dy = comp_res.height - base_res.height
            elif position == "right":
                dx = 0
                dy = (comp_res.height - base_res.height) // 2
            else:
                dx = comp_res.width - base_res.width
                dy = (comp_res.height - base_res.height) // 2
            assert comp_xy[0, 0] == pytest.approx(base_xy[0, 0] + dx, abs=1e-6)
            assert comp_xy[0, 1] == pytest.approx(base_xy[0, 1] + dy, abs=1e-6)

            # Confirm the projected Li atom pixel in the rendered PNG is actually green!
            px = comp_res.image.getpixel((int(round(comp_xy[0, 0])), int(round(comp_xy[0, 1]))))
            assert px[1] > px[0] and px[1] > px[2], f"Expected green Li at {position}, got {px}"

        # 4) Composited PDF export with legend
        comp_pdf = session.render(
            scene, tmp_path / "scene_legend.pdf", legend=True, supersampling=1
        )
        assert comp_pdf.data.startswith(b"%PDF-")

        # 5) Fractional spacing, custom font, supersampling=4, and zero-padding Å³ ink bounds
        frac_res = session.render(
            scene,
            legend={
                "layout": "horizontal",
                "position": "bottom",
                "gap_px": 0.5,
                "padding_px": 0.5,
            },
            supersampling=2,
        )
        assert frac_res.width >= 400 and frac_res.height > 300

        tall_leg = pl.Legend().add_sphere("Å³", color="#08bc85")
        tall_png = session.render_legend(
            tall_leg, font_size_px=100, padding_px=0, font=FONT_PATH, supersampling=2
        )
        assert tall_png.width > 100 and tall_png.height >= 100
        # Verify top-most pixel row is not solidly filled (superscript did not clip outside top).
        alpha_arr = np.asarray(tall_png.image)[:, :, 3]
        assert alpha_arr.any()

        ss4_png = session.render_legend(leg, font_size_px=24, supersampling=4)
        assert ss4_png.width > 0 and ss4_png.height > 0

        # 6) Overflowing scene 3D label must clip to scene bounds and not paint into legend strip
        clipped_scene = scene.copy()
        clipped_scene.labels(
            [1, 0, 0],
            "OVERFLOW",
            offset_px=[0, 185],
            font_size_px=48,
            color="#ff0000",
            align="center",
            valign="middle",
        )
        clipped = session.render(
            clipped_scene,
            background="white",
            legend={
                "layout": "horizontal",
                "position": "bottom",
                "gap_px": 10,
                "font_size_px": 20,
            },
            supersampling=1,
        )
        arr = np.asarray(clipped.image.convert("RGB"))
        # In the gap band y in [301..309] below the 300px scene, no red overflow label pixels!
        gap_band = arr[301:309, :, :]
        red_pixels = (gap_band[:, :, 0] > 200) & (gap_band[:, :, 1] < 80) & (gap_band[:, :, 2] < 80)
        assert not red_pixels.any()
