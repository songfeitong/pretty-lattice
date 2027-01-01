from __future__ import annotations

import asyncio
import hashlib
import json
import os
import subprocess
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import Mock

import httpx
import pytest
from starlette.exceptions import HTTPException
from starlette.requests import ClientDisconnect, Request
from typer.testing import CliRunner

from pretty_lattice import cli
from pretty_lattice import render_client as client
from pretty_lattice import render_runtime as runtime
from pretty_lattice import render_worker as worker
from pretty_lattice._fonts import MAX_FONT_BYTES
from pretty_lattice.render_protocol import (
    FRAME_HEADER,
    MAX_DOCUMENT_BYTES,
    MAX_ENVELOPE_BYTES,
    OUTPUT_TYPES,
    PROTOCOL_VERSION,
    RenderedFigure,
    RenderMeta,
    RenderResult,
    WorkerMeta,
    pack,
    unpack,
)
from pretty_lattice.structures.contract import MAX_STRUCTURE_UPLOAD_BYTES

RUNNER = CliRunner()
BROWSER = Path(sys.executable)
BASE = "/api/worker"
AUTH = {"Authorization": "Bearer test"}
PNG = OUTPUT_TYPES["png"][1] + b"image"
META = dict(
    fileName="a.png",
    mimeType="image/png",
    width=250,
    height=200,
    warnings=(),
    webglRenderer="test",
    resolvedSpec={"version": 1},
)
OPTIONS = dict(
    kind="crystal",
    filename="a.cif",
    spec={"version": 1, "export": {"format": "png"}},
    strict=False,
    zip_output=False,
    include_resolved_spec=False,
    timeout=15.0,
)


@pytest.fixture(autouse=True)
def private_runtime(tmp_path, monkeypatch):
    directory = tmp_path / "runtime"
    monkeypatch.setenv("PRETTY_LATTICE_RUNTIME_DIR", str(directory))
    monkeypatch.setenv(runtime.IDLE_ENV, "5")
    yield directory
    if directory.exists():
        runtime.workers(stop=True)


def eventually(predicate):
    deadline = time.monotonic() + 8
    while not predicate():
        assert time.monotonic() < deadline
        time.sleep(0.025)


def command(name):
    result = RUNNER.invoke(cli.app, ["worker", name, "--json"])
    assert result.exit_code == 0, result.output
    return json.loads(result.stdout)


def test_startup_race_and_cli_lifecycle(private_runtime, monkeypatch):
    assert "worker" in RUNNER.invoke(cli.app, ["--help"]).stdout
    assert command("status") == {"status": "stopped", "workers": []}
    monkeypatch.setenv("HTTP_PROXY", "http://127.0.0.1:1")
    monkeypatch.setenv("NO_PROXY", "")
    spawn = Mock(wraps=runtime._spawn)
    monkeypatch.setattr(runtime, "_spawn", spawn)
    barrier = threading.Barrier(3)

    def start(_):
        barrier.wait(timeout=5)
        return runtime.ensure_worker(BROWSER, "gpu")

    with ThreadPoolExecutor(3) as pool:
        first, second, third = pool.map(start, range(3))
    assert first == second == third
    assert spawn.call_count == 1
    [state] = private_runtime.glob("*.json")
    if os.name != "nt":
        assert private_runtime.stat().st_mode & 0o777 == 0o700
        assert state.stat().st_mode & 0o777 == 0o600
    assert runtime.health({**first, "cliToken": "wrong"}) is None
    status = command("status")
    assert status["status"] == "running" and first["cliToken"] not in str(status)
    [info] = status["workers"]
    assert info["pid"] == first["pid"] and info["port"] == first["port"]
    assert info["uptimeSeconds"] >= 0 and info["jobsServed"] == 0
    assert info["backend"] == "gpu" and info["browser"] == str(BROWSER)
    assert info["idleTimeoutSeconds"] == 5
    assert command("stop") == {"status": "stopped", "workers": [], "stopped": [first["pid"]]}
    assert not state.exists() and not runtime._alive(first["pid"])
    assert command("status")["status"] == "stopped"


