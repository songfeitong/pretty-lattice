"""Exercise the shared path from scalar fields to movie frames."""

import hashlib
import os
import subprocess
import tempfile
from contextlib import closing

import numpy as np
import pytest
from numpy.testing import assert_allclose

import pretty_lattice as pl
from pretty_lattice import _buffers
from pretty_lattice._animation_frames import _Bounds, prepare_frames
from pretty_lattice.render_document import MeshBuffer
from pretty_lattice.server.render_job import RenderJob

FRONT = pl.Camera.cartesian((0, 0, 1), up=(0, 1, 0))


@pytest.fixture
def field():
    x, y, z = np.indices((16, 16, 16)) / 16 - 0.5
    return pl.Volume.from_array(1 - 16 * (x * x + y * y + z * z), cell=np.eye(3) * 8)


def test_surface_without_atoms_and_empty_frame(field):
    empty = pl.Scene()
    assert empty.isosurface(field, level=2).triangle_count == 0
    surface = pl.Scene()
    surface.isosurface(field, level=0, opacity=0.6)
    frames = prepare_frames([empty, surface, empty], camera=FRONT, size=(240, 140), padding_px=20)
    first, middle, last = frames
    assert not first.buffer_assets and not last.buffer_assets
    assert first.frame == middle.frame == last.frame
    assert first.frame.pixelsPerAngstrom == pytest.approx(25)
    assert_allclose(first.camera.target, [4, 4, 0])
    assert middle.meshBuffers[0].material == "glossy"
    assert middle.buffer_assets == surface.compile().buffer_assets
    for doc in (first, middle, last):
        RenderJob.document(doc, file_name="frame.json")


def test_changing_mesh_and_slice_match_fixed_stream(field, tmp_path, monkeypatch):
    monkeypatch.setattr(tempfile, "tempdir", str(tmp_path))
    base = pl.Scene()
    base.camera = pl.Camera.cartesian((1, 2, 3), target=(4, 4, 4))

    def steps():
        for level, t in [(0.1, 0.14), (0.6, 0.5), (1.5, 0.86), (0.1, 0.14)]:
            scene = base.copy()
            scene.isosurface(field, level=level)
            scene.slice(
                field,
                hkl=(1, 1, 0),
                through=(t, t, 0.5),
                extent="box",
                resolution=32,
                limits=(-5, 1),
            )
            yield scene

    fitted = list(prepare_frames(steps()))
    assert [len(d.meshBuffers) for d in fitted] == [1, 1, 0, 1]
    assert fitted[0] == fitted[-1] and fitted[0].buffer_assets != fitted[1].buffer_assets
    assert len({(d.slices[0].width, d.slices[0].height) for d in fitted}) == 1
    fixed = pl.Frame.fixed(640, 480, pixels_per_angstrom=24)
    for doc, ref in zip(prepare_frames(steps(), frame=fixed), fitted, strict=True):
        assert not list(tmp_path.iterdir())
        assert doc.frame == fixed and doc.camera == base.camera
        assert doc.buffer_assets == ref.buffer_assets
        assert doc.meshBuffers == ref.meshBuffers and doc.slices == ref.slices


def test_oblique_plane_in_unselected_frame_and_invisible_geometry(field):
    def views():
        for x in [2, 8, 4]:
            s = pl.Scene()
            s.slice(
                field, origin=[x, 3, 2], u=[-1, 2, 0], v=[2, 1, 1], limits=(-5, 1), resolution=8
            )
            s.slice(
                field,
                origin=[500, 0, 0],
                u=[1, 0, 0],
                v=[0, 5, 0],
                opacity=0,
                limits=(0, 1),
                resolution=8,
            )
            s.isosurface(field, level=0, opacity=1e-4)
            yield s

    opts = dict(camera=FRONT, size=(220, 140), padding_px=20)
    full = list(prepare_frames(views(), **opts))
    previews = list(prepare_frames(views(), indices=[0, 2], **opts))
    assert previews == [full[0], full[2]]
    # Projected extents [1,10] and [3,6] include the plane's fourth corner.
    for doc in previews:
        assert_allclose(doc.camera.target, [5.5, 4.5, 0])
        assert doc.frame.pixelsPerAngstrom == pytest.approx(20)
        assert len(doc.slices) == 2 and len(doc.meshBuffers) == 1
        RenderJob.document(doc, file_name="frame.json")


