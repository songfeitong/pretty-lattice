from __future__ import annotations

import json
import math
import os
import shutil
import signal
import subprocess
import sys
import threading
import time
from collections.abc import Callable, Iterator, Mapping
from contextlib import ExitStack, contextmanager, suppress
from dataclasses import dataclass, replace
from pathlib import Path
from tempfile import NamedTemporaryFile, TemporaryDirectory
from typing import TYPE_CHECKING, Annotated, Any, Literal

import uvicorn
from pydantic import BaseModel, ConfigDict, Field, field_validator

from pretty_lattice.figure_spec import (
    EXPORT_FORMATS,
    FigureSpec,
    dump_figure_spec,
    load_figure_spec,
    merge_cli_overrides_into_spec,
)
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

Backend = Literal["auto", "gpu", "software"]
_BROWSER_NAMES = (
    "google-chrome",
    "chromium",
    "chromium-browser",
    "microsoft-edge",
    "brave-browser",
)


def _system_browsers() -> Iterator[Path]:
    if sys.platform == "darwin":
        for name in ("Google Chrome", "Chromium", "Microsoft Edge", "Brave Browser"):
            for root in (Path("/Applications"), Path.home() / "Applications"):
                yield root / f"{name}.app" / "Contents/MacOS" / name
    elif sys.platform == "win32":
        for relative in (
            "Google/Chrome/Application/chrome.exe",
            "Chromium/Application/chrome.exe",
            "Microsoft/Edge/Application/msedge.exe",
            "BraveSoftware/Brave-Browser/Application/brave.exe",
        ):
            for key in ("PROGRAMFILES", "PROGRAMFILES(X86)", "LOCALAPPDATA"):
                if root := os.environ.get(key):
                    yield Path(root) / relative
    else:
        for name in _BROWSER_NAMES:
            yield Path("/usr/bin") / name
            yield Path("/snap/bin") / name


def discover_browser(browser: Path | None = None) -> Path:
    configured = browser or os.environ.get("PRETTY_LATTICE_BROWSER")
    if configured:
        path = Path(configured).expanduser()
        if not path.is_file() or not os.access(path, os.X_OK):
            raise ValueError(
                f"Browser is not executable: {path}. Check --browser or PRETTY_LATTICE_BROWSER."
            )
        return path.absolute()
    for path in _system_browsers():
        if path.is_file() and os.access(path, os.X_OK):
            return path
    names = ("chrome", "chromium", "msedge", "brave") if os.name == "nt" else _BROWSER_NAMES
    for name in names:
        if found := shutil.which(name):
            return Path(found)
    raise ValueError(
        "No Chromium browser found. Install Chrome, Chromium, Edge or Brave, "
        "or specify its executable with --browser or PRETTY_LATTICE_BROWSER."
    )


def _launch_browser(
    browser: Path, profile: str, backend: Backend, url: str, verbose: bool
) -> subprocess.Popen:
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
    return subprocess.Popen(
        [*args, url],
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=None if verbose else subprocess.DEVNULL,
        start_new_session=os.name != "nt",
        creationflags=subprocess.CREATE_NEW_PROCESS_GROUP if os.name == "nt" else 0,
    )


def _stop_browser(process: subprocess.Popen) -> None:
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
        process = _launch_browser(browser, profile, backend, url, verbose)
        try:
            return _wait_for_result(job, process, deadline)
        finally:
            job.cancel()
            _stop_browser(process)