def test_idle_shutdown_ignores_status_probes(private_runtime, monkeypatch):
    monkeypatch.setenv(runtime.IDLE_ENV, "0.5")
    state = runtime.ensure_worker(BROWSER, "auto")
    assert runtime.health(state)["idleTimeoutSeconds"] == 0.5
    eventually(lambda: not runtime.health(state))
    eventually(lambda: not runtime._alive(state["pid"]))
    assert not list(private_runtime.glob("*.json"))


def test_worker_fingerprint_normalizes_relative_interpreter_paths(monkeypatch):
    expected = runtime.fingerprint(BROWSER, "auto", 5.0)
    path = BROWSER.parent / ".." / BROWSER.parent.name / BROWSER.name
    monkeypatch.setattr(sys, "executable", str(path))
    assert runtime.fingerprint(BROWSER, "auto", 5.0) == expected
    monkeypatch.setattr(sys, "prefix", str(BROWSER.parent / "other-environment"))
    assert runtime.fingerprint(BROWSER, "auto", 5.0) != expected


def test_linux_fingerprint_tracks_display(monkeypatch):
    monkeypatch.setattr(sys, "platform", "linux")
    monkeypatch.delenv("DISPLAY", raising=False)
    monkeypatch.delenv("WAYLAND_DISPLAY", raising=False)
    headless = runtime.fingerprint(BROWSER, "auto", 5.0)
    monkeypatch.setenv("DISPLAY", "")
    monkeypatch.setenv("WAYLAND_DISPLAY", "")
    assert runtime.fingerprint(BROWSER, "auto", 5.0) == headless
    monkeypatch.setenv("DISPLAY", ":1")
    x11 = runtime.fingerprint(BROWSER, "auto", 5.0)
    monkeypatch.delenv("DISPLAY")
    monkeypatch.setenv("WAYLAND_DISPLAY", "wayland-0")
    wayland = runtime.fingerprint(BROWSER, "auto", 5.0)
    assert len({headless, x11, wayland}) == 3


def test_fingerprint_isolates_asset_browser_and_backend_changes(tmp_path, monkeypatch):
    browser = tmp_path / "chrome"
    browser.write_bytes(b"v1")
    browser.chmod(0o700)
    first = runtime.ensure_worker(browser, "auto")
    browser.write_bytes(b"new version")
    second = runtime.ensure_worker(browser, "auto")
    assert first["pid"] != second["pid"] and len(runtime.workers()) == 2
    assert runtime.fingerprint(browser, "gpu", 5.0) != second["fingerprint"]
    assets = tmp_path / "web"
    assets.mkdir()
    monkeypatch.setattr(runtime, "resolve_static_root", lambda: assets)
    asset = assets / "index.html"
    asset.write_text("one")
    before = runtime.fingerprint(browser, "auto", 5.0)
    asset.write_text("two-plus")
    assert before != runtime.fingerprint(browser, "auto", 5.0)


def test_generation_cleanup_cannot_remove_successor():
    path = runtime.runtime_dir() / "key.json"
    path.write_text(
        json.dumps(
            dict(
                version=PROTOCOL_VERSION,
                fingerprint="key",
                pid=1,
                port=2,
                generation="new",
                cliToken="token",
            )
        )
    )
    runtime.remove_state(path, "old")
    assert path.exists()
    runtime.remove_state(path, "new")
    assert not path.exists()


@pytest.mark.skipif(os.name == "nt", reason="POSIX permissions")
def test_refuse_public_or_symlink_runtime(private_runtime, tmp_path):
    private_runtime.mkdir()
    private_runtime.chmod(0o755)
    with pytest.raises(ValueError, match="private"):
        runtime.runtime_dir()
    private_runtime.rmdir()
    private_runtime.symlink_to(tmp_path)
    with pytest.raises(ValueError, match="private"):
        runtime.runtime_dir()
    private_runtime.unlink()


