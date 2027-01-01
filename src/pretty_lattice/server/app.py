from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path
from typing import TYPE_CHECKING, Any

import anyio
from anyio import CapacityLimiter
from fastapi import APIRouter, FastAPI, HTTPException
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import FileResponse, HTMLResponse
from fastapi.routing import APIRoute
from fastapi.staticfiles import StaticFiles
from starlette.routing import Match
from starlette.types import Scope

from pretty_lattice import __version__
from pretty_lattice.server.cache import PREVIEW_TASK_CONCURRENCY, RecentStructureCache
from pretty_lattice.server.launch_session import LaunchSession
from pretty_lattice.server.prewarm import (
    LaunchPreviewPrewarm,
    start_structure_preview_prewarm,
)
from pretty_lattice.server.render_job import RenderJob
from pretty_lattice.server.routes import launch_session_router, render_router, router, worker_router
from pretty_lattice.server.static import resolve_static_root

if TYPE_CHECKING:
    from pretty_lattice.server.render_session import RenderSession

RESPONSE_GZIP_MINIMUM_SIZE = 4 * 1024
# Fast zlib cuts cold loopback CPU latency while keeping SSH/remote transfer compact.
RESPONSE_GZIP_COMPRESSLEVEL = 1
IMMUTABLE_ASSET_CACHE_CONTROL = "public, max-age=31536000, immutable"
PRECOMPRESSED_EXTENSIONS = (".woff2", ".png", ".jpg", ".jpeg", ".webp", ".gz", ".br")


class _ImmutableStaticFiles(StaticFiles):
    async def get_response(self, path: str, scope: Scope):
        response = await super().get_response(path, scope)
        if response.status_code == 200:
            response.headers["Cache-Control"] = IMMUTABLE_ASSET_CACHE_CONTROL
        return response


class _SelectiveGZipMiddleware:
    """Apply FastAPI GZipMiddleware while skipping already-compressed binary assets."""

    def __init__(
        self,
        app: Any,
        *,
        minimum_size: int = RESPONSE_GZIP_MINIMUM_SIZE,
        compresslevel: int = RESPONSE_GZIP_COMPRESSLEVEL,
    ) -> None:
        self.app = app
        self.gzip_app = GZipMiddleware(
            app,
            minimum_size=minimum_size,
            compresslevel=compresslevel,
        )

    async def __call__(self, scope: dict[str, Any], receive: Any, send: Any) -> None:
        if scope.get("type") == "http" and _should_skip_gzip(str(scope.get("path", ""))):
            await self.app(scope, receive, send)
            return
        await self.gzip_app(scope, receive, send)


def create_app(
    static_root: Path | None = None,
    dev_static_fallback: bool = True,
    prewarm_structure_stack: bool = True,
    launch_session: LaunchSession | None = None,
    trusted_dev_fallback: bool | None = None,
    render_job: RenderJob | None = None,
    render_session: RenderSession | None = None,
) -> FastAPI:
    worker = render_job is not None or render_session is not None
    if render_session is not None and (render_job is not None or launch_session is not None):
        raise ValueError("A render session requires a dedicated server.")
    lifespan = _lifespan if prewarm_structure_stack and not worker else None
    app = FastAPI(title="Pretty Lattice", version=__version__, lifespan=lifespan)
    app.state.structure_cache = RecentStructureCache()
    app.state.preview_limiter = CapacityLimiter(PREVIEW_TASK_CONCURRENCY)
    app.state.launch_session = launch_session
    app.state.launch_preview_prewarm = None
    app.add_middleware(
        _SelectiveGZipMiddleware,
        minimum_size=RESPONSE_GZIP_MINIMUM_SIZE,
        compresslevel=RESPONSE_GZIP_COMPRESSLEVEL,
    )
    if render_session is not None:
        app.state.render_session = render_session
        app.include_router(worker_router, prefix="/api")
    elif render_job is not None:
        app.state.render_job = render_job
        app.include_router(render_router, prefix="/api")
    else:
        app.include_router(router, prefix="/api")
    if launch_session is not None:
        app.include_router(launch_session_router, prefix="/api")
    use_dev_fallback = dev_static_fallback if trusted_dev_fallback is None else trusted_dev_fallback
    _mount_static_web(app, static_root=static_root, trusted_dev_fallback=use_dev_fallback)
    return app


@asynccontextmanager
async def _lifespan(app: FastAPI) -> AsyncIterator[None]:
    launch_session = getattr(app.state, "launch_session", None)
    if launch_session is not None:
        async with anyio.create_task_group() as task_group:
            prewarm = LaunchPreviewPrewarm(
                launch_session,
                cache=app.state.structure_cache,
                limiter=app.state.preview_limiter,
            )
            app.state.launch_preview_prewarm = prewarm
            task_group.start_soon(prewarm.run)
            try:
                yield
            finally:
                app.state.launch_preview_prewarm = None
                task_group.cancel_scope.cancel()
    else:
        start_structure_preview_prewarm()
        yield


