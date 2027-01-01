import subprocess
from io import BytesIO
from pathlib import Path

import numpy as np
import pytest
from numpy.testing import assert_allclose
from pymatgen.core import Lattice, Molecule, Structure

import pretty_lattice as pl
from pretty_lattice import animation
from pretty_lattice._animation_frames import prepare_frames
from pretty_lattice.render_protocol import RenderedFigure, RenderMeta, RenderResult, RenderWarning
from pretty_lattice.server.render_session import RenderSession, SessionState

FRONT = pl.Camera.cartesian((0, 0, 1), up=(0, 1, 0))
FIXED = pl.Frame.fixed(160, 120, pixels_per_angstrom=20)


def point(x=0.0):
    scene = pl.Scene.from_arrays([[x, 0, 0]], ["Si"], radii=1)
    scene.camera = FRONT
    return scene


def test_global_fit_keeps_motion_and_includes_all_silhouettes():
    original = [point(-2), point(5)]
    original[1].atoms.set(radius=2)
    frames = list(prepare_frames(iter(original), size=(320, 200), padding_px=10))
    for doc in frames:
        assert doc.frame == pl.Frame.fixed(320, 200, pixels_per_angstrom=30)
        assert doc.camera.target == [2, 0, 0]
    assert [doc.spheres[0].center[0] for doc in frames] == [-2, 5]
    assert original[0].frame.mode == "fit"
    assert original[0].camera.target == [0, 0, 0]


def test_dynamic_geometry_fit_uses_visible_primitives_and_line_widths():
    a = pl.Scene()
    a.spheres([-500, 0, 0], opacity=1e-4)
    a.cylinders([-2, 0, 0], [-1, 0, 0], radius=0.5)
    a.arrows([2, 0, 0], [3, 0, 0], head_radius=0.5, head_length=0.4)
    a.lines([-50, 0, 0], [60, 0, 0], width_px=100, opacity=0)
    a.labels([100, 0, 0], "Ignored by fit")
    b = pl.Scene()
    b.lines([0, 0, 0], [0, -1, 0], width_px=3)
    b.mesh(
        [[0, 1, 0], [1, 1, 0], [1, 0, 0], [300, 0, 0]],
        [[0, 1, 2]],
        opacity=0,
        edges={"width_px": 5},
    )
    a.camera = b.camera = FRONT
    docs = list(prepare_frames([a, b], size=(206, 126), padding_px=10))
    assert docs[0].frame == docs[1].frame == pl.Frame.fixed(206, 126, pixels_per_angstrom=30)
    for doc in docs:
        assert_allclose(doc.camera.target, [0.5, 0, 0])
    with pytest.raises(ValueError, match="stroke"):
        list(prepare_frames([b], size=(100, 100), padding_px=48))


def test_planar_and_empty_frames():
    line = pl.Scene()
    line.lines([0, 0, 0], [0, 4, 0], width_px=1.5)
    empty = pl.Scene()
    docs = list(prepare_frames([empty, line], size=(120, 122), camera=FRONT, padding_px=10))
    assert docs[0].frame == docs[1].frame == pl.Frame.fixed(120, 122, pixels_per_angstrom=25)
    assert_allclose(docs[0].camera.target, [0, 2, 0])
    with pytest.raises(ValueError, match="visible geometry"):
        list(prepare_frames([empty]))
    assert next(prepare_frames([empty], frame=FIXED)).frame == FIXED


def test_single_pass_preserves_mutated_scenes_fonts_and_cameras(tmp_path):
    scene = point()
    f = tmp_path / "font.otf"
    f.write_bytes(b"OTTOabc")
    scene.labels([0, 0, 0], "test", font=f)
    f.unlink()
    views = [FRONT, pl.Camera.orbit(FRONT, 90, axis=(0, 1, 0))]

    def snapshots():
        for i, camera in enumerate(views):
            scene.camera = camera
            scene.atoms.set(radius=i + 1)
            yield scene

    a, b = prepare_frames(snapshots())
    assert a.spheres[0].radius == 1 and b.spheres[0].radius == 2
    assert a.camera == views[0] and b.camera == views[1]
    assert a.font_assets == b.font_assets == {a.labels[0].font: b"OTTOabc"}
    assert scene.camera is views[1]