def message(data=b"cif", **changes):
    return pack(json.dumps({**OPTIONS, **changes}).encode(), data)


def control(render):
    session = Mock(render_bytes=render, token="session")
    return worker.Worker(session, {"cliToken": "test", "idleTimeoutSeconds": 0.5})


def figure():
    return RenderedFigure(RenderResult(PNG, RenderMeta(**META)), "gpu", "png", [])


@pytest.mark.anyio
async def test_control_auth_paths_and_size():
    daemon = control(pytest.fail)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=daemon.app()), base_url="http://test"
    ) as http:
        for path in ("health", "render", "shutdown"):
            for token in ("", "Bearer wrong", "Bearer session"):
                method = "GET" if path == "health" else "POST"
                result = await http.request(
                    method, f"{BASE}/{path}", headers={"Authorization": token}
                )
                assert result.status_code == 403
        assert (await http.get("/api/render-worker/next-job", headers=AUTH)).status_code == 404

        async def post(body):
            return await http.post(f"{BASE}/render", content=body, headers=AUTH)

        for body in (
            b'{"file":"/etc/passwd"}',
            message(output="/some/file"),
            message(path="secret"),
            message(filename="../file"),
            message(filename=r"C:\file"),
            message(filename=".."),
            message(spec={"version": 1, "unknown": 1}),
            message(spec={}),
            message(spec={"version": 1, "camera": {"state": {}, "roll": 0}}),
            message(fit=False),
            message(timeout=0),
            message(strict=1),
        ):
            assert (await post(body)).status_code == 400
        assert (await post(message(b"x" * (MAX_STRUCTURE_UPLOAD_BYTES + 1)))).status_code == 413
        huge = FRAME_HEADER + MAX_ENVELOPE_BYTES + worker.MAX_DOCUMENT_PAYLOAD_BYTES + 1
        result = await http.post(f"{BASE}/render", headers={**AUTH, "Content-Length": str(huge)})
        assert result.status_code == 413
        assert not daemon.draining and daemon.pending == 0


async def wait_until(predicate):
    async with asyncio.timeout(3):
        while not predicate():
            await asyncio.sleep(0.005)


@pytest.mark.anyio
async def test_fifo_busy_and_graceful_drain(monkeypatch):
    monkeypatch.setattr(worker, "MAX_QUEUED", 2)
    gate = threading.Event()
    calls = []

    def render(payload, **kwargs):
        calls.append(payload)
        assert gate.wait(5)
        return figure()

    daemon = control(render)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=daemon.app()), base_url="http://test", headers=AUTH
    ) as http:
        jobs = []
        try:
            for index in range(3):
                jobs.append(
                    asyncio.create_task(
                        http.post(f"{BASE}/render", content=message(str(index).encode()))
                    )
                )
                await wait_until(lambda index=index: daemon.pending == index + 1)
            await wait_until(lambda: bool(calls))
            daemon.last_used -= 10
            assert not daemon.should_exit()
            busy = await http.post(f"{BASE}/render", content=message())
            assert busy.status_code == 503 and "worker-busy" in busy.text
            assert calls == [b"0"]
            assert (await http.post(f"{BASE}/shutdown")).status_code == 200
            assert not daemon.should_exit()
        finally:
            gate.set()
        for job in jobs:
            result = await job
            assert result.status_code == 200 and unpack(result.content)[1] == PNG
        assert [b"0", b"1", b"2"] == calls
        assert daemon.should_exit() and daemon.served == 3 and daemon.pending == 0
        assert (await http.post(f"{BASE}/render", content=message())).status_code == 503


