"""Single-file render preflight and publication, independent of the render server."""

from __future__ import annotations

import json
import math
import os
import shutil
import sys
import time
from collections.abc import Iterator, Mapping
from contextlib import ExitStack
from pathlib import Path
from tempfile import NamedTemporaryFile
from typing import Any

from pretty_lattice.figure_spec import (
    EXPORT_FORMATS,
    FigureSpec,
    dump_figure_spec,
    load_figure_spec,
    merge_cli_overrides_into_spec,
)
from pretty_lattice.render_document import LegendDocument, RenderDocument
from pretty_lattice.render_protocol import (
    FRAME_HEADER,
    MAX_ENVELOPE_BYTES,
    MAX_RENDER_BYTES,
    Backend,
    BufferEntry,
    CrystalWorkerRequest,
    DocumentWorkerRequest,
    FontEntry,
    LegendWorkerRequest,
    RenderedFigure,
    RenderResult,
    WorkerMeta,
    WorkerRequest,
    _encode_document,
    _encode_legend,
    pack,
    unpack,
)
from pretty_lattice.render_runtime import WorkerStopping, ensure_worker, request
from pretty_lattice.server.launch_session import read_structure_payload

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
    if (
        merged.visible_component_count > 1
        and merged.export is not None
        and merged.export.composition == "separate"
        and suffix != "zip"
    ):
        raise ValueError("Separate components require -o *.zip or --combined.")
    return dump_figure_spec(merged)


def _validate_browser_options(backend: Backend, timeout: float) -> None:
    if not math.isfinite(timeout) or timeout <= 0:
        raise ValueError("--timeout must be a positive finite number.")
    if backend not in ("auto", "gpu", "software"):
        raise ValueError("--backend must be auto, gpu or software.")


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
) -> dict:
    start = time.monotonic()
    _validate_browser_options(backend, timeout)
    _check_targets(file, spec_path, output, write_spec)
    spec = _render_spec(output, spec_path, overrides)
    payload = read_structure_payload(file)
    options = CrystalWorkerRequest(
        kind="crystal",
        filename=file.name,
        spec=spec,
        strict=strict,
        zip_output=output.suffix.lower() == ".zip",
        include_resolved_spec=write_spec is not None,
        timeout=timeout,
    )
    fmt = "zip" if options.zip_output else spec["export"]["format"]
    figure = _render_via_worker(options, payload, fmt, browser, backend, verbose)
    return _publish_figure(figure, output, write_spec, start)


def render_document(
    document: RenderDocument | bytes,
    *,
    filename: str = "scene.json",
    browser: Path | None = None,
    backend: Backend = "auto",
    timeout: float = 120,
    verbose: bool = False,
    no_daemon: bool = False,
) -> RenderedFigure:
    if no_daemon:
        from pretty_lattice import render_engine

        return render_engine.render_document(
            document,
            filename=filename,
            browser=browser,
            backend=backend,
            timeout=timeout,
            verbose=verbose,
        )
    _validate_browser_options(backend, timeout)
    payload, document = _encode_document(document)
    assets = document.font_assets
    buffers = document.buffer_assets
    options = DocumentWorkerRequest(
        kind="document",
        filename=filename,
        timeout=timeout,
        documentSize=len(payload),
        buffers=[BufferEntry(sha256=key, size=len(data)) for key, data in buffers.items()],
        fonts=[FontEntry(sha256=key, size=len(data)) for key, data in assets.items()],
    )
    return _render_via_worker(
        options,
        payload,
        document.export.format,
        browser,
        backend,
        verbose,
        expected_width=document.frame.widthPx,
        expected_height=document.frame.heightPx,
        allow_expanded_frame=document.legend is not None,
        fonts=tuple(assets.values()),
        buffers=tuple(buffers.values()),
    )


def render_legend(
    document: LegendDocument | bytes,
    *,
    filename: str = "legend.json",
    browser: Path | None = None,
    backend: Backend = "auto",
    timeout: float = 120,
    verbose: bool = False,
    no_daemon: bool = False,
) -> RenderedFigure:
    if no_daemon:
        from pretty_lattice import render_engine

        return render_engine.render_legend(
            document,
            filename=filename,
            browser=browser,
            backend=backend,
            timeout=timeout,
            verbose=verbose,
        )
    _validate_browser_options(backend, timeout)
    payload, document = _encode_legend(document)
    assets = document.font_assets
    options = LegendWorkerRequest(
        kind="legend",
        filename=filename,
        timeout=timeout,
        documentSize=len(payload),
        fonts=[FontEntry(sha256=key, size=len(data)) for key, data in assets.items()],
    )
    return _render_via_worker(
        options,
        payload,
        document.export.format,
        browser,
        backend,
        verbose,
        fonts=tuple(assets.values()),
    )


def _render_via_worker(
    options: WorkerRequest,
    payload: bytes,
    fmt: str,
    browser: Path | None,
    backend: Backend,
    verbose: bool,
    *,
    expected_width: int | None = None,
    expected_height: int | None = None,
    allow_expanded_frame: bool = False,
    fonts: tuple[bytes, ...] = (),
    buffers: tuple[bytes, ...] = (),
) -> RenderedFigure:
    body = pack(options.model_dump_json().encode(), payload, *fonts, *buffers)
    executable = discover_browser(browser)

    def submit() -> bytes:
        try:
            state = ensure_worker(executable, backend)
        except (RuntimeError, OSError) as exc:
            raise RuntimeError(f"Could not start worker: {exc} Try --no-daemon.") from exc
        if verbose:
            print(f"Rendering via worker {state['pid']} ({backend})", file=sys.stderr)
        # Queue time is independent of the per-job browser timeout.
        return request(
            state,
            "render",
            body,
            timeout=None,
            limit=FRAME_HEADER + MAX_ENVELOPE_BYTES + MAX_RENDER_BYTES,
        )

    try:
        response = submit()
    except (ConnectionRefusedError, WorkerStopping):
        # Idle expiry can race the health probe. Never replay an accepted job.
        response = submit()
    metadata, data = unpack(response)
    meta = WorkerMeta.model_validate_json(metadata)
    if len(data) > MAX_RENDER_BYTES or (backend != "auto" and meta.backend != backend):
        raise ValueError("Unexpected render worker result.")
    result = RenderResult.validate(
        data,
        meta.mimeType,
        meta,
        fmt,
        options.kind == "crystal" and options.include_resolved_spec,
        kind=options.kind,
        expected_width=expected_width,
        expected_height=expected_height,
        allow_expanded_frame=allow_expanded_frame,
    )
    if backend == "auto" and meta.backend == "software":
        print("WebGL2 initialization failed. Retried with SwiftShader.", file=sys.stderr)
    return RenderedFigure(result, meta.backend, fmt, meta.sceneWarnings)
