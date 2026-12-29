from __future__ import annotations

import json
import os
import socket
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager, nullcontext
from pathlib import Path
from types import SimpleNamespace
from urllib.parse import urlsplit

import httpx
import pytest

import pretty_lattice.render_client as client
import pretty_lattice.render_engine as engine
from pretty_lattice.server import routes
from pretty_lattice.server.app import create_app
from pretty_lattice.server.launch_session import create_launch_session
from pretty_lattice.server.render_job import OUTPUT_TYPES, RenderError, RenderJob, RenderResult

URL = "/api/render-job"
TOKEN = "x-pretty-lattice-render-token"
PNG = b"\x89PNG\r\n\x1a\n\x00\xff\r\n"
ERROR = {"stage": "render", "message": "No context", "code": "webgl2-context-creation-failed"}


def make_job(fmt="png", **options):
    return RenderJob.create(
        file_name="sample.cif",
        source_sha256="a" * 64,
        scene={"atoms": []},
        spec={"version": 1, "export": {"sizing": "fit", "format": "png" if fmt == "zip" else fmt}},
        zip_output=fmt == "zip",
        **options,
    )


def make_meta(fmt="png", **overrides):
    return json.dumps(
        {
            "fileName": f"sample.{fmt}",
            "mimeType": OUTPUT_TYPES[fmt][0],
            "width": None if fmt == "zip" else 800,
            "height": None if fmt == "zip" else 600,
            "warnings": [],
            "webglRenderer": None,
            **overrides,
        }
    ).encode()


@asynccontextmanager
async def client_for(job=None):
    app = create_app(render_job=job, prewarm_structure_stack=job is not None)
    headers = {TOKEN: job.token} if job else {}
    async with (
        app.router.lifespan_context(app),
        httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://testserver", headers=headers
        ) as client,
    ):
        yield client


@pytest.mark.anyio
async def test_render_routes_are_ephemeral_and_authenticated(monkeypatch):
    app = create_app(prewarm_structure_stack=False)
    assert not hasattr(app.state, "render_job")
    job = make_job(strict=True, include_resolved_spec=True)
    monkeypatch.setattr("pretty_lattice.server.app.start_structure_preview_prewarm", pytest.fail)
    async with client_for() as gui, client_for(job) as client:
        for method, url in (("GET", URL), ("POST", URL + "/result"), ("POST", URL + "/error")):
            assert (await gui.request(method, url)).status_code == 404
            for token in ("", "wrong"):
                response = await client.request(method, url, headers={TOKEN: token})
                assert response.status_code == 403
                assert response.headers["cache-control"] == "no-store"
        response = await client.get(URL)
        assert response.headers["cache-control"] == "no-store"
        assert response.json() == {
            "kind": "crystal",
            "fileName": "sample.cif",
            "sourceSha256": "a" * 64,
            "scene": {"atoms": []},
            "spec": {"version": 1, "export": {"sizing": "fit", "format": "png"}},
            "outputKind": "single",
            "strict": True,
            "includeResolvedSpec": True,
        }


@pytest.mark.parametrize("fmt", ["png", "jpg", "pdf", "zip"])
@pytest.mark.anyio
async def test_binary_result_validates_magic_and_both_mime_types_then_closes_job(fmt):
    job = make_job(fmt)
    mime, magic = OUTPUT_TYPES[fmt]
    default_meta = make_meta(fmt)
    data = magic + b"\r\n\x00\xff\r\n"
    async with client_for(job) as client:

        async def post(binary=data, mime_type=mime, meta=default_meta):
            return await client.post(
                URL + "/result",
                files={"file": ("résultat", binary, mime_type), "meta": (None, meta)},
            )

        assert (await post(binary=b"wrong")).status_code == 400
        assert (await post(mime_type="text/plain")).status_code == 400
        assert (await post(meta=make_meta(fmt, mimeType="text/plain"))).status_code == 400
        assert not job.done()
        assert (await post()).status_code == 204
        result = job.wait(0)
        assert isinstance(result, RenderResult)
        assert result.data == data
        assert result.meta.mimeType == mime
        assert (await post()).status_code == 409
        assert (await client.post(URL + "/error", json=ERROR)).status_code == 409