def test_crystal_and_molecule_inputs_keep_coordinates_and_first_view():
    a = Structure(Lattice.cubic(3), ["Li"], [[1.25, 0, 0]])
    b = Structure(Lattice.hexagonal(4, 6), ["Li", "H"], [[0, 0, 0], [0, 0.1, 0]])
    c = Molecule(["F"], [[0, 0, 0]])
    docs = list(prepare_frames([a, b, c], frame=FIXED))
    assert all(d.camera == pl.Camera.crystal(a.lattice.matrix) for d in docs)
    assert all(not d.cylinders for d in docs)
    assert docs[0].spheres[0].center == [3.75, 0, 0]
    assert len(docs[1].spheres) == 2
    doc = next(prepare_frames([b], camera=pl.Camera.crystal(view=[0, 0, 1]), frame=FIXED))
    assert_allclose(doc.camera.outward, [0, 0, 1], atol=1e-15)


def test_ase_one_shot_trajectory():
    ase_io = pytest.importorskip("ase.io")
    source = Path(__file__).parents[1] / "examples/animation/data/water.extxyz.gz"
    docs = list(prepare_frames(ase_io.iread(source, index="::150")))
    assert len(docs) == 3
    assert all(len(d.spheres) == 9 and not d.cylinders for d in docs)
    assert all((d.frame, d.camera) == (docs[0].frame, docs[0].camera) for d in docs)
    assert_allclose(docs[1].spheres[0].center, [0, 0, 0])
    assert docs[0].spheres[0].center != docs[2].spheres[0].center


def test_fixed_stream_is_lazy_and_forwards_options():
    events = []

    def frames():
        events.append(1)
        yield point(2)
        events.append(2)
        yield point()

    camera = pl.Camera.cartesian((0, 1, 0), target=(1, 2, 3))
    stream = prepare_frames(
        frames(),
        camera=camera,
        frame=FIXED,
        background="black",
        mesh_quality="low",
        supersampling=1,
    )
    assert not events
    doc = next(stream)
    assert events == [1]
    assert doc.frame == FIXED and doc.camera == camera
    assert doc.background == "#000000" and doc.export.meshQuality == "low"
    assert doc.export.supersampling == 1
    assert next(stream).camera == camera
    assert events == [1, 2]


def test_frame_validation_and_source_diagnostics():
    with pytest.raises(ValueError, match="at least one"):
        list(prepare_frames(iter(())))
    for item in ["md.traj", point()]:
        with pytest.raises(TypeError, match="iterable"):
            list(prepare_frames(item))
    with pytest.raises(ValueError, match="frame or size"):
        list(prepare_frames([point()], frame=FIXED, size=(640, 480)))
    b = point()
    b.frame = FIXED
    with pytest.raises(ValueError, match="share a Frame") as error:
        list(prepare_frames([point(), b]))
    assert "frame 1" in str(error.value.__notes__)
    b.background = "transparent"
    assert next(prepare_frames([b])).background == "transparent"
    with pytest.raises(ValueError, match="opaque"):
        list(prepare_frames([b], video=True))
    with pytest.raises(ValueError, match="even"):
        list(prepare_frames([point()], size=(201, 120), video=True))
    assert (
        len(list(prepare_frames([point(), b], size=(200, 120), video=True, background="white")))
        == 2
    )


def test_orbit_and_shortest_camera_transition():
    start = pl.Camera.cartesian((1, 0, 0), target=(1, -2, 3))
    end = pl.Camera.orbit(start, -270, axis=(0, 0, 5))
    assert_allclose(end.outward, [0, 1, 0], atol=1e-14)
    assert end.target == start.target
    other = pl.Camera.cartesian(end.outward, target=(-3, 6, 1))
    mid = pl.Camera.interpolate(start, other, 0.5)
    assert_allclose(mid.outward, [2**-0.5, 2**-0.5, 0], atol=1e-14)
    assert_allclose(mid.up, [0, 0, 1], atol=1e-14)
    assert_allclose(mid.target, [-1, 2, 2])
    assert_allclose(pl.Camera.interpolate(start, other, 1).outward, other.outward, atol=1e-14)
    with pytest.raises(ValueError, match="fraction"):
        pl.Camera.interpolate(start, end, 1.1)
    with pytest.raises(ValueError):
        pl.Camera.orbit(start, 90, axis=(0, 0, 0))
    with pytest.raises(TypeError, match="resolved"):
        pl.Camera.orbit(pl.Camera.crystal(view=(1, 1, 0)), 30)


@pytest.fixture
def fake_renderer(monkeypatch, projection):
    calls = []
    warning = RenderWarning(code="test-warning", path="/fog", message="sample")
    png = pytest.importorskip("PIL.Image")

    def render(self, doc):
        calls.append((self, doc))
        w, h = doc.frame.widthPx, doc.frame.heightPx
        meta = RenderMeta(
            kind="document",
            fileName="frame.png",
            mimeType="image/png",
            width=w,
            height=h,
            projection={
                **projection,
                "widthPx": w,
                "heightPx": h,
                "pixelsPerAngstrom": doc.frame.pixelsPerAngstrom,
                "target": doc.camera.target,
            },
            warnings=(warning,),
            webglRenderer="Test",
        )
        buf = BytesIO()
        png.new("RGB", (w, h), doc.spheres[0].color).save(buf, "PNG")
        return RenderedFigure(RenderResult(buf.getvalue(), meta), "gpu", "png", [])

    monkeypatch.setattr(RenderSession, "render_document", render)
    return calls


