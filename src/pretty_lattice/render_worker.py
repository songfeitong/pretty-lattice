"""Detached, single-session renderer. The CLI and browser use separate servers."""

from __future__ import annotations

import argparse
import asyncio
import hmac
import json
import math
import os
import secrets
import threading
import time
from collections.abc import Callable
from contextlib import suppress
from pathlib import Path

import uvicorn
from fastapi import Depends, FastAPI, HTTPException, Request, Response
from pydantic import ValidationError

from pretty_lattice.render_client import _publish, discover_browser
from pretty_lattice.render_protocol import (
    FRAME_HEADER,
    MAX_DOCUMENT_BYTES,
    MAX_DOCUMENT_PAYLOAD_BYTES,
    MAX_ENVELOPE_BYTES,
    MAX_QUEUED_DOCUMENT_BYTES,
    PROTOCOL_VERSION,
    WORKER_REQUEST,
    WorkerMeta,
    WorkerRequest,
    pack,
)
from pretty_lattice.render_runtime import fingerprint, idle_seconds, remove_state, runtime_dir
from pretty_lattice.server.launcher import DEFAULT_HOST, bind_listening_socket
from pretty_lattice.server.render_session import RenderSession
from pretty_lattice.structures.contract import MAX_STRUCTURE_UPLOAD_BYTES

MAX_QUEUED = 16
MAX_ERROR_BYTES = 4096


