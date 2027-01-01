from __future__ import annotations

import json
import os
import signal
import subprocess
import sys
import threading
import time
from collections.abc import Callable, Iterator, Mapping
from contextlib import contextmanager, suppress
from dataclasses import dataclass, replace
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import TYPE_CHECKING, Annotated, Any, Literal

import uvicorn
from pydantic import BaseModel, ConfigDict, Field, field_validator

from pretty_lattice.browser_stderr import BrowserStderr
from pretty_lattice.figure_spec import (
    FigureSpec,
    FigureSpecPatch,
    load_figure_spec,
    merge_figure_patches,
    needs_connectivity_for_spec,
    to_backend_bond_cutoffs,
)
from pretty_lattice.render_client import (
    _check_targets,
    _merge_render_spec,
    _publish_figure,
    _render_spec,
    _validate_browser_options,
    discover_browser,
)
from pretty_lattice.render_client import _publish as _publish
from pretty_lattice.render_document import LegendDocument, RenderDocument
from pretty_lattice.render_protocol import Backend, RenderWarning
from pretty_lattice.render_runtime import display_environment
from pretty_lattice.server.app import create_app, resolve_static_root
from pretty_lattice.server.launch_session import (
    LaunchSession,
    create_launch_session,
    read_structure_payload,
)
from pretty_lattice.server.launcher import DEFAULT_HOST, bind_listening_socket
from pretty_lattice.server.render_job import RenderError, RenderJob, RenderResult
from pretty_lattice.server.render_session import RenderedFigure, RenderSession

if TYPE_CHECKING:
    from pretty_lattice.structures.scene_builder import SceneBuildOptions


@dataclass
class _Browser:
    process: subprocess.Popen
    stderr: BrowserStderr | None


def _launch_browser(
    browser: Path, profile: str, backend: Backend, url: str, verbose: bool
) -> _Browser:
    args = [
        str(browser),
        "--headless",
        "--no-first-run",
        "--no-default-browser-check",
        f"--user-data-dir={profile}",
    ]
    if backend == "software":
        args.extend(["--use-gl=angle", "--use-angle=swiftshader"])
    else:
        args.append("--enable-gpu")
        if sys.platform.startswith("linux") and not any(display_environment()):
            args.extend(["--use-gl=angle", "--use-angle=gl-egl"])
    process = subprocess.Popen(
        [*args, url],
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=None if verbose else subprocess.PIPE,
        bufsize=0,
        start_new_session=os.name != "nt",
        creationflags=subprocess.CREATE_NEW_PROCESS_GROUP if os.name == "nt" else 0,
    )
    try:
        return _Browser(process, BrowserStderr(process.stderr) if process.stderr else None)
    except BaseException:
        if process.stderr:
            process.stderr.close()
        _stop_process_group(process)
        raise


def _stop_browser(browser: _Browser) -> None:
    try:
        _stop_process_group(browser.process)
    finally:
        if browser.stderr:
            browser.stderr.close()


def _stop_process_group(process: subprocess.Popen) -> None:
    if os.name == "nt":
        if process.poll() is None:
            with suppress(OSError):
                process.send_signal(signal.CTRL_BREAK_EVENT)
            try:
                process.wait(timeout=2)
            except subprocess.TimeoutExpired:
                subprocess.run(
                    ["taskkill", "/T", "/F", "/PID", str(process.pid)],
                    capture_output=True,
                    check=False,
                )
                process.kill()
        process.wait()
        return

    # The browser leader may exit before its GPU and renderer children.
    with suppress(ProcessLookupError):
        os.killpg(process.pid, signal.SIGTERM)
        deadline = time.monotonic() + 2
        with suppress(subprocess.TimeoutExpired):
            process.wait(timeout=2)
        while time.monotonic() < deadline:
            try:
                os.killpg(process.pid, 0)
            except PermissionError:
                # Darwin can report EPERM while the last group member exits.
                if process.returncode is None:
                    raise
                return
            time.sleep(0.025)
        os.killpg(process.pid, signal.SIGKILL)
    process.wait()


def _remaining(deadline: float) -> float:
    remaining = deadline - time.monotonic()
    if remaining <= 0:
        raise TimeoutError("Render timed out. Increase --timeout to allow more time.")
    return remaining