def test_mesh_uses_only_indexed_positions_and_high_precision_origin():
    origin = np.array([1e8, -1e8, 5e7])
    positions = np.array([[1, 1, 0], [3, 1, 0], [2, 3, 0], [1e5, 1e5, 1e5]], dtype="<f4")
    data = positions.tobytes() + np.ones_like(positions).tobytes()
    data += np.array([0, 1, 2], dtype="<u4").tobytes()
    key = hashlib.sha256(data).hexdigest()
    m = MeshBuffer(
        sha256=key,
        vertexCount=4,
        triangleCount=1,
        color="#120002",
        opacity=1,
        layout="p3f32-n3f32-i3u32-le",
        meshOrigin=origin.tolist(),
    )
    s = pl.Scene()
    s.camera = pl.Camera.cartesian((0, 0, 1), up=(0, 1, 0), target=origin + [0.25, 0.5, 0])
    doc = s.compile().model_copy(update={"meshBuffers": [m]}).with_buffer_assets({key: data})
    bounds = _Bounds()
    bounds.include(doc)
    assert_allclose(bounds.low, [0.75, 0.5])
    assert_allclose(bounds.high, [2.75, 2.5])


def test_scene_copy_preserves_assets_but_isolates_changes(field):
    template = pl.Scene.from_arrays(
        [[3, 4, 4], [4, 4, 4]], ["C", "O"], edges=[[0, 1]], cell=field.cell
    )
    template.atoms.set(material=["metallic", None])
    template.isosurface(field, level=0.2)
    source = template.compile()
    scene = template.copy()
    scene.atoms.set(material="2d")
    scene.bonds.hide()
    scene.material = "classic-matte"
    scene.slice(field, hkl=(0, 0, 1), limits=(-4, 1), resolution=12)
    scene.labels([4, 4, 4], "sample")
    scene.camera.target[0] = 15
    clone = scene.compile()
    assert not clone.cylinders and len(clone.slices) == 1 and len(clone.labels) == 1
    assert not scene.cell.flags.writeable
    assert all(s.material == "2d" for s in clone.spheres)
    (mesh,) = clone.meshBuffers
    assert mesh.material is None
    assert source.meshBuffers[0].material == "glossy"
    assert source.buffer_assets[mesh.sha256] is clone.buffer_assets[mesh.sha256]
    assert template.compile() == source
    source.meshBuffers[0].meshOrigin[0] += 100
    assert template.compile().meshBuffers[0].meshOrigin == mesh.meshOrigin


def test_scan_deduplicates_static_data_and_restores_each_selected_slice(
    field, tmp_path, monkeypatch
):
    monkeypatch.setattr(tempfile, "tempdir", str(tmp_path))
    font = tmp_path / "label.otf"
    font.write_bytes(b"OTTOdemo")
    base = pl.Scene()
    base.labels([4, 4, 4], "H", font=font)
    base.isosurface(field, level=0.125)
    font.unlink()

    def scan():
        for z in [0.28, 0.38, 0.45, 0.52]:
            scene = base.copy()
            scene.slice(field, hkl=(0, 0, 1), through=(0.5, 0.5, z), resolution=16, limits=(-6, 1))
            yield scene

    original = [scene.compile() for scene in scan()]
    with closing(prepare_frames(scan(), indices=[0, 2, 3])) as preview:
        first, second = next(preview), next(preview)
        calls = [RenderJob.document(doc, file_name="frame.json") for doc in (first, second)]
        (cache,) = tmp_path.glob("prl-frames-*")
        files = {p.name for p in cache.iterdir() if p.name != "frames.jsonl"}
        mesh = first.meshBuffers[0].sha256
        assert first.buffer_assets[mesh] is second.buffer_assets[mesh]
        assert len(files) == 5  # One font, one surface and three distinct selected textures.
        assert original[1].slices[0].sha256 not in files
        assert [job.buffer_assets for job in calls] == [original[i].buffer_assets for i in [0, 2]]
        assert all(job.font_assets == original[0].font_assets for job in calls)
    assert list(preview) == [] and not cache.exists()