def _error_detail(exc: Exception) -> str:
    if isinstance(exc, ValidationError):
        count = exc.error_count()
        message = f"{exc.title}: {count} validation error{'s' if count != 1 else ''}"
        # Pydantic materializes the entire error list, even if only a slice is needed.
        if count <= 8:
            for error in exc.errors(include_input=False, include_url=False, include_context=False):
                path = ".".join(map(str, error["loc"]))
                message += f"\n{path}: {error['msg']}"
    else:
        message = str(exc)
    message = message[:MAX_ERROR_BYTES]
    while len(json.dumps({"detail": message}, ensure_ascii=False).encode()) > MAX_ERROR_BYTES:
        message = message[: len(message) // 2] + "…"
    return message


async def _read_request(
    request: Request, reserve: Callable[[int], None], available: int
) -> tuple[WorkerRequest, bytes]:
    length = int(request.headers.get("content-length", "0"))
    if length < 0:
        raise ValueError("Invalid content length.")
    minimum_payload = length - FRAME_HEADER - MAX_ENVELOPE_BYTES
    max_payload = MAX_DOCUMENT_PAYLOAD_BYTES
    if minimum_payload > max_payload:
        raise HTTPException(413, "Worker request too large.")
    if minimum_payload > max(available, MAX_STRUCTURE_UPLOAD_BYTES):
        raise HTTPException(503, "worker-busy")
    # Hold capacity while waiting for the frame to identify the kind and exact size.
    reserve(min(length, max_payload, available))

    envelope = bytearray()
    payload = bytearray()
    offset = FRAME_HEADER
    options = None
    expected = None
    async for chunk in request.stream():
        data = memoryview(chunk)
        if options is None:
            if len(envelope) < FRAME_HEADER:
                take = FRAME_HEADER - len(envelope)
                envelope.extend(data[:take])
                data = data[take:]
                if len(envelope) < FRAME_HEADER:
                    continue
                size = int.from_bytes(envelope)
                if not 0 < size <= MAX_ENVELOPE_BYTES:
                    raise ValueError("Invalid render message length.")
                offset += size
            take = offset - len(envelope)
            envelope.extend(data[:take])
            if len(envelope) < offset:
                continue
            options = WORKER_REQUEST.validate_json(envelope[FRAME_HEADER:])
            if options.kind in ("document", "legend"):
                if options.documentSize > MAX_DOCUMENT_BYTES:
                    raise HTTPException(413, "Document too large.")
                expected = options.payload_size
                if "content-length" in request.headers and length != offset + expected:
                    raise ValueError("Content length does not match document and asset manifest.")
                # Charge the full manifest before buffering even a chunked body.
                reserve(expected)
            else:
                reserve(0)
            del envelope
            data = data[take:]

        size = len(payload) + len(data)
        if expected is not None:
            if size > expected:
                raise ValueError("Trailing bytes after document and assets.")
        elif max(length - offset, size) > MAX_STRUCTURE_UPLOAD_BYTES:
            raise HTTPException(413, "Structure too large.")
        payload.extend(data)
    if options is None or not payload:
        raise ValueError("Invalid render message length.")
    if expected is not None and len(payload) != expected:
        raise ValueError("Truncated document or asset data.")
    return options, bytes(payload)


class Worker:
    def __init__(self, session: RenderSession, state: dict):
        self.session = session
        self.state = state
        self.started = self.last_used = time.monotonic()
        self.draining = False
        self.pending = self.served = 0
        self.queued_document_bytes = 0
        self.serial = asyncio.Lock()

    def app(self) -> FastAPI:
        async def authenticate(request: Request) -> None:
            auth = request.headers.get("authorization", "")
            if not hmac.compare_digest(auth.encode(), f"Bearer {self.state['cliToken']}".encode()):
                raise HTTPException(403, "Invalid worker token.")

        app = FastAPI(openapi_url=None, dependencies=[Depends(authenticate)])
        app.get("/api/worker/health")(self.health)
        app.post("/api/worker/shutdown")(self.shutdown)
        app.post("/api/worker/render")(self.render)
        return app

    async def health(self) -> dict:
        public = {k: v for k, v in self.state.items() if k != "cliToken"}
        return {
            **public,
            "status": "draining" if self.draining else "running",
            "uptimeSeconds": round(time.monotonic() - self.started, 3),
            "jobsServed": self.served,
            "pending": self.pending,
        }

    async def shutdown(self) -> dict:
        self.draining = True
        return {"status": "draining"}

    def should_exit(self) -> bool:
        if self.pending:
            return False
        if time.monotonic() - self.last_used >= self.state["idleTimeoutSeconds"]:
            self.draining = True
        return self.draining

    async def render(self, request: Request) -> Response:
        if self.draining:
            raise HTTPException(503, "worker-stopping")
        if self.pending >= MAX_QUEUED + 1:
            raise HTTPException(503, "worker-busy")
        reserved = 0

        def reserve(size: int) -> None:
            nonlocal reserved
            total = self.queued_document_bytes - reserved + size
            if total > MAX_QUEUED_DOCUMENT_BYTES:
                raise HTTPException(503, "worker-busy")
            self.queued_document_bytes = total
            reserved = size

        self.pending += 1
        try:
            async with asyncio.timeout(10):
                available = MAX_QUEUED_DOCUMENT_BYTES - self.queued_document_bytes
                options, payload = await _read_request(request, reserve, available)
            return await self._enqueue(request, options, payload, reserve)
        except ValueError as exc:
            raise HTTPException(400, _error_detail(exc)) from exc
        except (OSError, RuntimeError) as exc:
            raise HTTPException(500, _error_detail(exc)) from exc
        finally:
            reserve(0)
            self.pending -= 1
            self.last_used = time.monotonic()

    async def _enqueue(
        self,
        request: Request,
        options: WorkerRequest,
        payload: bytes,
        reserve: Callable[[int], None],
    ) -> Response:
        cancelled = threading.Event()
        active = False

        def render():
            if options.kind == "document":
                raw_document, document = options.decode_raw(payload)
                return self.session.render_document(
                    document,
                    filename=options.filename,
                    cancelled=cancelled,
                    raw_document=raw_document,
                )
            if options.kind == "legend":
                raw_document, document = options.decode_raw(payload)
                return self.session.render_legend(
                    document,
                    filename=options.filename,
                    cancelled=cancelled,
                    raw_document=raw_document,
                )
            return self.session.render_bytes(
                payload, cancelled=cancelled, **options.model_dump(exclude={"timeout", "kind"})
            )

        async def run() -> Response:
            nonlocal active
            # asyncio.Lock admits waiters in FIFO order. Keep the slot until the
            # render thread has recycled any browser interrupted by a disconnect.
            async with self.serial:
                active = True
                reserve(0)
                self.session.timeout = options.timeout
                figure = await asyncio.to_thread(render)
                self.served += 1
                meta = WorkerMeta(
                    **figure.result.meta.model_dump(),
                    backend=figure.backend,
                    sceneWarnings=figure.scene_warnings,
                )
                return Response(
                    pack(meta.model_dump_json().encode(), figure.result.data),
                    media_type="application/octet-stream",
                    headers={"Cache-Control": "no-store"},
                )

        job = asyncio.create_task(run())
        disconnected = asyncio.create_task(request.receive())
        try:
            await asyncio.wait((job, disconnected), return_when=asyncio.FIRST_COMPLETED)
            if job.done():
                return await job
            cancelled.set()
            if not active:
                job.cancel()
            with suppress(asyncio.CancelledError, RuntimeError, ValueError, OSError):
                await job
            return Response(status_code=499)
        finally:
            disconnected.cancel()
            if not job.done():
                cancelled.set()
                if not active:
                    job.cancel()


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--browser", type=Path)
    parser.add_argument("--backend", choices=["auto", "gpu", "software"], default="auto")
    parser.add_argument("--idle-timeout", type=float)
    parser.add_argument("--fingerprint")
    args = parser.parse_args()
    idle = idle_seconds() if args.idle_timeout is None else args.idle_timeout
    if not math.isfinite(idle) or idle <= 0:
        parser.error("--idle-timeout must be positive and finite.")
    browser = discover_browser(args.browser)
    key = fingerprint(browser, args.backend, idle)
    if args.fingerprint and key != args.fingerprint:
        parser.error("Worker fingerprint changed during startup.")
    path = runtime_dir() / f"{key}.json"
    sock, port = bind_listening_socket(DEFAULT_HOST, 0)
    state = {
        "version": PROTOCOL_VERSION,
        "generation": secrets.token_hex(16),
        "fingerprint": key,
        "pid": os.getpid(),
        "port": port,
        "cliToken": secrets.token_urlsafe(32),
        "backend": args.backend,
        "browser": str(browser),
        "startedAt": time.time(),
        "idleTimeoutSeconds": idle,
    }
    try:
        with sock, RenderSession(browser, backend=args.backend) as session:
            worker = Worker(session, state)

            class Server(uvicorn.Server):
                async def on_tick(self, counter: int) -> bool:
                    return worker.should_exit() or await super().on_tick(counter)

            config = uvicorn.Config(worker.app(), access_log=False, ws="none", log_level="warning")
            sock.listen()
            _publish({path: json.dumps(state).encode()})
            Server(config).run(sockets=[sock])
    finally:
        remove_state(path, state["generation"])


if __name__ == "__main__":
    main()
