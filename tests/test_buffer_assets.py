import hashlib
import json
import pickle
from copy import deepcopy

import httpx
import numpy as np
import pytest

import pretty_lattice as pl
from pretty_lattice import render_client, render_engine
from pretty_lattice.render_protocol import (
    MAX_BUFFER_BYTES,
    MAX_DOCUMENT_PAYLOAD_BYTES,
    PROTOCOL_VERSION,
    DocumentWorkerRequest,
)
from pretty_lattice.server.app import create_app
from pretty_lattice.server.render_job import RenderJob
from pretty_lattice.server.render_session import RenderSession

TOKEN = "x-pretty-lattice-render-token"
SESSION = "x-pretty-lattice-session-token"


@pytest.fixture
def scene():
    v = pl.Volume.from_array(np.indices((5, 6, 7))[1], cell=np.eye(3))
    s = pl.Scene()
    s.isosurface(v, level=2.5)
    s.slice(v, hkl=(0, 0, 1), resolution=(8, 8))
    return s


def test_default_omission_and_normals():
    s = pl.Scene()
    points = np.eye(3)
    s.mesh(points, [[0, 1, 2]])
    raw = s.compile().model_dump_json()
    for key in ("meshBuffers", "slices", "normals", "side", "flatShading"):
        assert f'"{key}"' not in raw
    assert pl.RenderDocument.model_validate_json(raw).model_dump_json() == raw
    s.mesh(points, [[0, 1, 2]], normals=points, side="front")
    s.polygon(points, side="front", flat_shading=True)
    _, mesh, polygon = s.compile().model_dump()["meshes"]
    assert mesh["normals"] == points.tolist() and mesh["side"] == "front"
    assert polygon["flatShading"] and polygon["side"] == "front"
    for changes in [
        dict(normals=points[:2]),
        dict(normals=points * 1e-13),
        dict(normals=points, flat_shading=True),
        dict(normals=points * np.nan),
    ]:
        with pytest.raises(ValueError):
            s.mesh(points, [[0, 1, 2]], **changes)


def test_contract_nulls_disjoint_ids_and_budgets(scene):
    scene.mesh(np.eye(3), [[0, 1, 2]])
    payload = scene.compile().model_dump()
    for component, keys in [
        (None, ["meshBuffers", "slices"]),
        ("meshes", ["normals", "flatShading", "side"]),
        ("meshBuffers", ["shading", "side", "flatShading"]),
        ("slices", ["filter"]),
    ]:
        for key in keys:
            data = deepcopy(payload)
            (data[component][0] if component else data)[key] = None
            with pytest.raises(ValueError):
                pl.RenderDocument.model_validate_json(json.dumps(data))
    for component, updates in [
        ("meshBuffers", {"triangleCount": 500000}),
        ("meshBuffers", {"vertexCount": 3.0}),
        ("slices", {"sha256": payload["meshBuffers"][0]["sha256"]}),
        ("slices", {"u": payload["slices"][0]["v"]}),
        ("slices", {"height": True}),
        ("slices", {"width": 4097}),
        ("slices", {"sha256": "A" * 64}),
    ]:
        data = deepcopy(payload)
        data[component][0].update(updates)
        with pytest.raises(ValueError):
            pl.RenderDocument.model_validate(data)


def test_assets_snapshot_pickle_and_sha(scene, monkeypatch):
    doc = scene.compile()
    for clone in (deepcopy(scene), pickle.loads(pickle.dumps(scene))):
        assert clone.compile() == doc
    for clone in (deepcopy(doc), pickle.loads(pickle.dumps(doc))):
        assert clone.buffer_assets == doc.buffer_assets
        clone.validate_buffer_assets()
    with pytest.raises(TypeError):
        doc.buffer_assets["bad"] = b""
    restored = pl.RenderDocument.model_validate_json(doc.model_dump_json())
    monkeypatch.setattr(render_client, "ensure_worker", pytest.fail)
    monkeypatch.setattr(render_engine, "discover_browser", pytest.fail)
    for daemon in (True, False):
        with pytest.raises(ValueError, match="Missing buffer"):
            render_client.render_document(restored, no_daemon=daemon)
    with RenderSession() as session, pytest.raises(ValueError, match="Missing buffer"):
        session.render_document(restored)
    assert restored.with_buffer_assets(doc.buffer_assets) == doc
    key = doc.slices[0].sha256
    for changes, error in [
        ({key: b"bad"}, "SHA-256"),
        ({"a" * 64: b"bad"}, "Unreferenced"),
        ({key: bytearray(doc.buffer_assets[key])}, "immutable"),
    ]:
        with pytest.raises(ValueError, match=error):
            restored.with_buffer_assets({**doc.buffer_assets, **changes})
    edited = doc.model_dump()
    edited["slices"][0]["width"] += 1
    with pytest.raises(ValueError, match="length"):
        pl.RenderDocument.model_validate(edited).with_buffer_assets(doc.buffer_assets)