def test_mesh_validation_rechecks_bytes_and_layout(field, monkeypatch):
    s = pl.Scene()
    s.isosurface(field, level=0.27)
    calls = []
    check = _buffers._validate_mesh

    def verify(data, v, t):
        calls.append((v, t))
        check(data, v, t)

    monkeypatch.setattr(_buffers, "_validate_mesh", verify)
    pl.Scene().compile()
    a, b = prepare_frames([s, s])
    (m,) = a.meshBuffers
    assert calls == [(m.vertexCount, m.triangleCount)]
    assert a == b
    data = a.buffer_assets[m.sha256]
    with pytest.raises(ValueError, match="SHA-256"):
        a.with_buffer_assets({m.sha256: bytes(len(data))})
    # Same number of bytes with a different position/index boundary.
    altered = m.model_copy(
        update={"vertexCount": m.vertexCount - 1, "triangleCount": m.triangleCount + 2}
    )
    with pytest.raises(ValueError):
        a.model_copy(update={"meshBuffers": [altered]}).validate_buffer_assets()
    assert len(calls) == 2


def test_scan_failure_in_generator_reports_source_frame_and_cleans_up(field, tmp_path, monkeypatch):
    monkeypatch.setattr(tempfile, "tempdir", str(tmp_path))

    def scan():
        for hkl in [(0, 0, 1), (0, 1, 0), (0, 0, 0)]:
            s = pl.Scene()
            s.slice(field, hkl=hkl, resolution=16)
            yield s

    with pytest.raises(ValueError, match="Miller") as exc:
        list(prepare_frames(scan(), indices=[1]))
    assert "frame 2" in str(exc.value.__notes__)
    assert not list(tmp_path.iterdir())


@pytest.mark.skipif(not os.getenv("PRETTY_LATTICE_BROWSER"), reason="Needs a browser and web build")
def test_volume_movie_in_browser_matches_stills_and_selected_previews(field, tmp_path):
    ffmpeg = pytest.importorskip("imageio_ffmpeg")
    base = pl.Scene.from_arrays([[4, 4, 4]], ["Li"])
    base.atoms.set(material="metallic")
    base.isosurface(field, level=0.2)
    base.camera = pl.Camera.cartesian([1, -2, 1], target=[4, 4, 4])
    base.frame = pl.Frame.fit(320, 240, padding_px=18)

    def scan():
        for z in [0.23, 0.50, 0.67]:
            scene = base.copy()
            scene.slice(field, hkl=(0, 0, 1), through=(0.5, 0.5, z), resolution=80, limits=(-5, 1))
            yield scene

    with pl.Session(backend="software") as session:
        still = session.render(base, supersampling=1)
        (preview,) = session.render_frames([base], supersampling=1)
        assert_allclose(still.project([4, 4, 4]), preview.project([4, 4, 4]), atol=1e-8)
        assert np.mean(abs(np.asarray(still.image, float) - np.asarray(preview.image))) < 0.05
        full = list(session.render_frames(scan(), supersampling=1))
        picks = list(session.render_frames(scan(), indices=[0, 2], supersampling=1))
        assert [p.data for p in picks] == [full[0].data, full[2].data]
        assert all(r.projection == full[0].projection for r in full)

    def verify_slice(i, result):
        assert result.slice_image().tobytes() == full[i].slice_image().tobytes()
        return result.image.convert("RGB")

    movie = pl.animate(
        scan(),
        tmp_path / "plane.mp4",
        fps=5,
        supersampling=1,
        backend="software",
        compose=verify_slice,
    )
    assert movie.frame_count == 3 and not movie.warnings
    data = subprocess.check_output(
        [
            ffmpeg.get_ffmpeg_exe(),
            "-v",
            "error",
            "-i",
            str(movie.path),
            "-f",
            "rawvideo",
            "-pix_fmt",
            "rgb24",
            "pipe:1",
        ]
    )
    decoded = np.frombuffer(data, "u1").reshape(3, 240, 320, 3)
    for i, frame in enumerate(decoded):
        expected = np.asarray(full[i].image.convert("RGB"), float)
        assert np.mean(abs(expected - frame)) < 4
        assert np.mean(abs(expected - decoded[i - 1])) > 8
