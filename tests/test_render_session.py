from __future__ import annotations

import json
import socket
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Event
from unittest.mock import Mock
from urllib.parse import urlsplit

import httpx
import pytest

import pretty_lattice.render_engine as engine
from pretty_lattice.server import routes
from pretty_lattice.server.app import create_app
from pretty_lattice.server.render_cache import RenderCache
from pretty_lattice.server.render_job import RenderError, RenderJob
from pretty_lattice.server.render_session import RenderSession, SessionState
from pretty_lattice.structures import readers, scene_builder
from pretty_lattice.structures.preview_limits import PreviewLimits
from pretty_lattice.structures.scene_builder import SceneBuildOptions

SESSION = "x-pretty-lattice-session-token"
TOKEN = "x-pretty-lattice-render-token"
WORKER = "/api/render-worker"
NEXT = f"{WORKER}/next-job"
PNG = b"\x89PNG\r\n\x1a\n"
META = json.dumps(
    dict(
        fileName="a.png",
        mimeType="image/png",
        width=128,
        height=128,
        warnings=[],
        webglRenderer=None,
    )
).encode()
FILES = {"file": ("a.png", PNG, "image/png"), "meta": (None, META)}
WEBGL = dict(stage="render", message="GPU failed", code="webgl2-context-creation-failed")


def make_job():
    return RenderJob.create(
        file_name="a.cif", source_sha256="0" * 64, scene={}, spec={"version": 1}
    )


@pytest.fixture
def builders(monkeypatch):
    parse = Mock(return_value=object())
    build = Mock(return_value={"a": "1234"})
    monkeypatch.setattr(readers, "read_structure_bytes", parse)
    monkeypatch.setattr(scene_builder, "build_scene_spec", build)
    return parse, build


def test_lrus_hit_refresh_and_evict_by_count(builders):
    parse, build = builders
    cache = RenderCache()

    def scene(file, payload=b"1"):
        return cache.scene(payload, file, SceneBuildOptions())

    for name in ("a@b.cif", "b", "c", "d"):
        scene(name)
    scene(r"dir\A_B.CIF")
    assert parse.call_count == build.call_count == 4
    scene("e")
    scene("a_b.cif")
    assert parse.call_count == build.call_count == 5
    scene("b")
    scene("b", b"2")
    assert parse.call_count == build.call_count == 7


def test_cached_scene_wire_payload_matches_one_shot(builders):
    _, build = builders
    build.return_value = {"atoms": [{"id": 'Å"0'}], "warnings": [{"code": "x", "message": "y"}]}
    cache = RenderCache()
    args = (b"1", "a.cif", SceneBuildOptions())
    snapshot = cache.scene(*args)
    assert cache.scene(*args) is snapshot
    options = dict(
        file_name="a.cif",
        source_sha256=snapshot.source_sha256,
        spec={"version": 1, "camera": {"view": [1, 1, 0]}, "export": {"sizing": "fit"}},
        strict=True,
        zip_output=True,
        include_resolved_spec=True,
    )
    cached = RenderJob.create(scene=snapshot, **options)
    single = RenderJob.create(scene=build.return_value, **options)
    assert json.loads(cached.payload) == json.loads(single.payload)
    assert snapshot.warnings == build.return_value["warnings"]


def test_scene_lru_accounts_for_bytes_and_skips_oversized_entries(builders):
    parse, build = builders
    cache = RenderCache(max_bytes=24, max_scene_bytes=12)
    for name in ("a", "b", "a", "c", "a", "b"):
        cache.scene(b"1", name, SceneBuildOptions())
    assert parse.call_count == 3 and build.call_count == 4
    build.return_value = {"a": "12345"}
    for name in ("d", "d", "b", "a"):
        cache.scene(b"1", name, SceneBuildOptions())
    assert parse.call_count == 4 and build.call_count == 6


def test_scene_key_covers_all_build_options_and_canonicalizes_cutoffs(builders):
    parse, build = builders
    cache = RenderCache()

    def scene(**options):
        cache.scene(b"1", "a", SceneBuildOptions(**options))

    scene()
    scene(limits=PreviewLimits())
    assert build.call_count == 1
    scene(bond_algorithm="minimum-distance")
    scene(connectivity="always")
    scene(include_polyhedra=False)
    scene(symprec=0.1)
    scene(limits=None)
    scene(limits=PreviewLimits(max_scene_atoms=1))
    cutoffs = {"A": {"min": 0, "max": 1}, "B": {"min": 2, "max": 3}}
    scene(bond_cutoff_overrides=cutoffs)
    scene(bond_cutoff_overrides=dict(reversed(cutoffs.items())))
    assert build.call_count == 8
    cutoffs["B"]["min"] = 1
    scene(bond_cutoff_overrides=cutoffs)
    cutoffs["A"]["max"] = 2
    scene(bond_cutoff_overrides=cutoffs)
    assert build.call_count == 10 and parse.call_count == 1


