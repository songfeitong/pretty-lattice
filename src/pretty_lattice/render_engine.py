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
from collections.abc import Iterator, Mapping
from contextlib import ExitStack, contextmanager, suppress
from dataclasses import replace
from pathlib import Path
from tempfile import NamedTemporaryFile, TemporaryDirectory
from typing import Any, Literal

import uvicorn

from pretty_lattice.figure_spec import (
    EXPORT_FORMATS,
    dump_figure_spec,
    load_figure_spec,
    merge_cli_overrides_into_spec,
)
from pretty_lattice.server.app import create_app, resolve_static_root
from pretty_lattice.server.launch_session import LaunchSession, create_launch_session
from pretty_lattice.server.launcher import DEFAULT_HOST, bind_listening_socket
from pretty_lattice.server.render_job import RenderError, RenderJob, RenderResult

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
def _serve(job: RenderJob, deadline: float, verbose: bool) -> Iterator[str]:
    root = resolve_static_root()
    if root is None:
        raise ValueError(
            "Web assets missing. Reinstall pretty-lattice or run 'cd web && bun run build'."
        )
    app = create_app(static_root=root, render_job=job, prewarm_structure_stack=False)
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
            yield f"http://{DEFAULT_HOST}:{port}/render#{job.token}"
        finally:
            job.cancel()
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
        finally:
            job.cancel()
            _stop_browser(process)


def run_browser(
    job: RenderJob, browser: Path, backend: Backend, timeout: float, verbose: bool
) -> tuple[RenderResult, Backend]:
    deadline = time.monotonic() + timeout
    selected = "gpu" if backend == "auto" else backend
    outcome = _attempt(job, browser, selected, deadline, verbose)
    if (
        backend == "auto"
        and isinstance(outcome, RenderError)
        and outcome.stage == "render"
        and outcome.code == "webgl2-context-creation-failed"
    ):
        print("WebGL2 initialization failed. Retrying with SwiftShader.", file=sys.stderr)
        selected = "software"
        outcome = _attempt(replace(job), browser, selected, deadline, verbose)
    if isinstance(outcome, RenderError):
        code = f" ({outcome.code})" if outcome.code else ""
        raise RuntimeError(f"{outcome.stage}{code}: {outcome.message}")
    return outcome, selected


def _build_scene(session: LaunchSession, spec: dict) -> dict:
    from pretty_lattice.structures.readers import read_structure_bytes
    from pretty_lattice.structures.scene_builder import SceneBuildOptions, build_scene_spec
    from pretty_lattice.structures.schema import parse_bond_cutoff_overrides

    structure = read_structure_bytes(session.payload, filename=session.file_name)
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
    return build_scene_spec(
        structure,
        options=SceneBuildOptions(
            bond_algorithm=bonding.get("algorithm"),
            bond_cutoff_overrides=cutoffs,
            connectivity="always" if needs_connectivity else "auto",
        ),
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
) -> dict:
    start = time.monotonic()
    if not math.isfinite(timeout) or timeout <= 0:
        raise ValueError("--timeout must be a positive finite number.")
    if backend not in ("auto", "gpu", "software"):
        raise ValueError("--backend must be auto, gpu or software.")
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
    meta = result.meta
    outputs = {output: result.data}
    if write_spec is not None:
        outputs[write_spec] = (json.dumps(meta.resolvedSpec, indent=2) + "\n").encode()
    _publish(outputs)
    return {
        "file": str(output),
        "format": job.output_format,
        "width": meta.width,
        "height": meta.height,
        "backend": selected,
        "webglRenderer": meta.webglRenderer,
        "warnings": [*scene.get("warnings", []), *(w.model_dump() for w in meta.warnings)],
        "elapsedMs": round((time.monotonic() - start) * 1000),
        "writtenSpec": str(write_spec) if write_spec else None,
    }
