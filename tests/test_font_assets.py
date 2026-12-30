from __future__ import annotations

import hashlib
import json
import sys
from pathlib import Path

import httpx
import pytest
from pydantic import ValidationError

import pretty_lattice as pl
from pretty_lattice import _fonts, render_client, render_engine
from pretty_lattice.render_document import RenderDocument
from pretty_lattice.render_protocol import DocumentWorkerRequest
from pretty_lattice.server.app import create_app
from pretty_lattice.server.render_job import RenderJob
from pretty_lattice.server.render_session import RenderSession

FONT = b"\x00\x01\x00\x00snapshot-font"
DIGEST = hashlib.sha256(FONT).hexdigest()
TOKEN = "x-pretty-lattice-render-token"
SESSION = "x-pretty-lattice-session-token"


@pytest.fixture
def scene(tmp_path):
    font = tmp_path / "private-font.ttf"
    font.write_bytes(FONT)
    scene = pl.Scene()
    scene.labels([0, 0, 0], "Li⁺", font=font)
    font.unlink()
    return scene


def test_font_snapshot_dedup_and_json(scene, tmp_path):
    other = tmp_path / "copy.ttf"
    other.write_bytes(FONT)
    scene.labels([1, 0, 0], "O²⁻", font=str(other))
    scene.labels([0, 1, 0], "ΔE")
    doc = scene.compile()
    other.write_bytes(b"OTTOreplacement")
    scene.labels([1, 1, 1], "Å", font=other)
    assert len(scene.compile().font_assets) == 2
    assert doc.font_assets == {DIGEST: FONT}
    with pytest.raises(TypeError):
        doc.font_assets[DIGEST] = b""
    raw = doc.model_dump_json()
    assert "snapshot-font" not in raw and str(tmp_path) not in raw and "copy.ttf" not in raw
    for dump in (doc.model_dump(exclude_none=True), json.loads(raw)):
        a, b, default = dump["labels"]
        assert a["font"] == b["font"] == DIGEST and "font" not in default
        assert "font_assets" not in dump
    restored = RenderDocument.model_validate_json(raw)
    assert not restored.font_assets
    assets = dict(doc.font_assets)
    attached = restored.with_font_assets(assets)
    assets.clear()
    assert not restored.font_assets and attached.font_assets == doc.font_assets
    assert RenderJob.document(attached, file_name="scene.json").font_assets == doc.font_assets


def test_missing_or_invalid_font_bytes_fail_before_browser(scene, monkeypatch):
    monkeypatch.setattr(render_client, "ensure_worker", pytest.fail)
    monkeypatch.setattr(render_engine, "discover_browser", pytest.fail)
    raw = scene.compile().model_dump_json().encode()
    doc = RenderDocument.model_validate_json(raw)
    for no_daemon in (True, False):
        with pytest.raises(ValueError, match="Missing font asset"):
            render_client.render_document(doc, no_daemon=no_daemon)
    with RenderSession() as session, pytest.raises(ValueError, match="Missing font asset"):
        session.render_document(raw)
    with pytest.raises(ValueError, match="Missing font asset"):
        RenderJob.document(doc, file_name="scene.json")
    with pytest.raises(ValueError, match="SHA-256 mismatch"):
        doc.with_font_assets({DIGEST: b"OTTOdifferent"})
    with pytest.raises(ValueError, match="Unreferenced"):
        doc.with_font_assets({DIGEST: FONT, "a" * 64: FONT})
    with pytest.raises(ValueError, match="bytes"):
        doc.with_font_assets({DIGEST: bytearray(FONT)})


@pytest.mark.parametrize("data", [b"", b"\x89PNG\r\n", b"<!DOCTYPE html>", b"text", b"wOFF"])
def test_bad_font_files(tmp_path, data):
    scene = pl.Scene()
    path = tmp_path / "bad.ttf"
    with pytest.raises(FileNotFoundError):
        scene.labels([0, 0, 0], "A", font=path)
    with pytest.raises(ValueError, match="directory"):
        scene.labels([0, 0, 0], "A", font=tmp_path)
    path.write_bytes(data)
    with pytest.raises(ValueError, match="font"):
        scene.labels([0, 0, 0], "A", font=path)
    assert not scene.compile().labels


def test_collection_and_size_limits(tmp_path, monkeypatch):
    scene = pl.Scene()
    path = tmp_path / "collection.otc"
    path.write_bytes(b"ttcf123")
    with pytest.raises(ValueError) as exc:
        scene.labels([0, 0, 0], "A", font=path)
    assert str(exc.value) == (
        "Font collections (.ttc/.otc) are unsupported. "
        "Export the desired face as a standalone .ttf or .otf file."
    )
    assert _fonts.MAX_TOTAL_FONT_BYTES == _fonts.MAX_FONT_BYTES == 32 * 1024 * 1024
    monkeypatch.setattr(_fonts, "MAX_FONT_BYTES", 8)
    monkeypatch.setattr(_fonts, "MAX_TOTAL_FONT_BYTES", 12)
    path.write_bytes(b"true12345")
    with pytest.raises(ValueError, match="32 MiB"):
        scene.labels([0, 0, 0], "A", font=path)
    path.write_bytes(b"true1234")
    for _ in range(2):
        scene.labels([0, 0, 0], "A", font=path)
    path.write_bytes(b"OTTO1")
    with pytest.raises(ValueError, match="Total"):
        scene.labels([0, 0, 0], "A", font=path)
    doc = scene.compile()
    assert len(doc.labels) == 2 and len(doc.font_assets) == 1