@contextmanager
def _serve(worker: RenderJob | RenderSession, deadline: float, verbose: bool) -> Iterator[str]:
    root = resolve_static_root()
    if root is None:
        raise ValueError(
            "Web assets missing. Reinstall pretty-lattice or run 'cd web && bun run build'."
        )
    if isinstance(worker, RenderJob):
        app = create_app(static_root=root, render_job=worker, prewarm_structure_stack=False)
        fragment = worker.token
    else:
        app = create_app(static_root=root, render_session=worker, prewarm_structure_stack=False)
        fragment = f"session={worker.token}"
    sock, port = bind_listening_socket(DEFAULT_HOST, 0)
    with sock:
        config = uvicorn.Config(
            app,
            host=DEFAULT_HOST,
            port=port,
            access_log=False,
            log_level="info" if verbose else "warning",
            timeout_graceful_shutdown=2,
            ws="none",
        )
        server = uvicorn.Server(config)
        thread = threading.Thread(target=server.run, kwargs={"sockets": [sock]}, daemon=True)
        thread.start()
        try:
            while not server.started:
                if not thread.is_alive():
                    raise RuntimeError("Local render server failed to start.")
                time.sleep(min(0.01, _remaining(deadline)))
            yield f"http://{DEFAULT_HOST}:{port}/render#{fragment}"
        finally:
            if isinstance(worker, RenderJob):
                worker.cancel()
            server.should_exit = True
            thread.join()


def _attempt(
    job: RenderJob, browser: Path, backend: Backend, deadline: float, verbose: bool
) -> RenderResult | RenderError:
    if verbose:
        print(f"Launching {browser} ({backend})", file=sys.stderr)
    with _serve(job, deadline, verbose) as url, TemporaryDirectory(prefix="prl-render-") as profile:
        running = _launch_browser(browser, profile, backend, url, verbose)
        try:
            return _wait_for_result(job, running, deadline)
        finally:
            job.cancel()
            _stop_browser(running)


def _wait_for_result(
    job: RenderJob, browser: _Browser, deadline: float
) -> RenderResult | RenderError:
    while True:
        if job.cancelled is not None and job.cancelled.is_set():
            job.cancel()
        interval = min(0.05, _remaining(deadline))
        try:
            return job.wait(interval)
        except TimeoutError:
            status = browser.process.poll()
            if status is not None and not job.done():
                message = f"Browser exited before rendering (exit code {status})."
                if browser.stderr and (summary := browser.stderr.summary()):
                    message += f"\n{summary}"
                raise RuntimeError(message) from None


def run_browser(
    job: RenderJob, browser: Path, backend: Backend, timeout: float, verbose: bool
) -> tuple[RenderResult, Backend]:
    def attempt(current: RenderJob, selected: Backend, deadline: float):
        return _attempt(current, browser, selected, deadline, verbose)

    return _run_with_fallback(job, backend, timeout, attempt)


def _run_with_fallback(
    job: RenderJob,
    backend: Backend,
    timeout: float,
    attempt: Callable[[RenderJob, Backend, float], RenderResult | RenderError],
    *,
    effective_backend: Backend | None = None,
) -> tuple[RenderResult, Backend]:
    deadline = time.monotonic() + timeout
    selected = effective_backend or ("gpu" if backend == "auto" else backend)
    outcome = attempt(job, selected, deadline)
    if (
        backend == "auto"
        and selected == "gpu"
        and isinstance(outcome, RenderError)
        and outcome.stage == "render"
        and outcome.code == "webgl2-context-creation-failed"
    ):
        print("WebGL2 initialization failed. Retrying with SwiftShader.", file=sys.stderr)
        selected = "software"
        outcome = attempt(replace(job), selected, deadline)
    if isinstance(outcome, RenderError):
        code = f" ({outcome.code})" if outcome.code else ""
        raise RuntimeError(f"{outcome.stage}{code}: {outcome.message}")
    if backend == "auto" and selected == "software":
        warning = RenderWarning(
            code="webgl2-gpu-fallback-to-software",
            path="",
            message="WebGL2 GPU initialization failed; rendered with SwiftShader software backend.",
        )
        meta = outcome.meta.model_copy(update={"warnings": (*outcome.meta.warnings, warning)})
        outcome = replace(outcome, meta=meta)
    return outcome, selected