def test_selected_previews_fit_full_trajectory_without_rendering_every_frame(fake_renderer):
    with pl.Session() as session:
        images = list(
            session.render_frames(
                (point(x) for x in [0, -5, 1]), size=(160, 120), padding_px=10, indices=[0, 2]
            )
        )
        assert all(image.image.size == (160, 120) for image in images)
        assert_allclose(images[0].project([0, 0, 0], convention="canvas"), [115, 60])
        assert_allclose(images[1].project([1, 0, 0], convention="canvas"), [132.5, 60])
    assert len(fake_renderer) == len(images) == 2
    assert fake_renderer[0][0] is fake_renderer[1][0]
    assert fake_renderer[0][0].state == SessionState.STOPPED


def test_invalid_preview_indices(fake_renderer):
    with pl.Session() as session:
        for invalid in [[], [-1], [True], [0.0], [1, 1], [1, 0]]:
            with pytest.raises(ValueError, match="indices"):
                list(session.render_frames([point()], indices=invalid))
        with pytest.raises(IndexError, match="frame 3"):
            list(session.render_frames([point()], indices=[3]))
    assert not fake_renderer


def test_slice_image_follows_frame_and_native_texture_axes(fake_renderer):
    def ramp(samples):
        return np.stack((samples, samples * 0, samples * 0, samples * 0 + 0.6), axis=-1)

    x, y, z = np.indices((4, 4, 4))
    field = pl.Volume.from_array(x + 4 * y + 16 * z, spacing=[1, 1, 1], pbc=False)

    def frames():
        for height in range(3):
            scene = point()
            for width in [2, 3]:
                scene.slice(
                    field,
                    origin=[-0.5, -0.5, height],
                    u=[width, 0, 0],
                    v=[0, 2, 0],
                    limits=(0, 255),
                    cmap=ramp,
                    resolution=(width, 2),
                    opacity=0.3,
                )
            yield scene

    with pl.Session() as session:
        a, b = session.render_frames(frames(), indices=[0, 2])
        still = session.render(next(frames()), frame=FIXED)
    for result in (a, still):
        patch = result.slice_image()
        assert patch.mode == "RGBA" and patch.size == (2, 2)
        assert patch.getpixel((0, 0)) == (4, 0, 0, 153)
        assert patch.getpixel((1, 1)) == (1, 0, 0, 153)
        patch.putpixel((0, 0), (255, 255, 255, 255))
        assert result.slice_image().getpixel((0, 0)) == (4, 0, 0, 153)
        assert result.slice_image(1).size == (3, 2)
    assert b.slice_image(1).getpixel((2, 0)) == (38, 0, 0, 153)
    with pytest.raises(IndexError, match="Slice 2"):
        b.slice_image(2)


def test_session_exit_closes_partial_previews(fake_renderer, tmp_path, monkeypatch):
    import tempfile

    monkeypatch.setattr(tempfile, "tempdir", str(tmp_path))
    with pl.Session() as session:
        preview = session.render_frames([point(), point(1)])
        pending = session.render_frames([point()])
        next(preview)
        assert list(tmp_path.glob("prl-frames-*"))
    assert not list(tmp_path.glob("prl-frames-*"))
    assert list(preview) == list(pending) == []
    with pytest.raises(RuntimeError, match="closed"):
        session.render_frames([point()])


def test_reject_invalid_movie_options(tmp_path):
    for fps in [0, -1, float("nan"), float("inf"), "30", True]:
        with pytest.raises(ValueError, match="fps"):
            pl.animate([point()], tmp_path / "a.mp4", fps=fps)
    with pytest.raises(ValueError, match="mp4"):
        pl.animate([point()], tmp_path / "a.gif")