def test_failed_parses_and_builds_are_retried(builders):
    parse, build = builders
    parse.side_effect = [ValueError("parse"), object()]
    build.side_effect = [ValueError("build"), {"x": float("nan")}, {}]
    cache = RenderCache()
    args = (b"1", "a", SceneBuildOptions())
    for message in ("parse", "build", "JSON"):
        with pytest.raises(ValueError, match=message):
            cache.scene(*args)
    assert cache.scene(*args).payload == cache.scene(*args).payload == b"{}"
    assert parse.call_count == 2 and build.call_count == 3


@pytest.mark.anyio
async def test_worker_exclusive_routes_auth_heartbeat_and_shutdown(monkeypatch):
    def client(app):
        return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")

    monkeypatch.setattr("pretty_lattice.server.app.start_structure_preview_prewarm", pytest.fail)
    session = RenderSession()
    session.heartbeat = 0.01
    app = create_app(render_session=session)
    async with (
        app.router.lifespan_context(app),
        client(create_app(prewarm_structure_stack=False)) as gui,
        client(create_app(render_job=make_job())) as single,
        client(app) as worker,
    ):
        for method, url in [
            ("GET", NEXT),
            ("POST", f"{WORKER}/jobs/t/result"),
            ("POST", f"{WORKER}/jobs/t/error"),
        ]:
            for other in (gui, single):
                assert (await other.request(method, url)).status_code == 404
            for headers in ({}, {SESSION: "wrong"}):
                response = await worker.request(method, url, headers=headers)
                assert response.status_code == 403
                assert response.headers["cache-control"] == "no-store"
        assert (await worker.post("/api/structure-preview", content=b"a")).status_code == 404
        assert (await worker.get("/api/render-job")).status_code == 404
        headers = {SESSION: session.token}
        response = await worker.get(NEXT, headers=headers)
        assert response.status_code == 204 and not response.content
        assert response.headers["cache-control"] == "no-store"
        session.close()
        assert (await worker.get(NEXT, headers=headers)).status_code == 410


@pytest.fixture
def chrome(tmp_path, monkeypatch):
    (tmp_path / "assets").mkdir()
    (tmp_path / "index.html").write_text("ready")
    monkeypatch.setattr(engine, "resolve_static_root", lambda: tmp_path)
    monkeypatch.setattr(engine, "discover_browser", lambda path: Path("chrome"))
    launches = []
    ready = Event()

    def launch(browser, profile, backend, url, verbose):
        process = Mock(profile=Path(profile), backend=backend, url=url, stopped=False)
        process.poll.return_value = None
        assert process.profile.is_dir()
        launches.append(process)
        ready.set()
        return engine._Browser(process, None)

    def stop(browser):
        process = browser.process
        assert not process.stopped
        process.stopped = True

    monkeypatch.setattr(engine, "_launch_browser", launch)
    monkeypatch.setattr(engine, "_stop_browser", stop)
    yield launches, ready
    for process in launches:
        assert process.stopped and not process.profile.exists()