def _build_scene(session: LaunchSession, spec: dict) -> dict:
    from pretty_lattice.structures.readers import read_structure_bytes
    from pretty_lattice.structures.scene_builder import build_scene_spec

    structure = read_structure_bytes(session.payload, filename=session.file_name)
    return build_scene_spec(structure, options=_scene_options(spec))


def _scene_options(spec: dict) -> SceneBuildOptions:
    from pretty_lattice.structures.scene_builder import SceneBuildOptions
    from pretty_lattice.structures.schema import parse_bond_cutoff_overrides

    return SceneBuildOptions(
        bond_algorithm=spec.get("bonding", {}).get("algorithm"),
        bond_cutoff_overrides=parse_bond_cutoff_overrides(
            json.dumps(to_backend_bond_cutoffs(spec))
        ),
        connectivity="always" if needs_connectivity_for_spec(spec) else "auto",
    )


def render_document(
    document: RenderDocument | bytes,
    *,
    filename: str = "scene.json",
    browser: Path | None = None,
    backend: Backend = "auto",
    timeout: float = 120,
    verbose: bool = False,
    no_daemon: Literal[True] = True,
) -> RenderedFigure:
    """Snapshot and validate JSON, fonts and buffers before launching a one-shot browser."""
    if not no_daemon:
        raise ValueError("Use render_client.render_document for daemon rendering.")
    _validate_browser_options(backend, timeout)
    job = RenderJob.document(document, file_name=filename)
    result, selected = run_browser(job, discover_browser(browser), backend, timeout, verbose)
    return RenderedFigure(result, selected, job.output_format, [])


def render_legend(
    document: LegendDocument | bytes,
    *,
    filename: str = "legend.json",
    browser: Path | None = None,
    backend: Backend = "auto",
    timeout: float = 120,
    verbose: bool = False,
    no_daemon: Literal[True] = True,
) -> RenderedFigure:
    """Snapshot and validate a LegendDocument before launching a one-shot browser."""
    if not no_daemon:
        raise ValueError("Use render_client.render_legend for daemon rendering.")
    _validate_browser_options(backend, timeout)
    job = RenderJob.legend(document, file_name=filename)
    result, selected = run_browser(job, discover_browser(browser), backend, timeout, verbose)
    return RenderedFigure(result, selected, job.output_format, [])


def render_file(
    file: Path,
    output: Path,
    *,
    overrides: Mapping[str, Any],
    spec_path: Path | None = None,
    strict: bool = False,
    write_spec: Path | None = None,
    browser: Path | None = None,
    backend: Backend = "auto",
    timeout: float = 120,
    verbose: bool = False,
    no_daemon: Literal[True] = True,
) -> dict:
    if not no_daemon:
        raise ValueError("Use render_client.render_file for daemon rendering.")
    start = time.monotonic()
    _validate_browser_options(backend, timeout)
    _check_targets(file, spec_path, output, write_spec)
    spec = _render_spec(output, spec_path, overrides)
    session = create_launch_session(file)
    executable = discover_browser(browser)
    scene = _build_scene(session, spec)
    job = RenderJob.create(
        file_name=session.file_name,
        source_sha256=session.source_sha256,
        scene=scene,
        spec=spec,
        strict=strict,
        zip_output=output.suffix.lower() == ".zip",
        include_resolved_spec=write_spec is not None,
    )
    result, selected = run_browser(job, executable, backend, timeout, verbose)
    figure = RenderedFigure(result, selected, job.output_format, scene.get("warnings", []))
    return _publish_figure(figure, output, write_spec, start)


_ManifestPath = Annotated[str, Field(min_length=1)]