def _should_skip_gzip(path: str) -> bool:
    return path.lower().endswith(PRECOMPRESSED_EXTENSIONS)


def _is_api_path(path: str) -> bool:
    normalized = path.lstrip("/")
    return normalized == "api" or normalized.startswith("api/")


class _NonApiRoute(APIRoute):
    """Exclude /api and /api/* at match time so unknown API methods return 404, not 405."""

    def matches(self, scope: Scope) -> tuple[Match, Scope]:
        if scope.get("type") == "http" and _is_api_path(str(scope.get("path", ""))):
            return Match.NONE, {}
        return super().matches(scope)


def _mount_static_web(
    app: FastAPI,
    static_root: Path | None = None,
    trusted_dev_fallback: bool = True,
) -> None:
    resolved_static_root = resolve_static_root(
        static_root,
        trusted_dev_fallback=trusted_dev_fallback,
    )

    if resolved_static_root is None:
        _mount_missing_web_page(app)
        return

    assets_root = resolved_static_root / "assets"
    index_file = resolved_static_root / "index.html"
    render_file = resolved_static_root / "render.html"

    if assets_root.is_dir():
        app.mount("/assets", _ImmutableStaticFiles(directory=assets_root), name="assets")

    spa_router = APIRouter(route_class=_NonApiRoute)

    @spa_router.get("/", include_in_schema=False)
    def index() -> FileResponse:
        return FileResponse(index_file)

    @spa_router.get("/{path:path}", include_in_schema=False)
    def spa_fallback(path: str) -> FileResponse:
        if path == "render" and render_file.is_file():
            return FileResponse(render_file)
        static_file = _resolve_static_file(resolved_static_root, path)
        if static_file is not None:
            return FileResponse(static_file)
        if path == "favicon.ico":
            raise HTTPException(status_code=404)
        return FileResponse(index_file)

    app.include_router(spa_router)


def _resolve_static_file(static_root: Path, path: str) -> Path | None:
    root = static_root.resolve()
    candidate = (root / path).resolve()
    if not candidate.is_relative_to(root):
        return None
    if candidate.is_file():
        return candidate
    return None


def _mount_missing_web_page(app: FastAPI) -> None:
    fallback_router = APIRouter(route_class=_NonApiRoute)

    @fallback_router.get("/", include_in_schema=False)
    def missing_web() -> HTMLResponse:
        return HTMLResponse(
            """
            <!doctype html>
            <html lang="en">
              <head>
                <meta charset="utf-8" />
                <meta name="viewport" content="width=device-width, initial-scale=1" />
                <title>Pretty Lattice</title>
                <style>
                  body {
                    margin: 0;
                    font-family:
                      ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont,
                      "Segoe UI", sans-serif;
                    color: #22272e;
                    background: #f7f8f4;
                  }
                  main {
                    display: grid;
                    min-height: 100vh;
                    place-items: center;
                    padding: 24px;
                  }
                  section {
                    box-sizing: border-box;
                    width: min(620px, 100%);
                    border: 1px solid rgb(34 39 46 / 0.12);
                    border-radius: 8px;
                    background: white;
                    padding: 24px;
                    box-shadow: 0 18px 44px rgb(34 39 46 / 0.12);
                  }
                  h1 {
                    margin: 0 0 12px;
                    font-size: 1.4rem;
                  }
                  p {
                    margin: 0 0 14px;
                    color: #4f5b66;
                    line-height: 1.55;
                  }
                  code {
                    display: block;
                    margin: 10px 0 14px;
                    padding: 10px 12px;
                    border-radius: 6px;
                    background: #f0f3f4;
                    color: #22272e;
                    white-space: pre-wrap;
                  }
                  details {
                    margin-top: 18px;
                    color: #4f5b66;
                  }
                  summary {
                    cursor: pointer;
                    font-weight: 600;
                  }
                  details p {
                    margin-top: 14px;
                  }
                </style>
              </head>
              <body>
                <main>
                  <section>
                    <h1>Pretty Lattice web app is unavailable</h1>
                    <p>
                      The local server is running, but its bundled browser files are
                      missing or incomplete.
                    </p>
                    <p>
                      Reinstall Pretty Lattice using the same tool you installed it with,
                      then restart it. If the problem continues, run:
                    </p>
                    <code>prl --verbose</code>
                    <details>
                      <summary>Running from a source checkout?</summary>
                      <p>Rebuild the browser files:</p>
                      <code>cd web
bun run build
cd ..
uv run prl</code>
                      <p>For live frontend development, run the API and Vite separately:</p>
                      <code>uv run prl --no-open
cd web && bun run dev</code>
                    </details>
                  </section>
                </main>
              </body>
            </html>
            """,
            status_code=503,
        )

    @fallback_router.get("/{path:path}", include_in_schema=False)
    def missing_web_fallback(path: str) -> HTMLResponse:
        return missing_web()

    app.include_router(fallback_router)