def test_movie_encodes_and_decodes_real_frames(fake_renderer, tmp_path):
    package = pytest.importorskip("imageio_ffmpeg")
    out = tmp_path / "movie shot.MP4"
    scenes = [point() for _ in range(3)]
    for scene, color in zip(scenes, ["#ff0000", "#00ff00", "#0000ff"], strict=True):
        scene.atoms.set(color=color)
    movie = pl.animate(scenes, out, size=(160, 120), fps=12.5)
    assert movie.frame_count == len(fake_renderer) == 3
    assert movie.path == out and movie.duration == pytest.approx(0.24)
    assert movie.width == 160 and movie.height == 120
    assert movie.backend == "gpu" and movie.webgl_renderer == "Test"
    assert movie.elapsed_ms > 0 and [w.code for w in movie.warnings] == ["test-warning"]
    assert fake_renderer[0][0] is fake_renderer[-1][0]
    assert fake_renderer[0][0].state == SessionState.STOPPED
    assert out.read_bytes()[4:8] == b"ftyp"
    decoded = subprocess.run(
        [
            package.get_ffmpeg_exe(),
            "-hide_banner",
            "-i",
            str(out),
            "-vf",
            "showinfo",
            "-f",
            "rawvideo",
            "-pix_fmt",
            "rgb24",
            "pipe:1",
        ],
        check=True,
        capture_output=True,
    )
    for tag in (
        b"color_range:tv",
        b"color_space:bt709",
        b"color_primaries:bt709",
        b"color_trc:bt709",
    ):
        assert tag in decoded.stderr
    pixels = np.frombuffer(decoded.stdout, dtype=np.uint8).reshape(3, 120, 160, 3)
    assert_allclose(pixels.mean(axis=(1, 2)), np.eye(3) * 255, atol=4)


def test_late_stream_error_never_publishes_partial_file(fake_renderer, tmp_path):
    pytest.importorskip("imageio_ffmpeg")
    out = tmp_path / "original.mp4"
    out.write_bytes(b"previous version")
    broken = point()
    broken.background = "transparent"
    with pytest.raises(ValueError, match="opaque"):
        pl.animate([point(), broken], out, frame=FIXED)
    assert len(fake_renderer) == 1 and fake_renderer[0][0].state == SessionState.STOPPED
    assert list(tmp_path.iterdir()) == [out]
    assert out.read_bytes() == b"previous version"


def test_encoder_failure_reports_error_and_preserves_destination(
    fake_renderer, tmp_path, monkeypatch
):
    pytest.importorskip("imageio_ffmpeg")
    out = tmp_path / "movie.mp4"
    out.write_bytes(b"old")
    popen = subprocess.Popen

    def fail(command, *args, **kw):
        if "libx264" in command:
            command[command.index("libx264")] = "missing_video_encoder"
        return popen(command, *args, **kw)

    monkeypatch.setattr(subprocess, "Popen", fail)
    with pytest.raises(RuntimeError, match="missing_video_encoder"):
        pl.animate([point()], out, frame=FIXED)
    assert out.read_bytes() == b"old"
    assert list(tmp_path.iterdir()) == [out]


def test_optional_encoder_resolution(monkeypatch):
    import sys

    monkeypatch.setitem(sys.modules, "imageio_ffmpeg", None)
    monkeypatch.setattr(animation.shutil, "which", lambda cmd: "/tools/ffmpeg")
    assert animation._ffmpeg() == "/tools/ffmpeg"
    monkeypatch.setattr(animation.shutil, "which", lambda cmd: None)
    with pytest.raises(RuntimeError, match=r"pretty-lattice\[animation\]"):
        animation._ffmpeg()


def test_compose_dynamic_panels(fake_renderer, tmp_path):
    pytest.importorskip("imageio_ffmpeg")
    from PIL import Image

    calls = []

    def compose(i, frame):
        calls.append((i, frame.width, frame.project([0, 0, 0], convention="canvas").tolist()))
        panel = Image.new("RGB", (300, 120), "white")
        panel.paste(frame.image, (0, 0))
        return panel

    movie = pl.animate(
        [point(), point(1)],
        tmp_path / "panels.mp4",
        frame=FIXED,
        background="transparent",
        compose=compose,
    )
    assert movie.width == 300 and movie.height == 120
    assert calls == [(0, 160, [80, 60]), (1, 160, [80, 60])]


def test_bad_composition_cleans_up(fake_renderer, tmp_path):
    pytest.importorskip("imageio_ffmpeg")
    from PIL import Image

    out = tmp_path / "bad.mp4"

    for callback, message in [
        (lambda i, image: None, "Pillow"),
        (lambda i, image: Image.new("RGBA", (120, 120)), "opaque"),
        (lambda i, image: Image.new("RGB", (111, 120)), "even"),
        (lambda i, image: Image.new("RGB", (120 + i * 2, 120)), "same dimensions"),
    ]:
        with pytest.raises((ValueError, TypeError), match=message) as error:
            pl.animate([point(), point()], out, compose=callback, frame=FIXED)
        assert "composing animation frame" in str(error.value.__notes__)
        assert not list(tmp_path.iterdir())