def test_real_worker_server_serial_jobs_and_dual_token_uploads(chrome, monkeypatch):
    launches, ready = chrome
    with ThreadPoolExecutor(2) as pool, RenderSession(timeout=5) as session:
        assert session.state == SessionState.STARTING
        session.heartbeat = 0.05
        first, second = make_job(), make_job()
        future = pool.submit(session.render_job, first)
        assert ready.wait(3)
        url = urlsplit(launches[0].url)
        assert url.hostname == "127.0.0.1" and url.path == "/render"
        assert url.fragment == f"session={session.token}"
        with httpx.Client(
            base_url=f"http://{url.netloc}", headers={SESSION: session.token}, trust_env=False
        ) as client:
            assert client.get("/render").text == "ready"
            first_url = f"{WORKER}/jobs/{first.token}"
            auth = {TOKEN: first.token}
            assert client.post(first_url + "/error", headers=auth).status_code == 409
            response = client.get(NEXT)
            assert response.headers["cache-control"] == "no-store"
            assert response.json() == {"jobToken": first.token, "job": json.loads(first.payload)}
            assert session.state == SessionState.BUSY
            following = pool.submit(session.render_job, second)
            assert client.get(NEXT).status_code == 204
            for route in ("/result", "/error"):
                for headers in ({}, {TOKEN: "bad"}, {**auth, SESSION: "bad"}):
                    assert client.post(first_url + route, headers=headers).status_code == 403
                stale = f"{WORKER}/jobs/stale{route}"
                assert client.post(stale, headers={TOKEN: "stale"}).status_code == 409
            result_url = first_url + "/result"
            assert client.post(result_url, headers=auth, content=b"invalid").status_code == 400
            with monkeypatch.context() as patch:
                patch.setattr(routes, "MAX_RENDER_BYTES", 4)
                assert client.post(result_url, headers=auth, files=FILES).status_code == 413
            assert client.post(result_url, headers=auth, files=FILES).status_code == 204
            assert future.result()[0].data == PNG
            assert client.get(NEXT).json()["jobToken"] == second.token
            assert client.post(result_url, headers=auth, files=FILES).status_code == 409
            assert client.post(first_url + "/error", headers=auth, json=WEBGL).status_code == 409
            result_url = f"{WORKER}/jobs/{second.token}/result"
            response = client.post(result_url, headers={TOKEN: second.token}, files=FILES)
            assert response.status_code == 204 and following.result()[0].data == PNG
            assert session.state == SessionState.READY
            assert len(launches) == 1
    assert session.state == SessionState.STOPPED
    session.close()
    with pytest.raises(RuntimeError, match="closed"):
        session.render_job(make_job())
    with pytest.raises(OSError):
        socket.create_connection((url.hostname, url.port), timeout=0.2)


def test_worker_error_validation_and_recovery(chrome):
    launches, ready = chrome
    with ThreadPoolExecutor(1) as pool, RenderSession(backend="gpu", timeout=5) as session:
        job = make_job()
        future = pool.submit(session.render_job, job)
        assert ready.wait(3)
        with httpx.Client(
            base_url=launches[0].url.partition("/render")[0],
            headers={SESSION: session.token, TOKEN: job.token},
            trust_env=False,
        ) as client:
            assert client.get(NEXT).status_code == 200
            url = f"{WORKER}/jobs/{job.token}/error"
            assert client.post(url, json={"stage": "invalid"}).status_code == 400
            assert client.post(url, json=WEBGL).status_code == 204
            assert client.post(url, json=WEBGL).status_code == 409
        with pytest.raises(RuntimeError, match="GPU failed"):
            future.result()
        assert launches[0].stopped
        assert render_successfully(pool, session)[1] == "gpu"
        assert len(launches) == 2


def render_successfully(pool, session):
    future = pool.submit(session.render_job, make_job())
    job = session.next_job()
    assert job.submit(job.validate_result(PNG, "image/png", META))
    return future.result()


def test_idle_exit_restarts_chrome_preserving_both_caches(chrome, builders):
    launches, ready = chrome
    parse, build = builders
    with ThreadPoolExecutor(1) as pool, RenderSession(timeout=5) as session:
        for spec in (
            {"version": 1},
            {"version": 1},
            {"version": 1, "bonding": {"algorithm": "minimum-distance"}},
        ):
            future = pool.submit(session.render_bytes, b"data", filename="a.cif", spec=spec)
            assert ready.wait(3)
            job = session.next_job()
            job.submit(job.validate_result(PNG, "image/png", META))
            assert future.result().result.data == PNG
            if len(launches) == 1:
                ready.clear()
                launches[0].poll.return_value = 1
        assert len(launches) == 2 and launches[0].stopped
        assert launches[0].url == launches[1].url
        assert parse.call_count == 1 and build.call_count == 2


@pytest.mark.parametrize("failure", ["exit", "timeout", "close"])
def test_busy_session_recycles_or_closes(chrome, failure):
    launches, _ = chrome
    with ThreadPoolExecutor(1) as pool, RenderSession(timeout=5) as session:
        render_successfully(pool, session)
        if failure == "timeout":
            session.timeout = 0.25
        future = pool.submit(session.render_job, make_job())
        job = session.next_job()
        if failure == "exit":
            launches[0].poll.return_value = 7
        elif failure == "close":
            session.close()
        with pytest.raises(TimeoutError if failure == "timeout" else RuntimeError):
            future.result(timeout=2)
        assert job.done() and launches[0].stopped
        if failure != "close":
            session.timeout = 5
            assert render_successfully(pool, session)[0].data == PNG
            assert len(launches) == 2