@pytest.mark.anyio
async def test_malformed_uploads_and_limits_do_not_consume_job(monkeypatch):
    job = make_job(include_resolved_spec=True)
    file = ("file", ("sample.png", PNG, "image/png"))
    meta = ("meta", (None, make_meta(resolvedSpec={"version": 1})))
    url = URL + "/result"
    async with client_for(job) as client:
        assert (await client.post(url, content=b"garbage")).status_code == 400
        for parts in (
            [file],
            [meta],
            [file, file],
            [meta, meta],
            [file, meta, meta],
            [file, ("extra", (None, b""))],
        ):
            assert (await client.post(url, files=parts)).status_code == 400
        for invalid in (
            b"\xff",
            b"[]",
            b"{}",
            make_meta(),
            make_meta(resolvedSpec={}),
            make_meta(resolvedSpec={"version": 1, "camera": {"standard": True}}),
            make_meta(resolvedSpec={"version": 2}),
            make_meta(resolvedSpec={"version": 1}, width=True),
            make_meta(resolvedSpec={"version": 1}, warnings=["bad"]),
        ):
            response = await client.post(url, files=[file, ("meta", (None, invalid))])
            assert response.status_code == 400
        request = client.build_request("POST", url, files=[file, meta])
        body = await request.aread()
        headers = {"content-type": request.headers["content-type"]}
        for malformed in (body[:-5], body + b"junk", body.replace(b"form-data;", b"attachment;")):
            assert (await client.post(url, content=malformed, headers=headers)).status_code == 400
        assert not job.done()
        with monkeypatch.context() as patch:
            patch.setattr(routes, "MAX_RENDER_BYTES", 4)
            patch.setattr(routes, "MAX_RENDER_META_BYTES", 512)
            assert (await client.post(url, files=[file, meta])).status_code == 413

            async def chunks():
                yield b"a" * 18000
                yield b"b" * 18000

            assert (await client.post(url, content=chunks(), headers=headers)).status_code == 413
        assert (await client.post(url, files=[meta, file])).status_code == 204


@pytest.mark.anyio
async def test_error_reporting_and_late_submission():
    job = make_job()
    async with client_for(job) as client:
        assert (
            await client.post(URL + "/error", json={"message": "missing stage"})
        ).status_code == 400
        assert (await client.post(URL + "/error", json=ERROR)).status_code == 204
        assert job.wait(0) == RenderError(**ERROR)
        assert (await client.post(URL + "/error", json=ERROR)).status_code == 409
    cancelled = make_job()
    cancelled.cancel()
    async with client_for(cancelled) as client:
        assert (await client.post(URL + "/result")).status_code == 409
        assert (await client.post(URL + "/error", json=ERROR)).status_code == 409


def test_concurrent_completion_has_only_one_winner():
    job = make_job()
    with ThreadPoolExecutor(max_workers=8) as pool:
        assert sum(pool.map(job.submit, [RenderError(**ERROR)] * 50)) == 1


def test_discovery_precedence(monkeypatch, tmp_path):
    explicit, env, system, fallback = [tmp_path / name for name in ("a", "b", "c", "d")]
    for path in (explicit, env, system, fallback):
        path.touch(mode=0o700)
    monkeypatch.setenv("PRETTY_LATTICE_BROWSER", str(env))
    monkeypatch.setattr(client, "_system_browsers", lambda: [system])
    monkeypatch.setattr(client.shutil, "which", lambda _: str(fallback))
    assert engine.discover_browser(explicit) == explicit
    assert engine.discover_browser() == env
    monkeypatch.delenv("PRETTY_LATTICE_BROWSER")
    assert engine.discover_browser() == system
    system.unlink()
    assert engine.discover_browser() == fallback
    monkeypatch.setattr(client.shutil, "which", lambda _: None)
    with pytest.raises(ValueError, match="--browser"):
        engine.discover_browser()