@pytest.mark.anyio
async def test_disconnect_cancels_queued_and_active_jobs():
    calls = []

    def render(payload, *, cancelled, **kwargs):
        calls.append(payload)
        if payload == b"active":
            assert cancelled.wait(5)
            raise RuntimeError("cancelled")
        return figure()

    daemon = control(render)

    def send(data):
        events = asyncio.Queue()
        events.put_nowait({"type": "http.request", "body": message(data)})
        request = Request({"type": "http", "headers": []}, receive=events.get)
        return asyncio.create_task(daemon.render(request)), events

    active, first = send(b"active")
    await wait_until(lambda: bool(calls))
    queued, second = send(b"queued")
    await wait_until(lambda: daemon.pending == 2)
    second.put_nowait({"type": "http.disconnect"})
    assert (await queued).status_code == 499
    first.put_nowait({"type": "http.disconnect"})
    assert (await active).status_code == 499
    following, _ = send(b"following")
    assert (await following).status_code == 200
    assert calls == [b"active", b"following"] and daemon.pending == 0


def test_client_import_stays_lightweight():
    subprocess.run(
        [
            sys.executable,
            "-c",
            """
import sys
from pretty_lattice import cli, render_client
assert not set(sys.modules).intersection({
    "fastapi", "uvicorn", "pymatgen", "numpy", "scipy", "pretty_lattice.render_engine"
})
""",
        ],
        check=True,
    )


def test_client_files_and_transport(tmp_path, monkeypatch):
    source, base, output, recipe = [
        tmp_path / name for name in ("a.cif", "in.json", "out.png", "out.json")
    ]
    source.write_bytes(b"structure")
    base.write_text('{"version":1,"camera":{"view":[1,1,1]},"export":{"sizing":"fit"}}')
    output.write_bytes(b"previous")
    recipe.write_bytes(b"previous")
    monkeypatch.setattr(client, "ensure_worker", lambda *args: {"pid": 123})
    meta = WorkerMeta(**META, backend="gpu", sceneWarnings=[])
    response = pack(meta.model_dump_json().encode(), PNG)

    def exchange(state, action, body, **kwargs):
        assert action == "render"
        raw, data = unpack(body)
        assert data == b"structure" and str(tmp_path) not in raw.decode()
        options = json.loads(raw)
        assert options["kind"] == "crystal"
        assert options["filename"] == source.name
        assert "fit" not in options
        assert options["spec"]["export"]["sizing"] == "fixed"
        assert options["include_resolved_spec"] and options["strict"]
        assert options["spec"]["camera"] == {"view": [1, 1, 1], "rollDegrees": 30}
        return response

    monkeypatch.setattr(client, "request", exchange)
    args = [
        "render",
        str(source),
        "--browser",
        str(BROWSER),
        "-o",
        str(output),
        "--spec",
        str(base),
        "--write-spec",
        str(recipe),
        "--strict",
        "--no-fit",
        "--roll",
        "30",
        "--json",
    ]
    for change in (
        {"mimeType": "image/jpeg"},
        {"height": None},
        {"width": -1},
        {"resolvedSpec": None},
        {},
    ):
        raw = meta.model_copy(update=change).model_dump_json().encode()
        response = pack(raw, PNG if change else b"bad")
        result = RUNNER.invoke(cli.app, args)
        assert result.exit_code == 1 and result.stdout == ""
        assert recipe.read_bytes() == output.read_bytes() == b"previous"
    response = pack(meta.model_dump_json().encode(), PNG)
    result = RUNNER.invoke(cli.app, args)
    assert result.exit_code == 0, result.output
    assert json.loads(result.stdout)["backend"] == "gpu"
    assert output.read_bytes() == PNG and json.loads(recipe.read_text()) == {"version": 1}


def test_no_daemon_bypasses_worker(tmp_path, monkeypatch):
    from pretty_lattice import render_engine

    monkeypatch.setattr(client, "ensure_worker", pytest.fail)
    render = Mock(return_value={"warnings": [], "backend": "gpu", "elapsedMs": 1})
    monkeypatch.setattr(render_engine, "render_file", render)
    result = RUNNER.invoke(cli.app, ["render", "--no-daemon", "file.cif", "-o", "a.png"])
    assert result.exit_code == 0 and render.call_count == 1