def test_font_count_and_atomic_batch(tmp_path):
    scene = pl.Scene()
    path = tmp_path / "face.ttf"
    for i in range(16):
        path.write_bytes(b"true" + bytes([i]))
        scene.labels([0, 0, 0], "A", font=path)
    scene.labels([0, 0, 0], "B", font=path)
    path.write_bytes(b"OTTOextra")
    with pytest.raises(ValueError, match="16 custom fonts"):
        scene.labels([0, 0, 0], "A", font=path)
    doc = scene.compile()
    assert len(doc.font_assets) == 16 and len(doc.labels) == 17
    payload = doc.model_dump()
    payload["labels"][-1]["font"] = "f" * 64
    with pytest.raises(ValueError, match="16 custom fonts"):
        RenderDocument.model_validate(payload)
    empty = pl.Scene()
    with pytest.raises(ValueError):
        empty.labels([[0, 0, 0], [1, 1, 1]], ["A", ""], font=path)
    assert not empty.compile().labels and not empty.compile().font_assets


@pytest.mark.parametrize("reuse", [True, False])
def test_sdk_font_job(scene, projection, monkeypatch, reuse):
    def run(job, *args):
        assert job.font_assets == {DIGEST: FONT}
        assert b"snapshot-font" not in job.payload
        assert json.loads(job.payload)["document"]["labels"][0]["font"] == DIGEST
        meta = dict(
            kind="document",
            projection=projection,
            fileName="a.png",
            mimeType="image/png",
            width=250,
            height=200,
            warnings=[],
            webglRenderer=None,
        )
        png = b"\x89PNG\r\n\x1a\n"
        return job.validate_result(png, "image/png", json.dumps(meta).encode()), "gpu"

    if reuse:
        with pl.Session() as session:
            monkeypatch.setattr(session._session, "render_job", run)
            result = session.render(scene, size=(250, 200))
    else:
        monkeypatch.setattr(render_engine, "run_browser", run)
        result = scene.render(browser=Path(sys.executable), no_daemon=True, size=(250, 200))
    assert result.data.startswith(b"\x89PNG")


@pytest.mark.anyio
@pytest.mark.parametrize("worker", [True, False])
async def test_font_route_authorization_and_lifetime(scene, worker, monkeypatch):
    job = RenderJob.document(scene.compile(), file_name="scene.json")
    headers = {TOKEN: job.token}
    if worker:
        session = RenderSession()
        monkeypatch.setattr(session, "active_job", lambda: job)
        app = create_app(render_session=session)
        root = f"/api/render-worker/jobs/{job.token}/fonts/"
        headers[SESSION] = session.token
    else:
        app = create_app(render_job=job)
        root = "/api/render-job/fonts/"
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as http:
        for key in headers:
            for bad in ({**headers, key: "wrong"}, {k: v for k, v in headers.items() if k != key}):
                response = await http.get(root + DIGEST, headers=bad)
                assert response.status_code == 403
                assert response.headers["cache-control"] == "no-store"
        for invalid in (DIGEST.upper(), DIGEST[:12], "z" * 64, "a" * 64, "face.ttf"):
            assert (await http.get(root + invalid, headers=headers)).status_code == 404
        response = await http.get(root + DIGEST, headers=headers)
        assert response.status_code == 200 and response.content == FONT
        assert response.headers["cache-control"] == "no-store"
        assert response.headers["content-type"] == "application/octet-stream"
        if worker:
            other = RenderJob.document(pl.Scene().compile(), file_name="other.json")
            monkeypatch.setattr(session, "active_job", lambda: other)
            assert (await http.get(root + DIGEST, headers=headers)).status_code == 409
            url = root.replace(job.token, other.token) + DIGEST
            assert (await http.get(url, headers={**headers, TOKEN: other.token})).status_code == 404
            session.close()
            assert (await http.get(root + DIGEST, headers=headers)).status_code == 410
        else:
            job.cancel()
            assert (await http.get(root + DIGEST, headers=headers)).status_code == 409


def test_label_font_rejects_explicit_null(scene):
    raw = scene.compile().model_dump()
    raw["labels"][0]["font"] = None
    with pytest.raises(ValidationError):
        pl.RenderDocument.model_validate(raw)


def test_worker_decode_raw_preserves_original_bytes_near_limit():
    base = pl.Scene().compile().model_dump()
    # Keep raw JSON under 16 MiB even though model_dump_json() expands integers to floats.
    base["spheres"] = [
        {"center": [i, 0, 0], "radius": 1, "color": "#112233", "opacity": 1}
        for i in range(95_000)
    ]
    raw = json.dumps(base, separators=(",", ":")).encode()
    assert len(raw) <= 16 * 1024 * 1024
    req = DocumentWorkerRequest(
        kind="document", filename="big.json", timeout=30, documentSize=len(raw), fonts=[]
    )
    decoded_raw, doc = req.decode_raw(raw)
    assert decoded_raw == raw
    job = RenderJob.document(doc, file_name="big.json", raw_document=decoded_raw)
    assert decoded_raw in job.payload