@pytest.mark.parametrize(
    "error", ["length", "position", "normal", "zero", "short", "index", "repeated", "collinear"]
)
def test_invalid_binary_mesh(scene, error):
    doc = scene.compile()
    payload = doc.model_dump()
    assets = dict(doc.buffer_assets)
    m = payload["meshBuffers"][0]
    n = m["vertexCount"]
    buf = bytearray(assets.pop(m["sha256"]))
    p, g = np.frombuffer(buf, "<f4", 6 * n).reshape(2, n, 3)
    ix = np.frombuffer(buf, "<u4", offset=24 * n)
    if error == "position":
        p[0, 0] = np.inf
    elif error == "normal":
        g[0, 1] = np.nan
    elif error == "zero":
        g[0] = 0
    elif error == "short":
        g[0] = [0.0, 0.0, 1e-7]
    elif error == "index":
        ix[0] = n
    elif error == "repeated":
        ix[1] = ix[0]
    elif error == "collinear":
        p[ix[:3]] = [[0, 0, 0], [1, 0, 0], [2, 0, 0]]
    else:
        buf = buf[:-1]
    m["sha256"] = hashlib.sha256(buf).hexdigest()
    assets[m["sha256"]] = bytes(buf)
    with pytest.raises(ValueError):
        pl.RenderDocument.model_validate(payload).with_buffer_assets(assets)


def test_eager_buffer_size_and_conflict_validation(scene):
    payload = scene.compile().model_dump()
    mesh = dict(payload["meshBuffers"][0])
    # Oversized vertexCount rejected during JSON/model validation before asset attachment.
    for bad_verts in (1_398_102, 2**53):
        bad = {**payload, "meshBuffers": [{**mesh, "vertexCount": bad_verts, "triangleCount": 1}]}
        with pytest.raises(ValueError, match="32 MiB"):
            pl.RenderDocument.model_validate(bad)
    # Conflicting sizes for the same digest rejected eagerly.
    conflict = {
        **payload,
        "meshBuffers": [mesh, {**mesh, "vertexCount": mesh["vertexCount"] + 1}],
    }
    with pytest.raises(ValueError, match="Conflicting sizes"):
        pl.RenderDocument.model_validate(conflict)
    # Oversized slice dimensions (4096 * 4096 * 4 = 64 MiB > 32 MiB) rejected eagerly.
    big_slice = {
        **payload,
        "slices": [
            {
                "sha256": "b" * 64,
                "layout": "rgba8-srgb",
                "width": 4096,
                "height": 4096,
                "origin": [0.0, 0.0, 0.0],
                "u": [1.0, 0.0, 0.0],
                "v": [0.0, 1.0, 0.0],
                "opacity": 1.0,
            }
        ],
    }
    with pytest.raises(ValueError, match="32 MiB"):
        pl.RenderDocument.model_validate(big_slice)


def test_manifest_limits_and_exact_raw_bytes(scene):
    assert PROTOCOL_VERSION == 5 and MAX_DOCUMENT_PAYLOAD_BYTES == 64 * 1024**2
    doc = scene.compile()
    raw = doc.model_dump_json(indent=2).encode() + b"\n"
    entries = [dict(sha256=k, size=len(v)) for k, v in doc.buffer_assets.items()]
    params = dict(
        kind="document", filename="scene.json", timeout=4, documentSize=len(raw), fonts=[]
    )
    req = DocumentWorkerRequest(**params, buffers=entries)
    payload = raw + b"".join(doc.buffer_assets.values())
    assert req.payload_size == len(payload)
    original, decoded = req.decode_raw(payload)
    assert original == raw and decoded == doc
    job = RenderJob.document(decoded, file_name="scene.json", raw_document=original)
    assert raw in job.payload and job.buffer_assets == doc.buffer_assets
    for data in [payload[:-1], payload + b"x", payload[:-1] + b"x"]:
        with pytest.raises(ValueError):
            req.decode_raw(data)
    full = dict(sha256="a" * 64, size=MAX_BUFFER_BYTES)
    for buffers in [
        [full, full],
        [full, entries[0]],
        [dict(full, size=MAX_BUFFER_BYTES + 1)],
        [dict(full, size=True)],
        [dict(full, size=1, sha256=f"{i:064x}") for i in range(65)],
    ]:
        with pytest.raises(ValueError):
            DocumentWorkerRequest(**params, buffers=buffers)
    with pytest.raises(ValueError, match="64 MiB"):
        DocumentWorkerRequest(**(params | {"fonts": [dict(full, sha256="b" * 64)]}), buffers=[full])


@pytest.mark.anyio
@pytest.mark.parametrize("worker", [True, False])
async def test_buffer_routes(scene, worker, monkeypatch):
    job = RenderJob.document(scene.compile(), file_name="scene.json")
    headers = {TOKEN: job.token}
    if worker:
        session = RenderSession()
        monkeypatch.setattr(session, "active_job", lambda: job)
        app = create_app(render_session=session)
        prefix = f"/api/render-worker/jobs/{job.token}/buffers/"
        headers[SESSION] = session.token
    else:
        app = create_app(render_job=job)
        prefix = "/api/render-job/buffers/"
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as http:
        for digest, blob in job.buffer_assets.items():
            for field in headers:
                assert (
                    await http.get(prefix + digest, headers={**headers, field: "bad"})
                ).status_code == 403
            for wrong in [digest.upper(), digest[:12], "f" * 64]:
                assert (await http.get(prefix + wrong, headers=headers)).status_code == 404
            result = await http.get(prefix + digest, headers=headers)
            assert result.content == blob and result.status_code == 200
            assert result.headers["cache-control"] == "no-store"
            assert result.headers["content-type"] == "application/octet-stream"
        job.cancel()
        assert (await http.get(prefix + digest, headers=headers)).status_code == 409
        if worker:
            session.close()
            assert (await http.get(prefix + digest, headers=headers)).status_code == 410