@pytest.mark.parametrize("failure", [ConnectionRefusedError, runtime.WorkerStopping, RuntimeError])
def test_only_retry_unaccepted_jobs(tmp_path, monkeypatch, failure):
    startup = Mock(return_value={"pid": 123})
    monkeypatch.setattr(client, "ensure_worker", startup)
    response = pack(
        WorkerMeta(**META, backend="gpu", sceneWarnings=[]).model_dump_json().encode(), PNG
    )
    submit = Mock(side_effect=[failure("worker error"), response])
    monkeypatch.setattr(client, "request", submit)
    output = tmp_path / "out.png"

    def render():
        client.render_file(Path(__file__), output, overrides={}, browser=BROWSER)

    if failure is RuntimeError:
        with pytest.raises(RuntimeError, match="worker error"):
            render()
        assert submit.call_count == 1 and not output.exists()
    else:
        render()
        assert startup.call_count == submit.call_count == 2 and output.read_bytes() == PNG


def test_startup_failure_and_oversize_never_submit(tmp_path, monkeypatch):
    startup = Mock(side_effect=OSError("failed to start"))
    monkeypatch.setattr(client, "ensure_worker", startup)
    monkeypatch.setattr(client, "request", pytest.fail)
    output = tmp_path / "a.png"
    source = tmp_path / "in.cif"
    source.write_bytes(b"x" * (MAX_STRUCTURE_UPLOAD_BYTES + 1))
    with pytest.raises(ValueError, match="exceeds"):
        client.render_file(source, output, overrides={}, browser=BROWSER)
    startup.assert_not_called()
    source.write_bytes(b"cif")
    with pytest.raises(RuntimeError, match="--no-daemon"):
        client.render_file(source, output, overrides={}, browser=BROWSER)
    assert not output.exists()


def document_message(payload, **changes):
    options = dict(
        kind="document", filename="scene.json", timeout=15, documentSize=len(payload), fonts=[]
    )
    return pack(json.dumps({**options, **changes}).encode(), payload)


@pytest.mark.anyio
async def test_full_document_budget_rejects_large_upload_before_first_chunk():
    daemon = control(pytest.fail)
    headers = [(b"content-length", str(len(document_message(b"")) + MAX_DOCUMENT_BYTES).encode())]
    scope = {"type": "http", "headers": headers}
    events = asyncio.Queue()
    jobs = [
        asyncio.create_task(daemon.render(Request(scope, events.get)))
        for _ in range(worker.MAX_QUEUED_DOCUMENT_BYTES // MAX_DOCUMENT_BYTES)
    ]
    try:
        await wait_until(lambda: daemon.queued_document_bytes == worker.MAX_QUEUED_DOCUMENT_BYTES)
        with pytest.raises(HTTPException) as error:
            await daemon.render(Request(scope, pytest.fail))
        assert error.value.status_code == 503
    finally:
        for job in jobs:
            job.cancel()
        await asyncio.gather(*jobs, return_exceptions=True)
    assert daemon.queued_document_bytes == daemon.pending == 0


@pytest.mark.anyio
@pytest.mark.parametrize("declared", [True, False])
async def test_document_budget_during_receive(monkeypatch, declared):
    monkeypatch.setattr(worker, "MAX_QUEUED_DOCUMENT_BYTES", 6)
    daemon = control(pytest.fail)
    events = asyncio.Queue()
    body = document_message(b"123456")
    headers = [(b"content-length", str(len(body)).encode())] if declared else []
    request = Request({"type": "http", "headers": headers}, events.get)
    job = asyncio.create_task(daemon.render(request))
    if declared:
        await wait_until(lambda: daemon.queued_document_bytes == 6)
    for chunk in (body[:2], body[2:10], body[10:-2]):
        events.put_nowait({"type": "http.request", "body": chunk, "more_body": True})
    await wait_until(lambda: events.empty())
    assert daemon.queued_document_bytes == 6

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=daemon.app()), base_url="http://test", headers=AUTH
    ) as http:
        busy = await http.post(f"{BASE}/render", content=document_message(b"123"))
        assert busy.status_code == 503 and "worker-busy" in busy.text
    assert daemon.queued_document_bytes == 6
    if declared:
        events.put_nowait({"type": "http.disconnect"})
        with pytest.raises(ClientDisconnect):
            await job
    else:
        events.put_nowait({"type": "http.request", "body": b"567", "more_body": True})
        with pytest.raises(HTTPException) as error:
            await job
        assert error.value.status_code == 400
    assert daemon.queued_document_bytes == daemon.pending == 0
    daemon.session.render_document.assert_not_called()