def _wait_for_result(
    job: RenderJob, process: subprocess.Popen, deadline: float
) -> RenderResult | RenderError:
    while True:
        interval = min(0.05, _remaining(deadline))
        try:
            return job.wait(interval)
        except TimeoutError:
            status = process.poll()
            if status is not None and not job.done():
                raise RuntimeError(
                    f"Browser exited before rendering (exit code {status})."
                ) from None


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
) -> tuple[RenderResult, Backend]:
    deadline = time.monotonic() + timeout
    selected = "gpu" if backend == "auto" else backend
    outcome = attempt(job, selected, deadline)
    if (
        backend == "auto"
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
    return outcome, selected


def _build_scene(session: LaunchSession, spec: dict) -> dict:
    from pretty_lattice.structures.readers import read_structure_bytes
    from pretty_lattice.structures.scene_builder import build_scene_spec

    structure = read_structure_bytes(session.payload, filename=session.file_name)
    return build_scene_spec(structure, options=_scene_options(spec))


def _scene_options(spec: dict) -> SceneBuildOptions:
    from pretty_lattice.structures.scene_builder import SceneBuildOptions
    from pretty_lattice.structures.schema import parse_bond_cutoff_overrides

    bonding = spec.get("bonding", {})
    cutoffs = parse_bond_cutoff_overrides(json.dumps(bonding.get("cutoffs", {})))
    visibility = spec.get("display", {}).get("visibility", {})
    style = spec.get("style", {})
    # Keep in sync with launchUploadOptionsForSpec in useLaunchSession.ts.
    needs_connectivity = (
        bonding.get("algorithm")
        or cutoffs
        or any(visibility.get(key) for key in ("bonds", "polyhedra", "oneHopBondedAtoms"))
        or style.get("bondFamilies")
        or style.get("bonds")
    )
    return SceneBuildOptions(
        bond_algorithm=bonding.get("algorithm"),
        bond_cutoff_overrides=cutoffs,
        connectivity="always" if needs_connectivity else "auto",
    )


def _same_path(first: Path, second: Path) -> bool:
    return first.resolve() == second.resolve() or (
        first.exists() and second.exists() and first.samefile(second)
    )


def _check_targets(file: Path, spec: Path | None, output: Path, write_spec: Path | None) -> None:
    for target in (output, write_spec):
        if target is None:
            continue
        for source in (file, spec):
            if source is not None and _same_path(source, target):
                raise ValueError(f"Refusing to overwrite input file {source}.")
        if not target.parent.is_dir() or (target.exists() and not target.is_file()):
            raise ValueError(f"Invalid output path: {target}")
    if write_spec is not None and _same_path(output, write_spec):
        raise ValueError("--write-spec and --output must be different paths.")


def _publish(outputs: Mapping[Path, bytes]) -> None:
    # Finish every write before replacing either destination.
    staged: dict[Path, Path] = {}
    with ExitStack() as cleanup:
        for path, data in outputs.items():
            with NamedTemporaryFile(dir=path.parent, delete=False) as stream:
                temporary = Path(stream.name)
                cleanup.callback(temporary.unlink, missing_ok=True)
                stream.write(data)
                stream.flush()
                os.fsync(stream.fileno())
                staged[path] = temporary
        for path, temporary in staged.items():
            os.replace(temporary, path)


def _render_spec(output: Path, spec_path: Path | None, overrides: Mapping[str, Any]) -> dict:
    base = load_figure_spec(spec_path) if spec_path else None
    return _merge_render_spec(output, base, overrides)


def _merge_render_spec(output: Path, base: FigureSpec | None, overrides: Mapping[str, Any]) -> dict:
    export = dict(overrides.get("export", {}))
    suffix = output.suffix.lower().removeprefix(".")
    if suffix == "jpeg":
        suffix = "jpg"
    if suffix in EXPORT_FORMATS:
        if export.get("format", suffix) != suffix:
            raise ValueError("--format conflicts with the output extension.")
        export["format"] = suffix
    elif suffix == "zip":
        export.setdefault("format", (base.export.format if base and base.export else None) or "png")
    elif "format" not in export:
        raise ValueError("Use a .png, .jpg, .jpeg, .pdf or .zip output path, or specify --format.")

    merged = merge_cli_overrides_into_spec(base, {**overrides, "export": export})
    spec = dump_figure_spec(merged)
    settings = spec["export"]
    components = {"structure": True, **settings.get("components", {})}
    count = sum(components.values())
    if not count:
        raise ValueError("Select at least one export component.")
    if count > 1 and not settings.get("combineComponents", True) and suffix != "zip":
        raise ValueError("Separate components require -o *.zip or --combined.")
    # Exact camera states encode orientation in both vectors. Only the TS resolver
    # has the lattice basis needed to rotate the secondary vector for a new roll.
    if "state" in spec.get("camera", {}) and "roll" in overrides.get("camera", {}):
        spec["camera"]["roll"] = overrides["camera"]["roll"]
    return spec


def _validate_browser_options(backend: Backend, timeout: float) -> None:
    if not math.isfinite(timeout) or timeout <= 0:
        raise ValueError("--timeout must be a positive finite number.")
    if backend not in ("auto", "gpu", "software"):
        raise ValueError("--backend must be auto, gpu or software.")


def render_file(
    file: Path,
    output: Path,
    *,
    overrides: Mapping[str, Any],
    spec_path: Path | None = None,
    strict: bool = False,
    fit: bool = False,
    write_spec: Path | None = None,
    browser: Path | None = None,
    backend: Backend = "auto",
    timeout: float = 120,
    verbose: bool = False,
    no_daemon: Literal[True] = True,
) -> dict:
    if not no_daemon:
        raise ValueError("Daemon rendering is unavailable. Use RenderSession for reuse.")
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
        fit_to_aspect=fit,
        include_resolved_spec=write_spec is not None,
    )
    result, selected = run_browser(job, executable, backend, timeout, verbose)
    figure = RenderedFigure(result, selected, job.output_format, scene.get("warnings", []))
    return _publish_figure(figure, output, write_spec, start)


def _publish_figure(
    figure: RenderedFigure, output: Path, write_spec: Path | None, start: float
) -> dict:
    meta = figure.result.meta
    outputs = {output: figure.result.data}
    if write_spec is not None:
        outputs[write_spec] = (json.dumps(meta.resolvedSpec, indent=2) + "\n").encode()
    _publish(outputs)
    return {
        "file": str(output),
        "format": figure.output_format,
        "width": meta.width,
        "height": meta.height,
        "backend": figure.backend,
        "webglRenderer": meta.webglRenderer,
        "warnings": [*figure.scene_warnings, *(w.model_dump() for w in meta.warnings)],
        "elapsedMs": round((time.monotonic() - start) * 1000),
        "writtenSpec": str(write_spec) if write_spec else None,
    }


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
    fit: bool = False


class BatchRenderJob(_BatchModel):
    file: _ManifestPath
    output: _ManifestPath
    spec: _ManifestPath | None = None
    overrides: FigureSpec = Field(default_factory=FigureSpec)
    writeSpec: _ManifestPath | None = None
    strict: bool | None = None
    fit: bool | None = None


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
    fit: bool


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
            spec = _merge_render_spec(output, base, dump_figure_spec(job.overrides))
        except ValueError as exc:
            raise ValueError(f"Batch job {index}: {exc}") from exc
        plans.append(
            _BatchPlan(
                file=root / job.file,
                output=output,
                write_spec=root / job.writeSpec if job.writeSpec else None,
                spec=spec,
                strict=defaults.strict if job.strict is None else job.strict,
                fit=defaults.fit if job.fit is None else job.fit,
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
                    fit=plan.fit,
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