@pytest.mark.parametrize("backend", ["gpu", "software"])
@pytest.mark.parametrize(
    "platform,display,wayland,egl",
    [
        ("linux", None, None, True),
        ("linux", "", "", True),
        ("linux", ":1", None, False),
        ("linux", None, "wayland-0", False),
        ("darwin", None, None, False),
    ],
)
def test_browser_flags_and_process_group(
    backend, monkeypatch, tmp_path, platform, display, wayland, egl
):
    monkeypatch.setattr(sys, "platform", platform)
    for key, value in [("DISPLAY", display), ("WAYLAND_DISPLAY", wayland)]:
        if value is None:
            monkeypatch.delenv(key, raising=False)
        else:
            monkeypatch.setenv(key, value)

    def launch(args, **kwargs):
        return SimpleNamespace(args=args, kwargs=kwargs, stderr=None)

    monkeypatch.setattr(engine.subprocess, "Popen", launch)
    url = "http://127.0.0.1:123/render#secret"
    browser = engine._launch_browser(Path("chrome"), str(tmp_path), backend, url, False)
    args, kwargs = browser.process.args, browser.process.kwargs
    assert kwargs["stderr"] == subprocess.PIPE
    assert args[-1] == url
    assert {
        "--headless",
        "--no-first-run",
        "--no-default-browser-check",
        f"--user-data-dir={tmp_path}",
    } <= set(args)
    assert ("--enable-gpu" in args) == (backend == "gpu")
    assert ("--use-gl=angle" in args) == (backend == "software" or egl)
    assert ("--use-angle=swiftshader" in args) == (backend == "software")
    assert ("--use-angle=gl-egl" in args) == (backend == "gpu" and egl)
    assert kwargs["stdout"] == subprocess.DEVNULL
    if os.name == "nt":
        assert kwargs["creationflags"] == subprocess.CREATE_NEW_PROCESS_GROUP
    else:
        assert kwargs["start_new_session"]


def fake_browser(monkeypatch, expression):
    popen = subprocess.Popen

    def launch(args, **kwargs):
        code = f"import sys; sys.stderr.buffer.write({expression}); sys.exit(7)"
        return popen([sys.executable, "-c", code], **kwargs)

    monkeypatch.setattr(engine.subprocess, "Popen", launch)


@pytest.mark.parametrize("session", [False, True])
def test_browser_crash_keeps_sandbox_failure_and_stack_tail(monkeypatch, session):
    crash = b"[123:456:FATAL:zygote_host.cc:101] No usable sandbox!\n"
    trace = b"#01 0x123456789abc chromium\n" * 103 + b"[end of stack trace]"
    fake_browser(monkeypatch, repr(crash + trace))
    monkeypatch.setattr(engine, "_serve", lambda *args: nullcontext("url"))
    with pytest.raises(RuntimeError, match="exit code 7") as error:
        if session:
            with engine.RenderSession(browser=Path(sys.executable), timeout=5) as renderer:
                renderer.render_job(make_job())
        else:
            engine.run_browser(make_job(), Path(sys.executable), "gpu", 5, False)
    message = str(error.value)
    assert message.count("No usable sandbox!") == 1
    assert message.endswith("[end of stack trace]")


@pytest.mark.parametrize("verbose", [False, True])
def test_browser_short_stderr_is_exact(tmp_path, monkeypatch, verbose, capfd):
    diagnostic = "  [ERROR] short diagnostic\nnext line\n"
    fake_browser(monkeypatch, repr(diagnostic.encode()))
    browser = engine._launch_browser(Path("chrome"), str(tmp_path), "gpu", "url", verbose)
    try:
        with pytest.raises(RuntimeError) as error:
            engine._wait_for_result(make_job(), browser, engine.time.monotonic() + 5)
        message = "Browser exited before rendering (exit code 7)."
        assert str(error.value) == (message if verbose else message + "\n" + diagnostic)
        assert capfd.readouterr().err == (diagnostic if verbose else "")
    finally:
        engine._stop_browser(browser)


def test_browser_stderr_flood_is_bounded(tmp_path, monkeypatch):
    fake_browser(
        monkeypatch,
        r"b'prefix' + b'x' * (4 << 20) + b'\n[ERROR] GPU failed\n[FATAL] No usable sandbox!\n'"
        r" + b'y' * (4 << 20) + b'suffix'",
    )
    browser = engine._launch_browser(Path("chrome"), str(tmp_path), "gpu", "url", False)
    try:
        assert browser.process.wait(timeout=5) == 7
        assert not (tmp_path / "stderr.log").exists()
        capture = browser.stderr
        summary = capture.summary()
        assert summary.startswith("prefix") and summary.endswith("suffix")
        assert summary.count("...") == 2
        assert summary.count("[ERROR] GPU failed") == 1
        assert summary.count("[FATAL] No usable sandbox!") == 1
        assert len(summary.encode()) <= 4096
        stored = len(capture._head) + len(capture._tail)
        assert stored + sum(map(len, capture._lines)) <= 4096
    finally:
        engine._stop_browser(browser)