@pytest.mark.anyio
async def test_document_validation_errors_are_bounded(document):
    from pretty_lattice.server.render_session import RenderSession

    daemon = control(pytest.fail)
    with RenderSession() as session:
        daemon.session.render_document = session.render_document
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=daemon.app()), base_url="http://test", headers=AUTH
        ) as http:
            for invalid in ({"spheres": [{}] * 3000}, {"猫\n" * 3000: 0}):
                raw = json.dumps({**document, **invalid}, ensure_ascii=False).encode()
                result = await http.post(f"{BASE}/render", content=document_message(raw))
                assert result.status_code == 400
                assert len(result.content) <= 4096
                assert "validation error" in result.json()["detail"]
                assert daemon.queued_document_bytes == daemon.pending == 0


@pytest.mark.anyio
async def test_document_queue_limits_lazy_parsing_and_recovery(document, projection, monkeypatch):
    from pretty_lattice.render_document import RenderDocument
    from pretty_lattice.server.render_session import RenderSession

    assert PROTOCOL_VERSION == 6
    assert MAX_DOCUMENT_BYTES == 16 * 1024 * 1024
    assert worker.MAX_QUEUED_DOCUMENT_BYTES == 64 * 1024 * 1024
    raw = json.dumps(document).encode()
    monkeypatch.setattr(worker, "MAX_DOCUMENT_BYTES", len(raw))
    monkeypatch.setattr(worker, "MAX_QUEUED_DOCUMENT_BYTES", len(raw))
    validate = Mock(wraps=RenderDocument.model_validate_json)
    monkeypatch.setattr(RenderDocument, "model_validate_json", validate)
    daemon = control(lambda *_args, **_kwargs: figure())
    with RenderSession() as session:
        daemon.session.render_document = session.render_document

        def render_job(job):
            meta = dict(META, kind="document", projection=projection, resolvedSpec=None)
            return job.validate_result(PNG, "image/png", json.dumps(meta).encode()), "gpu"

        monkeypatch.setattr(session, "render_job", render_job)
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=daemon.app()), base_url="http://test", headers=AUTH
        ) as http:

            async def post(payload, **changes):
                return await http.post(
                    f"{BASE}/render", content=document_message(payload, **changes)
                )

            assert (await post(raw + b" ")).status_code == 413
            assert (await post(raw, spec={})).status_code == 400
            assert (await post(raw, kind="unknown")).status_code == 400
            async with daemon.serial:
                waiting = asyncio.create_task(post(raw))
                await wait_until(lambda: daemon.queued_document_bytes == len(raw))
                assert (await post(b"{}")).status_code == 503
                validate.assert_not_called()
            response = await waiting
            assert response.status_code == 200
            assert WorkerMeta.model_validate_json(unpack(response.content)[0]).kind == "document"
            validate.assert_called_once_with(raw)
            assert (await post(b"{}")).status_code == 400
            assert daemon.queued_document_bytes == daemon.pending == 0
            assert (await http.post(f"{BASE}/render", content=message())).status_code == 200
            assert daemon.served == 2