class _BatchModel(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid", allow_inf_nan=False)

    @field_validator("*", mode="before")
    @classmethod
    def _require_value(cls, value: Any) -> Any:
        if value is None:
            raise ValueError("Omit optional fields instead of using null.")
        return value


class BatchRenderDefaults(_BatchModel):
    spec: _ManifestPath | None = None
    strict: bool = False
    overrides: FigureSpecPatch = Field(default_factory=FigureSpecPatch)


class BatchRenderJob(_BatchModel):
    file: _ManifestPath
    output: _ManifestPath
    spec: _ManifestPath | None = None
    overrides: FigureSpecPatch = Field(default_factory=FigureSpecPatch)
    writeSpec: _ManifestPath | None = None
    strict: bool | None = None


class BatchRenderManifest(_BatchModel):
    version: Literal[1] = 1
    defaults: BatchRenderDefaults = Field(default_factory=BatchRenderDefaults)
    jobs: list[BatchRenderJob] = Field(min_length=1)

    @field_validator("version", mode="before")
    @classmethod
    def _integer_version(cls, value: Any) -> Any:
        if type(value) is not int:
            raise ValueError("Batch manifest version must be integer 1.")
        return value


@dataclass(frozen=True)
class _BatchPlan:
    file: Path
    output: Path
    write_spec: Path | None
    spec: dict
    strict: bool


def _path_identity(path: Path) -> tuple[int, int] | str:
    try:
        stat = path.stat()
    except FileNotFoundError:
        # New names can still alias through a symlinked parent or case-insensitive volume.
        name = str(path.resolve())
        return name.casefold() if sys.platform in ("darwin", "win32") else name
    return stat.st_dev, stat.st_ino


def _plan_batch(path: Path) -> list[_BatchPlan]:
    manifest = BatchRenderManifest.model_validate_json(path.read_bytes())
    root = path.absolute().parent
    defaults = manifest.defaults
    specs: dict[Path, FigureSpec] = {}
    if defaults.spec:
        specs[root / defaults.spec] = load_figure_spec(root / defaults.spec)

    sources = {root / job.file for job in manifest.jobs}
    for source in sources:
        # Check readability and size without retaining the payloads for the whole batch.
        read_structure_payload(source)
    plans = []
    for index, job in enumerate(manifest.jobs, 1):
        spec_name = job.spec or defaults.spec
        base = None
        if spec_name:
            spec_path = root / spec_name
            if spec_path not in specs:
                specs[spec_path] = load_figure_spec(spec_path)
            base = specs[spec_path]
        output = root / job.output
        try:
            overrides = merge_figure_patches(defaults.overrides, job.overrides)
            spec = _merge_render_spec(output, base, overrides)
        except ValueError as exc:
            raise ValueError(f"Batch job {index}: {exc}") from exc
        plans.append(
            _BatchPlan(
                file=root / job.file,
                output=output,
                write_spec=root / job.writeSpec if job.writeSpec else None,
                spec=spec,
                strict=defaults.strict if job.strict is None else job.strict,
            )
        )

    inputs = {_path_identity(source): source for source in [path, *sources, *specs]}
    outputs = set()
    for plan in plans:
        for target in (plan.output, plan.write_spec):
            if target is None:
                continue
            identity = _path_identity(target)
            if identity in inputs:
                raise ValueError(f"Refusing to overwrite input file {inputs[identity]}.")
            if identity in outputs:
                raise ValueError(f"Duplicate batch output path: {target}")
            if not target.parent.is_dir() or (target.exists() and not target.is_file()):
                raise ValueError(f"Invalid output path: {target}")
            outputs.add(identity)
    return plans


def render_batch(
    manifest: Path,
    *,
    browser: Path | None = None,
    backend: Backend = "auto",
    timeout: float = 120,
    verbose: bool = False,
) -> dict:
    """Preflight the manifest, then publish each successful job in manifest order."""
    start = time.monotonic()
    _validate_browser_options(backend, timeout)
    plans = _plan_batch(manifest)
    results = []
    with RenderSession(
        browser=browser, backend=backend, timeout=timeout, verbose=verbose
    ) as session:
        for index, plan in enumerate(plans, 1):
            job_start = time.monotonic()
            try:
                figure = session.render_bytes(
                    read_structure_payload(plan.file),
                    filename=plan.file.name,
                    spec=plan.spec,
                    strict=plan.strict,
                    zip_output=plan.output.suffix.lower() == ".zip",
                    include_resolved_spec=plan.write_spec is not None,
                )
                results.append(_publish_figure(figure, plan.output, plan.write_spec, job_start))
            except (OSError, ValueError, RuntimeError) as exc:
                raise RuntimeError(f"Batch job {index} ({plan.file}): {exc}") from exc
    return {
        "version": 1,
        "backend": backend,
        "totalJobs": len(results),
        "elapsedMs": round((time.monotonic() - start) * 1000),
        "results": results,
    }