@pytest.mark.parametrize("marker_offset", [4096 - 1792, 4096 - 2])
def test_stderr_split_fatal_survives_later_errors(marker_offset):
    read_fd, write_fd = os.pipe()
    capture = engine.BrowserStderr(os.fdopen(read_fd, "rb", buffering=0))
    with os.fdopen(write_fd, "wb", buffering=0) as pipe:
        prefix = b"\n[123:456:"
        pipe.write(b"x" * (marker_offset - len(prefix)) + prefix + b"FA")
        pipe.write(b"TAL: failed to initialize\n")
        for index in range(100):
            pipe.write(f"ERROR: failed again on attempt {index}\n".encode())
        pipe.write(b"y" * 4096)
    try:
        summary = capture.summary()
        assert summary.count("[123:456:FATAL: failed to initialize") == 1
        assert "ERROR: failed again on attempt 99" in summary
        assert len(summary.encode()) <= 4096
    finally:
        capture.close()


@pytest.mark.parametrize("chunk_size", [17, 256, 4096, 8192])
def test_stderr_long_line_truncation_does_not_skip_fatal(chunk_size):
    payload = b"x" * 1300 + b"\nERROR" + b"x" * 473 + b"FATAL: cannot initialize\n" + b"y" * 4500
    read_fd, write_fd = os.pipe()
    capture = engine.BrowserStderr(os.fdopen(read_fd, "rb", buffering=0))
    with os.fdopen(write_fd, "wb", buffering=0) as pipe:
        for index in range(0, len(payload), chunk_size):
            pipe.write(payload[index : index + chunk_size])
    try:
        summary = capture.summary()
        assert "FATAL: cannot initialize" in summary
        assert len(summary.encode()) <= 4096
    finally:
        capture.close()


@pytest.mark.parametrize("chunk_size", [17, 256, 4096, 8192])
def test_stderr_later_long_line_fatal_does_not_evict_earlier_fatal(chunk_size):
    payload = (
        b"x" * 1300
        + b"\nFATAL: No usable sandbox!\nERROR"
        + b"x" * 355
        + b"FATAL: second failure"
        + b"y" * 340
        + b"\n"
        + b"z" * 4500
    )
    read_fd, write_fd = os.pipe()
    capture = engine.BrowserStderr(os.fdopen(read_fd, "rb", buffering=0))
    with os.fdopen(write_fd, "wb", buffering=0) as pipe:
        for index in range(0, len(payload), chunk_size):
            pipe.write(payload[index : index + chunk_size])
    try:
        summary = capture.summary()
        assert "FATAL: No usable sandbox!" in summary
        assert "FATAL: second failure" in summary
        assert len(summary.encode()) <= 4096
    finally:
        capture.close()


def test_stderr_windows_branch_closes_without_eof(monkeypatch):
    import pretty_lattice.browser_stderr as browser_stderr

    monkeypatch.setattr(browser_stderr.os, "name", "nt")
    for _ in range(4):
        read_fd, write_fd = os.pipe()
        with os.fdopen(write_fd, "wb", buffering=0) as inherited:
            pipe = os.fdopen(read_fd, "rb", buffering=0)
            capture = browser_stderr.BrowserStderr(pipe)
            inherited.write(b"early exit")
            start = engine.time.monotonic()
            try:
                assert capture.summary() == "early exit"
            finally:
                capture.close()
            assert engine.time.monotonic() - start < 1
            assert pipe.closed and not capture._reader.is_alive()


@pytest.mark.skipif(os.name == "nt", reason="POSIX process groups")
def test_stderr_cleanup_does_not_require_eof():
    read_fd, write_fd = os.pipe()
    with os.fdopen(write_fd, "wb", buffering=0) as inherited:
        process = subprocess.Popen(
            [sys.executable, "-c", "pass"], stderr=inherited, start_new_session=True
        )
        pipe = os.fdopen(read_fd, "rb", buffering=0)
        capture = engine.BrowserStderr(pipe)
        browser = engine._Browser(process, capture)
        inherited.write(b"early exit")
        assert process.wait(timeout=5) == 0
        start = engine.time.monotonic()
        try:
            assert capture.summary() == "early exit"
        finally:
            engine._stop_browser(browser)
        assert engine.time.monotonic() - start < 1
        assert pipe.closed and not capture._reader.is_alive()