@pytest.mark.anyio
async def test_cancel_waiting_document_releases_bytes():
    daemon = control(pytest.fail)
    events = asyncio.Queue()
    events.put_nowait({"type": "http.request", "body": document_message(b"{}")})
    async with daemon.serial:
        job = asyncio.create_task(
            daemon.render(Request({"type": "http", "headers": []}, events.get))
        )
        await wait_until(lambda: daemon.queued_document_bytes == 2)
        events.put_nowait({"type": "http.disconnect"})
        assert (await job).status_code == 499
        assert daemon.pending == daemon.queued_document_bytes == 0


def test_document_client_and_one_shot(document, projection, monkeypatch):
    from pretty_lattice import render_engine

    raw = json.dumps(document).encode()
    meta = WorkerMeta(
        **dict(META, kind="document", projection=projection, resolvedSpec=None),
        backend="gpu",
        sceneWarnings=[],
    )
    monkeypatch.setattr(client, "ensure_worker", lambda *_: {})

    def request(state, action, body, **kwargs):
        options, payload = unpack(body)
        assert json.loads(options) == dict(
            kind="document",
            filename="scene.json",
            timeout=120,
            documentSize=len(raw),
            fonts=[],
            buffers=[],
        )
        assert payload == raw
        return pack(meta.model_dump_json().encode(), PNG)

    monkeypatch.setattr(client, "request", request)
    assert client.render_document(raw, browser=BROWSER).result.data == PNG
    monkeypatch.setattr(client, "ensure_worker", pytest.fail)

    def run(job, *args):
        assert json.loads(job.payload)["document"] == document
        return RenderResult(PNG, meta), "gpu"

    monkeypatch.setattr(render_engine, "run_browser", run)
    assert client.render_document(raw, browser=BROWSER, no_daemon=True).result.data == PNG


@pytest.mark.parametrize("with_buffers", [False, True])
def test_document_font_transport_round_trip(document, projection, monkeypatch, with_buffers):
    from pretty_lattice.render_document import RenderDocument
    from pretty_lattice.server.render_session import RenderSession

    blobs = (b"OTTOsecond", b"truefirst")
    assets = {hashlib.sha256(blob).hexdigest(): blob for blob in blobs}
    document["labels"] = [dict(document["labels"][0], font=key) for key in reversed(assets)]
    buffers = {}
    if with_buffers:
        for data in (b"RGBA", b"bgra"):
            key = hashlib.sha256(data).hexdigest()
            buffers[key] = data
            document.setdefault("slices", []).append(
                dict(
                    sha256=key,
                    layout="rgba8-srgb",
                    width=1,
                    height=1,
                    origin=[0, 0, 0],
                    u=[1, 0, 0],
                    v=[0, 1, 0],
                    opacity=1,
                )
            )
    doc = (
        RenderDocument.model_validate(document).with_font_assets(assets).with_buffer_assets(buffers)
    )
    raw = doc.model_dump_json().encode()
    with RenderSession() as session:
        daemon = worker.Worker(session, {"cliToken": "test"})

        def render_job(job):
            assert job.font_assets == assets
            assert job.buffer_assets == buffers
            assert json.loads(job.payload)["document"] == json.loads(raw)
            meta = dict(META, kind="document", projection=projection, resolvedSpec=None)
            return job.validate_result(PNG, "image/png", json.dumps(meta).encode()), "gpu"

        monkeypatch.setattr(session, "render_job", render_job)
        monkeypatch.setattr(client, "ensure_worker", lambda *_: {})

        async def post(body):
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=daemon.app()),
                base_url="http://test",
                headers=AUTH,
            ) as http:
                return await http.post(f"{BASE}/render", content=body)

        def request(state, action, body, **kwargs):
            options, data = unpack(body)
            manifest = json.loads(options)
            assert manifest["documentSize"] == len(raw)
            assert manifest["fonts"] == [
                dict(sha256=key, size=len(blob)) for key, blob in assets.items()
            ]
            assert manifest["buffers"] == [
                dict(sha256=key, size=len(blob)) for key, blob in buffers.items()
            ]
            assert data == raw + b"".join(blobs) + b"".join(buffers.values())
            result = asyncio.run(post(body))
            assert result.status_code == 200, result.text
            return result.content

        monkeypatch.setattr(client, "request", request)
        assert client.render_document(doc, browser=BROWSER).result.data == PNG
        assert daemon.served == 1 and daemon.queued_document_bytes == daemon.pending == 0


