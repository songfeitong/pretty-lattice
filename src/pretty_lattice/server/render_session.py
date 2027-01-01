from __future__ import annotations

import secrets
import sys
import threading
from concurrent.futures import CancelledError
from contextlib import ExitStack
from enum import StrEnum, auto
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import TYPE_CHECKING, Self

from pretty_lattice.render_protocol import Backend, RenderedFigure
from pretty_lattice.server.render_cache import RenderCache
from pretty_lattice.server.render_job import RenderError, RenderJob, RenderResult
from pretty_lattice.structures.contract import MAX_STRUCTURE_UPLOAD_BYTES

if TYPE_CHECKING:
    from pretty_lattice.render_document import LegendDocument, RenderDocument
    from pretty_lattice.render_engine import _Browser


class SessionState(StrEnum):
    STARTING = auto()
    READY = auto()
    BUSY = auto()
    RECOVERING = auto()
    DRAINING = auto()
    STOPPED = auto()


class RenderSession:
    """Single-flight renderer with a lazy server and a replaceable browser."""

    heartbeat = 15.0

    def __init__(
        self,
        browser: Path | None = None,
        *,
        backend: Backend = "auto",
        timeout: float = 120,
        verbose: bool = False,
    ):
        from pretty_lattice.render_engine import _validate_browser_options

        _validate_browser_options(backend, timeout)
        self.token = secrets.token_urlsafe(32)
        self.backend = backend
        self._effective_backend: Backend | None = None
        self.timeout = timeout
        self.verbose = verbose
        self._browser = browser
        self._executable: Path | None = None
        self._server = ExitStack()
        self._url: str | None = None
        self._chrome = ExitStack()
        self._running: _Browser | None = None
        self._cache = RenderCache()
        self._serial = threading.RLock()
        self._condition = threading.Condition()
        self._generation = 0
        self._job: RenderJob | None = None
        self._dispatched = False
        self._state = SessionState.STARTING

    def __enter__(self) -> Self:
        self._check_open()
        return self

    def __exit__(self, *exc_info: object) -> None:
        self.close()

    @property
    def state(self) -> SessionState:
        with self._condition:
            return self._state

    @property
    def closing(self) -> bool:
        return self.state in (SessionState.DRAINING, SessionState.STOPPED)

    def _check_open(self) -> None:
        if self.closing:
            raise RuntimeError("Render session is closed.")

    def next_job(self) -> RenderJob | None:
        with self._condition:
            generation = self._generation
            self._condition.wait_for(
                lambda: (
                    self.closing
                    or generation != self._generation
                    or (self._job is not None and not self._dispatched)
                ),
                timeout=self.heartbeat,
            )
            # A poll left behind by a dead browser must never take its successor's job.
            if self.closing or generation != self._generation or self._job is None:
                return None
            if self._dispatched or self._job.done():
                return None
            self._dispatched = True
            return self._job

    def active_job(self) -> RenderJob | None:
        with self._condition:
            return self._job if self._dispatched and not self.closing else None

    def render_bytes(
        self,
        payload: bytes,
        *,
        filename: str,
        spec: dict,
        strict: bool = False,
        zip_output: bool = False,
        include_resolved_spec: bool = False,
        cancelled: threading.Event | None = None,
    ) -> RenderedFigure:
        """Render structure bytes using a validated, merged FigureSpec."""
        from pretty_lattice.render_engine import _scene_options

        with self._serial:
            self._check_open()
            if not payload or len(payload) > MAX_STRUCTURE_UPLOAD_BYTES:
                raise ValueError(f"Invalid structure file size: {filename}")
            scene = self._cache.scene(payload, filename, _scene_options(spec))
            job = RenderJob.create(
                file_name=filename,
                source_sha256=scene.source_sha256,
                scene=scene,
                spec=spec,
                strict=strict,
                zip_output=zip_output,
                include_resolved_spec=include_resolved_spec,
                cancelled=cancelled,
            )
            result, selected = self.render_job(job)
            return RenderedFigure(
                result, selected, job.output_format, [w.copy() for w in scene.warnings]
            )

    def render_document(
        self,
        document: RenderDocument | bytes,
        *,
        filename: str = "scene.json",
        cancelled: threading.Event | None = None,
        raw_document: bytes | None = None,
    ) -> RenderedFigure:
        """Keep raw worker JSON and its verified font and buffer assets on one active job."""
        with self._serial:
            self._check_open()
            job = RenderJob.document(
                document, file_name=filename, cancelled=cancelled, raw_document=raw_document
            )
            result, selected = self.render_job(job)
            return RenderedFigure(result, selected, job.output_format, [])

    def render_legend(
        self,
        document: LegendDocument | bytes,
        *,
        filename: str = "legend.json",
        cancelled: threading.Event | None = None,
        raw_document: bytes | None = None,
    ) -> RenderedFigure:
        """Render a standalone LegendDocument in the active browser session."""
        with self._serial:
            self._check_open()
            job = RenderJob.legend(
                document, file_name=filename, cancelled=cancelled, raw_document=raw_document
            )
            result, selected = self.render_job(job)
            return RenderedFigure(result, selected, job.output_format, [])

    def render_job(self, job: RenderJob) -> tuple[RenderResult, Backend]:
        from pretty_lattice.render_engine import _run_with_fallback

        with self._serial:
            self._check_open()
            if job.done():
                raise ValueError("Render job already closed.")
            result, selected = _run_with_fallback(
                job,
                self.backend,
                self.timeout,
                self._attempt,
                effective_backend=self._effective_backend,
            )
            self._effective_backend = selected
            return result, selected

    def _start_browser(self, backend: Backend, deadline: float) -> None:
        from pretty_lattice import render_engine as engine

        if self._executable is None:
            self._executable = engine.discover_browser(self._browser)
        if self._url is None:
            self._url = self._server.enter_context(engine._serve(self, deadline, self.verbose))
        engine._remaining(deadline)
        if self.verbose:
            print(f"Launching {self._executable} ({backend})", file=sys.stderr)
        profile = self._chrome.enter_context(TemporaryDirectory(prefix="prl-render-"))
        self._running = engine._launch_browser(
            self._executable, profile, backend, self._url, self.verbose
        )
        self._chrome.callback(engine._stop_browser, self._running)
        with self._condition:
            self._check_open()
            self._state = SessionState.READY

    def _recycle(self) -> None:
        with self._condition:
            if not self.closing:
                self._state = SessionState.RECOVERING
        self._running = None
        self._chrome.close()
        with self._condition:
            self._generation += 1
            self._condition.notify_all()

    def _attempt(
        self, job: RenderJob, backend: Backend, deadline: float
    ) -> RenderResult | RenderError:
        from pretty_lattice.render_engine import _wait_for_result

        recycle = True
        try:
            self._check_open()
            if job.cancelled is not None and job.cancelled.is_set():
                raise CancelledError
            if self._running is not None and self._running.process.poll() is not None:
                self._recycle()
            if self._running is None:
                self._start_browser(backend, deadline)
            with self._condition:
                self._check_open()
                if self._state != SessionState.READY or self._running is None:
                    raise RuntimeError("Render worker is not ready.")
                self._state = SessionState.BUSY
                self._job = job
                self._dispatched = False
                self._condition.notify_all()
            outcome = _wait_for_result(job, self._running, deadline)
            recycle = isinstance(outcome, RenderError)
            return outcome
        except CancelledError as exc:
            raise RuntimeError("Render session closed during rendering.") from exc
        finally:
            with self._condition:
                job.cancel()
                self._job = None
                if not self.closing and not recycle:
                    self._state = SessionState.READY
            if recycle:
                self._recycle()

    def close(self) -> None:
        with self._condition:
            if self._state == SessionState.STOPPED:
                return
            self._state = SessionState.DRAINING
            if self._job is not None:
                self._job.cancel()
            self._condition.notify_all()
        with self._serial:
            try:
                self._recycle()
            finally:
                self._server.close()
                self._cache.clear()
                with self._condition:
                    self._state = SessionState.STOPPED