@pytest.mark.parametrize(
    "backend,stage,code,retry",
    [
        ("auto", "render", ERROR["code"], True),
        ("gpu", "render", ERROR["code"], False),
        ("software", "render", ERROR["code"], False),
        ("auto", "upload", ERROR["code"], False),
        ("auto", "render", "context-lost", False),
        ("auto", "render", None, False),
    ],
)
def test_only_auto_retries_explicit_creation_failure(monkeypatch, backend, stage, code, retry):
    attempts = []

    def attempt(job, browser, selected, deadline, verbose):
        attempts.append((job.token, selected, deadline))
        if len(attempts) == 1:
            job.cancel()
            return RenderError(stage=stage, message="WebGL context lost", code=code)
        assert not job.done()
        return job.validate_result(PNG, "image/png", make_meta())

    monkeypatch.setattr(engine, "_attempt", attempt)
    args = (make_job(), Path("chrome"), backend, 1, False)
    if retry:
        result, chosen = engine.run_browser(*args)
        assert chosen == "software" and result.data == PNG
        assert result.meta.warnings[0].code == "webgl2-gpu-fallback-to-software"
        assert [item[1] for item in attempts] == ["gpu", "software"]
        assert attempts[0][0] != attempts[1][0]
        assert attempts[0][2] == attempts[1][2]
    else:
        with pytest.raises(RuntimeError, match="WebGL context lost"):
            engine.run_browser(*args)
        assert len(attempts) == 1


@pytest.mark.parametrize("mode", ["exit", "timeout", "interrupt", "success"])
def test_real_local_server_and_browser_cleanup(tmp_path, monkeypatch, mode):
    (tmp_path / "assets").mkdir()
    (tmp_path / "index.html").write_text("ready")
    monkeypatch.setattr(engine, "resolve_static_root", lambda: tmp_path)
    job = make_job()
    launched = []

    def launch(browser, profile, backend, url, verbose):
        parsed = urlsplit(url)
        assert parsed.hostname == "127.0.0.1" and parsed.fragment == job.token
        assert Path(profile).is_dir()
        with httpx.Client(base_url=url.split("/render")[0], trust_env=False) as client:
            assert client.get("/render").text == "ready"
            if mode == "success":
                response = client.post(
                    URL + "/result",
                    headers={TOKEN: job.token},
                    files={"file": ("a.png", PNG, "image/png"), "meta": (None, make_meta())},
                )
                assert response.status_code == 204
        command = "raise SystemExit(7)" if mode == "exit" else "import time; time.sleep(30)"
        process = subprocess.Popen(
            [sys.executable, "-c", command],
            start_new_session=os.name != "nt",
            creationflags=subprocess.CREATE_NEW_PROCESS_GROUP if os.name == "nt" else 0,
        )
        launched.append((process, profile, parsed.port))
        return engine._Browser(process, None)

    monkeypatch.setattr(engine, "_launch_browser", launch)
    if mode == "interrupt":

        def interrupt(*args):
            raise KeyboardInterrupt

        monkeypatch.setattr(RenderJob, "wait", interrupt)
    args = (job, Path("chrome"), "gpu", 0.5 if mode == "timeout" else 5, False)
    if mode == "success":
        assert engine.run_browser(*args)[0].data == PNG
    else:
        exc = {"exit": RuntimeError, "timeout": TimeoutError, "interrupt": KeyboardInterrupt}
        with pytest.raises(exc[mode]):
            engine.run_browser(*args)
    [(process, profile, port)] = launched
    assert process.poll() is not None and not Path(profile).exists()
    with pytest.raises(OSError):
        socket.create_connection(("127.0.0.1", port), timeout=0.25)
    assert job.done()