@pytest.mark.anyio
async def test_invalid_font_manifests_and_payloads(document):
    daemon = control(pytest.fail)
    blob = b"OTTOdemo"
    digest = hashlib.sha256(blob).hexdigest()
    font = dict(sha256=digest, size=len(blob))
    other = dict(sha256="a" * 64, size=1)
    plain = json.dumps(document).encode()
    document["labels"][0]["font"] = digest
    raw = json.dumps(document).encode()

    def body(fonts, data=blob, doc=raw):
        return document_message(doc + data, documentSize=len(doc), fonts=fonts)

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=daemon.app()), base_url="http://test", headers=AUTH
    ) as http:
        for invalid in (
            body([font], b"OTTOoops"),
            body([font, font], blob * 2),
            body([font], doc=plain),
            body([], b""),
            body([font], blob + b"!"),
            body([font], blob[:-1]),
            body([dict(font, size=0)]),
            body([dict(font, size=True)]),
            body([dict(font, size=MAX_FONT_BYTES + 1)]),
            body([dict(font, size=MAX_FONT_BYTES), other]),
            body([dict(font, sha256=digest.upper())]),
            body([dict(font, sha256=f"{i:064x}") for i in range(17)]),
            document_message(raw, documentSize=0),
            document_message(raw, documentSize=MAX_DOCUMENT_BYTES + 1),
            pack(json.dumps(dict(kind="document", filename="a", timeout=1)).encode(), raw),
        ):
            response = await http.post(f"{BASE}/render", content=invalid)
            assert response.status_code == 400, response.text
            assert daemon.queued_document_bytes == daemon.pending == 0
    daemon.session.render_document.assert_not_called()


@pytest.mark.anyio
@pytest.mark.parametrize("queued", [False, True])
@pytest.mark.parametrize("buffer", [b"", b"RGBA"])
async def test_chunked_asset_budget_and_cancel(document, monkeypatch, queued, buffer):
    blob = b"truefont"
    digest = hashlib.sha256(blob).hexdigest()
    document["labels"][0]["font"] = digest
    raw = json.dumps(document).encode()
    size = len(raw) + len(blob) + len(buffer)
    monkeypatch.setattr(worker, "MAX_QUEUED_DOCUMENT_BYTES", size)
    entries = [dict(sha256=hashlib.sha256(buffer).hexdigest(), size=len(buffer))] if buffer else []
    body = document_message(raw, fonts=[dict(sha256=digest, size=len(blob))], buffers=entries)
    daemon = control(pytest.fail)
    events = asyncio.Queue()
    request = Request({"type": "http", "headers": []}, receive=events.get)
    async with daemon.serial:
        job = asyncio.create_task(daemon.render(request))
        for chunk in (body[:1], body[1:4], body[4 : -len(raw)]):
            events.put_nowait({"type": "http.request", "body": chunk, "more_body": True})
        await wait_until(lambda: daemon.queued_document_bytes == size)
        if queued:
            events.put_nowait({"type": "http.request", "body": raw + blob + buffer})
            await wait_until(lambda: events.empty())
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=daemon.app()), base_url="http://test", headers=AUTH
        ) as http:
            busy = await http.post(f"{BASE}/render", content=document_message(b"{}"))
            assert busy.status_code == 503
        assert daemon.queued_document_bytes == size
        events.put_nowait({"type": "http.disconnect"})
        if queued:
            assert (await job).status_code == 499
        else:
            with pytest.raises(ClientDisconnect):
                await job
        assert daemon.queued_document_bytes == daemon.pending == 0
    daemon.session.render_document.assert_not_called()
