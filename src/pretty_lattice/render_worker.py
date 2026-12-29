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
from contextlib import suppress
from pathlib import Path

import uvicorn
from fastapi import Depends, FastAPI, HTTPException, Request, Response

from pretty_lattice.render_client import _publish, discover_browser
from pretty_lattice.render_protocol import (
    FRAME_HEADER,
    MAX_DOCUMENT_BYTES,
    MAX_ENVELOPE_BYTES,
    MAX_QUEUED_DOCUMENT_BYTES,
    PROTOCOL_VERSION,
    WORKER_REQUEST,
    WorkerMeta,
    WorkerRequest,
    pack,
    unpack,
)
from pretty_lattice.render_runtime import fingerprint, idle_seconds, remove_state, runtime_dir
from pretty_lattice.server.launcher import DEFAULT_HOST, bind_listening_socket
from pretty_lattice.server.render_session import RenderSession
from pretty_lattice.server.routes import _read_bounded_body
from pretty_lattice.structures.contract import MAX_STRUCTURE_UPLOAD_BYTES

MAX_QUEUED = 16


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
        self.pending += 1
        try:
            async with asyncio.timeout(10):
                body = await _read_bounded_body(
                    request,
                    max_bytes=FRAME_HEADER + MAX_ENVELOPE_BYTES + MAX_DOCUMENT_BYTES,
                    message="Worker request too large.",
                )
            metadata, payload = unpack(body)
            del body
            options = WORKER_REQUEST.validate_json(metadata)
            del metadata
            if options.kind == "document":
                if len(payload) > MAX_DOCUMENT_BYTES:
                    raise HTTPException(413, "Document too large.")
            elif len(payload) > MAX_STRUCTURE_UPLOAD_BYTES:
                raise HTTPException(413, "Structure too large.")
            return await self._enqueue(request, options, payload)
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from exc
        except (OSError, RuntimeError) as exc:
            raise HTTPException(500, str(exc)) from exc
        finally:
            self.pending -= 1
            self.last_used = time.monotonic()

    async def _enqueue(self, request: Request, options: WorkerRequest, payload: bytes) -> Response:
        reserved = len(payload) if options.kind == "document" else 0
        if self.queued_document_bytes + reserved > MAX_QUEUED_DOCUMENT_BYTES:
            raise HTTPException(503, "worker-busy")
        self.queued_document_bytes += reserved
        cancelled = threading.Event()
        active = False

        async def run() -> Response:
            nonlocal active, reserved
            # asyncio.Lock admits waiters in FIFO order. Keep the slot until the
            # render thread has recycled any browser interrupted by a disconnect.
            async with self.serial:
                active = True
                self.queued_document_bytes -= reserved
                reserved = 0
                self.session.timeout = options.timeout
                figure = await asyncio.to_thread(
                    self.session.render_document
                    if options.kind == "document"
                    else self.session.render_bytes,
                    payload,
                    cancelled=cancelled,
                    **options.model_dump(exclude={"timeout", "kind"}),
                )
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
            self.queued_document_bytes -= reserved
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