def test_atomic_write_cleans_partial_file(monkeypatch, tmp_path):
    path = tmp_path / "figure.png"
    path.write_bytes(b"original")

    def fail(source, destination):
        assert Path(source).parent == destination.parent
        assert Path(source).read_bytes() == PNG
        raise OSError("replace failed")

    monkeypatch.setattr(os, "replace", fail)
    with pytest.raises(OSError, match="replace failed"):
        engine._publish({path: PNG, tmp_path / "figure.json": b"{}"})
    assert path.read_bytes() == b"original" and list(tmp_path.iterdir()) == [path]


@pytest.mark.parametrize(
    "spec,expected",
    [
        ({}, "auto"),
        ({"bonds": {"visible": False}}, "auto"),
        ({"bonds": {"opacity": 0.3, "families": {}, "relations": {}}}, "auto"),
        ({"structure": {"periodicImages": {"boundary": True}}}, "auto"),
        ({"bonds": {"visible": True}}, "always"),
        ({"polyhedra": {"visible": True}}, "always"),
        ({"structure": {"periodicImages": {"bondedNeighbors": True}}}, "always"),
        ({"bonding": {"algorithm": "minimum-distance"}}, "always"),
        ({"bonding": {"cutoffs": {"O|Ti": {"minAngstrom": 0, "maxAngstrom": 2}}}}, "always"),
        ({"bonds": {"families": {"O|Ti": {"opacity": 0.5}}}}, "always"),
        ({"bonds": {"relations": {"id": {"visible": False}}}}, "always"),
    ],
)
def test_large_scene_connectivity_matches_gui(monkeypatch, spec, expected):
    monkeypatch.setattr(
        "pretty_lattice.structures.readers.read_structure_bytes",
        lambda *args, **kwargs: range(1024),
    )

    def build(structure, *, options):
        assert len(structure) == 1024
        assert options.connectivity == expected
        assert options.bond_cutoff_overrides == (
            {"O|Ti": {"min": 0, "max": 2}} if "cutoffs" in spec.get("bonding", {}) else {}
        )
        assert options.bond_algorithm == spec.get("bonding", {}).get("algorithm")
        return {}

    monkeypatch.setattr("pretty_lattice.structures.scene_builder.build_scene_spec", build)
    engine._build_scene(create_launch_session(Path(__file__)), spec)


@pytest.mark.skipif(os.name == "nt", reason="POSIX process groups")
def test_browser_escalation_targets_group_after_leader_exits(monkeypatch):
    import signal
    from unittest.mock import Mock

    process = Mock(pid=2345, returncode=0)
    signals = []
    monkeypatch.setattr(os, "killpg", lambda pid, sig: signals.append((pid, sig)))
    monkeypatch.setattr(engine.time, "monotonic", iter([0, 1, 3]).__next__)
    engine._stop_browser(engine._Browser(process, None))
    assert signals == [(2345, signal.SIGTERM), (2345, 0), (2345, signal.SIGKILL)]


def test_separate_output_only_needs_zip_for_multiple_visible_components(tmp_path):
    patch = {
        "structure": {"visible": False},
        "legend": {"visible": True},
        "export": {"composition": "separate"},
    }
    output = tmp_path / "figure.png"
    assert client._merge_render_spec(output, None, patch)["legend"]["visible"]
    patch["axes"] = {"visible": True}
    with pytest.raises(ValueError, match="zip"):
        client._merge_render_spec(output, None, patch)
    assert client._merge_render_spec(output.with_suffix(".zip"), None, patch)["axes"]["visible"]


@pytest.mark.parametrize(
    "invalid",
    [
        {"jobs": []},
        {"version": True},
        {"version": 1.0},
        {"version": 2},
        {"unknown": 1},
        {"defaults": {"strict": "false"}},
        {"defaults": {"fit": True}},
        {"defaults": {"overrides": None}},
        {"defaults": {"output": "out.png"}},
        {"jobs": [{"file": "a", "output": "b", "fit": False}]},
        {"jobs": [{"file": "a", "output": "b", "overrides": {"export": None}}]},
    ],
)
def test_strict_batch_manifest(invalid):
    manifest = {"jobs": [{"file": "a", "output": "b"}], **invalid}
    with pytest.raises(ValueError):
        engine.BatchRenderManifest.model_validate_json(json.dumps(manifest))