@pytest.mark.parametrize("retry_fails", [True, False])
def test_auto_keeps_only_successful_fallback(chrome, retry_fails):
    launches, ready = chrome
    with ThreadPoolExecutor(1) as pool, RenderSession(timeout=5) as session:
        original = make_job()
        future = pool.submit(session.render_job, original)
        assert session.next_job() is original
        ready.clear()
        assert original.submit(RenderError(**WEBGL))
        assert ready.wait(3)
        retry = session.next_job()
        assert retry.payload == original.payload and retry.token != original.token
        if retry_fails:
            retry.submit(RenderError(**WEBGL))
            with pytest.raises(RuntimeError, match="GPU failed"):
                future.result(timeout=2)
            assert launches[1].stopped
            assert render_successfully(pool, session)[1] == "gpu"
            assert [p.backend for p in launches] == ["gpu", "software", "gpu"]
            return

        retry.submit(retry.validate_result(PNG, "image/png", META))
        for result, backend in (future.result(), render_successfully(pool, session)):
            assert backend == "software"
            (warning,) = result.meta.warnings
            assert warning.model_dump() == {
                "code": "webgl2-gpu-fallback-to-software",
                "path": "",
                "message": (
                    "WebGL2 GPU initialization failed; rendered with SwiftShader software backend."
                ),
            }
        assert [p.backend for p in launches] == ["gpu", "software"]
        assert launches[0].stopped and not launches[1].stopped
        launches[1].poll.return_value = 7
        ready.clear()
        recovered = pool.submit(session.render_job, make_job())
        assert ready.wait(3)
        job = session.next_job()
        job.submit(job.validate_result(PNG, "image/png", META))
        assert recovered.result()[1] == "software"
        assert launches[1].stopped and len(launches) == 3
        assert launches[2].backend == "software"


@pytest.mark.parametrize(
    "fmt, mime, data", [("png", "image/png", PNG), ("pdf", "application/pdf", b"%PDF-1")]
)
def test_document_job_contract(document, projection, fmt, mime, data):
    document["export"]["format"] = fmt
    raw = json.dumps(document, indent=2).encode()
    job = RenderJob.from_document(file_name='a"b', document_bytes=raw, output_format=fmt)
    assert raw in job.payload
    assert json.loads(job.payload) == dict(fileName='a"b', kind="document", document=document)

    def submit(binary=data, content_type=mime, **changes):
        meta = {
            **json.loads(META),
            "mimeType": mime,
            "kind": "document",
            "projection": projection,
            "width": 250,
            "height": 200,
            **changes,
        }
        return job.validate_result(binary, content_type, json.dumps(meta).encode())

    for change in [
        dict(projection=None),
        dict(projection={**projection, "right": [-1, 0, 0]}),
        dict(projection={**projection, "widthPx": 251}),
        dict(width=251),
        dict(height=201),
        dict(kind="crystal"),
        dict(resolvedSpec={"version": 1}),
        dict(binary=b"bad"),
        dict(mimeType="text/plain"),
        dict(content_type="text/plain"),
    ]:
        with pytest.raises(ValueError):
            submit(**change)
    assert submit().meta.projection.widthPx == 250


def test_mixed_session_one_browser_and_separate_payloads(chrome, builders, document, projection):
    launches, ready = chrome
    with ThreadPoolExecutor(1) as pool, RenderSession(timeout=5) as session:
        for kind in ("crystal", "document", "crystal"):
            if kind == "crystal":
                future = pool.submit(
                    session.render_bytes, b"cif", filename="a.cif", spec={"version": 1}
                )
            else:
                future = pool.submit(session.render_document, json.dumps(document).encode())
            assert ready.wait(3)
            with httpx.Client(
                base_url=launches[0].url.partition("/render")[0],
                headers={SESSION: session.token},
                trust_env=False,
            ) as http:
                envelope = http.get(NEXT).json()
                job, token = envelope["job"], envelope["jobToken"]
                assert job["kind"] == kind
                files = FILES
                if kind == "document":
                    assert set(job) == {"kind", "fileName", "document"}
                    meta = dict(
                        json.loads(META), kind=kind, width=250, height=200, projection=projection
                    )
                    files = {**FILES, "meta": (None, json.dumps(meta))}
                else:
                    assert "document" not in job and job["scene"] == {"a": "1234"}
                url = f"{WORKER}/jobs/{token}/result"
                assert http.post(url, headers={TOKEN: token}, files=files).status_code == 204
                assert future.result().result.meta.kind == kind
    assert len(launches) == 1 and builders[0].call_count == builders[1].call_count == 1