@pytest.mark.parametrize(
    "second,expected",
    [
        ({"file": "missing.cif"}, "not found"),
        ({"file": "empty.cif"}, "empty"),
        ({"spec": "broken.json"}, "Invalid JSON"),
        ({"overrides": {"camera": {"view": [0, 0, 0]}}}, "non-zero"),
        ({"overrides": {"scene": {"typo": 1}}}, "typo"),
        ({"overrides": {"export": {"format": "jpg"}}}, "conflicts"),
        ({"output": "no-dir/b.png"}, "Invalid output"),
        ({"output": "./a.png"}, "Duplicate"),
        ({"output": "alias/a.png"}, "Duplicate"),
        ({"writeSpec": "a.png"}, "Duplicate"),
        ({"writeSpec": "a.json"}, "Duplicate"),
        ({"writeSpec": "b.png"}, "Duplicate"),
        ({"writeSpec": "a.cif"}, "overwrite"),
        ({"writeSpec": "shared.json"}, "overwrite"),
        ({"writeSpec": "manifest.json"}, "overwrite"),
        ({"writeSpec": "hardlink"}, "overwrite"),
        ({"file": "a.png"}, "overwrite"),
        ({"spec": "a.json"}, "overwrite"),
    ],
)
def test_batch_preflight_checks_all_jobs_before_session(tmp_path, monkeypatch, second, expected):
    monkeypatch.setattr(engine, "RenderSession", pytest.fail)
    (tmp_path / "a.cif").write_bytes(b"structure")
    (tmp_path / "empty.cif").touch()
    (tmp_path / "broken.json").write_text("{")
    (tmp_path / "shared.json").write_text('{"version":1}')
    (tmp_path / "hardlink").hardlink_to(tmp_path / "a.cif")
    if second.get("output") == "alias/a.png":
        try:
            (tmp_path / "alias").symlink_to(tmp_path, target_is_directory=True)
        except OSError as exc:
            pytest.skip(f"Cannot create a directory symlink: {exc}")
    (tmp_path / "a.png").write_bytes(b"original")
    (tmp_path / "a.json").write_text('{"version":1}')
    path = tmp_path / "manifest.json"
    jobs = [
        {"file": "a.cif", "output": "a.png", "writeSpec": "a.json"},
        {"file": "a.cif", "output": "b.png", **second},
    ]
    path.write_text(json.dumps({"defaults": {"spec": "shared.json"}, "jobs": jobs}))
    with pytest.raises(ValueError, match=expected):
        engine.render_batch(path)
    assert (tmp_path / "a.png").read_bytes() == b"original"
    assert (tmp_path / "a.json").read_text() == '{"version":1}'


def test_batch_runtime_failure_keeps_published_files_and_closes_session(tmp_path, monkeypatch):
    sessions = []

    def render(session, job):
        sessions.append(session)
        if len(sessions) == 2:
            raise RuntimeError("browser failure")
        return job.validate_result(PNG, "image/png", make_meta()), "gpu"

    monkeypatch.setattr(engine.RenderSession, "render_job", render)
    source = Path(__file__).parent / "fixtures/structures/SrTiO3.cif"
    path = tmp_path / "manifest.json"
    jobs = [{"file": str(source), "output": f"{n}.png"} for n in range(3)]
    path.write_text(json.dumps({"jobs": jobs}))
    (tmp_path / "1.png").write_text("original")
    with pytest.raises(RuntimeError, match="Batch job 2 .*browser failure"):
        engine.render_batch(path)
    assert len(sessions) == 2 and sessions[0] is sessions[1] and sessions[0].closing
    assert (tmp_path / "0.png").read_bytes() == PNG
    assert (tmp_path / "1.png").read_text() == "original"
    assert not (tmp_path / "2.png").exists()


def test_canonical_cutoff_controls_structure_ordered_bond_family(tmp_path):
    session = create_launch_session(Path(__file__).parent / "fixtures/structures/SrTiO3.cif")
    for maximum, present in [(1.5, False), (2.3, True)]:
        patch = {"bonding": {"cutoffs": {"Ti|O": {"minAngstrom": 0, "maxAngstrom": maximum}}}}
        spec = client._merge_render_spec(tmp_path / "figure.png", None, patch)
        assert list(spec["bonding"]["cutoffs"]) == ["O|Ti"]
        scene = engine._build_scene(session, spec)
        family = next(item for item in scene["bondFamilies"] if item["key"] == "Ti|O")
        assert (family["maxLength"] is not None) == present
