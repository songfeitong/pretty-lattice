"""Private worker discovery, startup and authenticated loopback transport."""

from __future__ import annotations

import hashlib
import http.client
import json
import math
import os
import stat
import subprocess
import sys
import tempfile
import threading
import time
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path

from pretty_lattice import __version__
from pretty_lattice.render_protocol import PROTOCOL_VERSION, Backend
from pretty_lattice.server.static import resolve_static_root

STARTUP_SECONDS = 30
IDLE_ENV = "PRETTY_LATTICE_WORKER_IDLE_SECONDS"


def idle_seconds() -> float:
    try:
        value = float(os.environ.get(IDLE_ENV, "300"))
    except ValueError as exc:
        raise ValueError(f"{IDLE_ENV} must be a positive finite number.") from exc
    if not math.isfinite(value) or value <= 0:
        raise ValueError(f"{IDLE_ENV} must be a positive finite number.")
    return value


def runtime_dir() -> Path:
    if override := os.environ.get("PRETTY_LATTICE_RUNTIME_DIR"):
        root = Path(override).expanduser().absolute()
    elif sys.platform == "darwin":
        root = Path.home() / "Library/Caches/pretty-lattice/worker"
    elif os.name == "nt":
        root = Path(os.environ.get("LOCALAPPDATA", Path.home())) / "pretty-lattice/worker"
    elif xdg := os.environ.get("XDG_RUNTIME_DIR"):
        root = Path(xdg) / "pretty-lattice"
    else:
        root = Path(tempfile.gettempdir()) / f"pretty-lattice-{os.getuid()}"
    root.mkdir(mode=0o700, parents=True, exist_ok=True)
    info = root.lstat()
    if not stat.S_ISDIR(info.st_mode) or (
        os.name != "nt" and (info.st_uid != os.getuid() or info.st_mode & 0o077)
    ):
        raise ValueError(f"Expected a private worker directory (mode 0700): {root}")
    return root


def display_environment() -> tuple[str, str]:
    # DISPLAY= and WAYLAND_DISPLAY= explicitly clear inherited display settings.
    return os.environ.get("DISPLAY", ""), os.environ.get("WAYLAND_DISPLAY", "")


def fingerprint(browser: Path, backend: Backend, idle: float) -> str:
    package = Path(__file__).resolve().parent
    static = resolve_static_root()
    digest = hashlib.sha256()

    def add(value: object) -> None:
        digest.update(str(value).encode("utf-8", "surrogateescape") + b"\0")

    def stamp(path: Path) -> None:
        info = path.stat()
        add((path, info.st_mtime_ns, info.st_size))

    # A relative invocation can leave ".." in sys.executable. The child
    # normalizes it on launch. Keep the venv symlink intact in both processes.
    executable = os.path.normpath(sys.executable)
    add((PROTOCOL_VERSION, __version__, package, executable, sys.prefix, backend, idle))
    if sys.platform.startswith("linux"):
        add(display_environment())
    stamp(browser.resolve())
    stamp(package / "structures/scene_contract.json")
    data_dir = package / "data"
    if data_dir.is_dir():
        for path in sorted(data_dir.rglob("*.json")):
            stamp(path)
    for path in sorted(package.rglob("*.py")):
        stamp(path)
    if static:
        add(static.resolve())
        for path in sorted(static.rglob("*")):
            if path.is_file():
                stamp(path)
    return digest.hexdigest()


@contextmanager
def startup_lock(path: Path) -> Iterator[None]:
    # Never unlink a lock inode while another client might already have opened it.
    with (path.parent / "startup.lock").open("a+b") as lock:
        if os.name == "nt":
            import msvcrt
        else:
            import fcntl
        deadline = time.monotonic() + STARTUP_SECONDS
        while True:
            try:
                if os.name == "nt":
                    lock.seek(0)
                    msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
                else:
                    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except (BlockingIOError, PermissionError) as exc:
                if time.monotonic() >= deadline:
                    raise TimeoutError("Timed out waiting for worker startup.") from exc
                time.sleep(0.025)
        yield


def read_state(path: Path) -> dict | None:
    try:
        state = json.loads(path.read_bytes())
        if (
            isinstance(state, dict)
            and state.get("version") == PROTOCOL_VERSION
            and state.get("fingerprint") == path.stem
            and isinstance(state.get("generation"), str)
            and isinstance(state.get("cliToken"), str)
            and type(state.get("port")) is int
            and 0 < state["port"] <= 65535
            and type(state.get("pid")) is int
            and state["pid"] > 0
        ):
            return state
    except (FileNotFoundError, ValueError):
        pass
    return None


def remove_state(path: Path, generation: str) -> None:
    with startup_lock(path):
        if (read_state(path) or {}).get("generation") == generation:
            path.unlink(missing_ok=True)


class WorkerStopping(RuntimeError):
    """The worker declined a job before queue admission."""


def request(
    state: dict,
    action: str,
    body: bytes = b"",
    *,
    timeout: float | None = 2,
    limit: int = 64 * 1024,
) -> bytes:
    connection = http.client.HTTPConnection("127.0.0.1", state["port"], timeout=timeout)
    try:
        connection.request(
            "GET" if action == "health" else "POST",
            f"/api/worker/{action}",
            body=body,
            headers={"Authorization": f"Bearer {state['cliToken']}"},
        )
        with connection.getresponse() as response:
            if response.status != 200:
                detail = response.read(4096).decode(errors="replace")
                if response.status == 503 and "worker-stopping" in detail:
                    raise WorkerStopping(detail)
                raise RuntimeError(f"Worker HTTP {response.status}: {detail}")
            if response.length is None or response.length > limit:
                raise ValueError("Invalid worker response length.")
            return response.read()
    except http.client.HTTPException as exc:
        raise RuntimeError(f"Worker connection failed: {exc}") from exc
    finally:
        connection.close()


def health(state: dict | None) -> dict | None:
    if state:
        try:
            info = json.loads(request(state, "health"))
            if isinstance(info, dict) and all(
                info.get(key) == state[key] for key in ("pid", "generation", "fingerprint")
            ):
                return info
        except (ValueError, OSError, RuntimeError):
            pass
    return None


def _ready(path: Path) -> dict | None:
    state = read_state(path)
    if (health(state) or {}).get("status") == "running":
        return state
    return None


def _spawn(browser: Path, backend: Backend, idle: float, key: str) -> subprocess.Popen:
    return subprocess.Popen(
        [
            sys.executable,
            "-m",
            "pretty_lattice.render_worker",
            "--browser",
            str(browser),
            "--backend",
            backend,
            "--idle-timeout",
            str(idle),
            "--fingerprint",
            key,
        ],
        start_new_session=os.name != "nt",
        creationflags=(
            subprocess.DETACHED_PROCESS | subprocess.CREATE_NEW_PROCESS_GROUP
            if os.name == "nt"
            else 0
        ),
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )


def ensure_worker(browser: Path, backend: Backend) -> dict:
    idle = idle_seconds()
    key = fingerprint(browser, backend, idle)
    path = runtime_dir() / f"{key}.json"
    if state := _ready(path):
        return state
    with startup_lock(path):
        if state := _ready(path):
            return state
        process = _spawn(browser, backend, idle, key)
        try:
            deadline = time.monotonic() + STARTUP_SECONDS
            while time.monotonic() < deadline and process.poll() is None:
                state = read_state(path)
                if state and state["pid"] == process.pid and health(state):
                    return state
                time.sleep(0.025)
            raise RuntimeError("Timed out or exited before becoming ready.")
        except BaseException:
            if process.poll() is None:
                process.terminate()
            raise
        finally:
            # Embedded clients may outlive the worker. Reap it without delaying CLI exit.
            threading.Thread(target=process.wait, daemon=True).start()


def _alive(pid: int) -> bool:
    if os.name == "nt":
        import ctypes
        from ctypes import wintypes

        kernel = ctypes.windll.kernel32
        kernel.OpenProcess.restype = wintypes.HANDLE
        handle = kernel.OpenProcess(0x00100000, False, pid)  # SYNCHRONIZE
        if not handle:
            return False
        try:
            return kernel.WaitForSingleObject(wintypes.HANDLE(handle), 0) == 258
        finally:
            kernel.CloseHandle(wintypes.HANDLE(handle))
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        pass
    return True


def workers(*, stop: bool = False) -> list[dict]:
    running = []
    stopping = []
    for path in sorted(runtime_dir().glob("?" * 64 + ".json")):
        state = read_state(path)
        if not state:
            continue
        info = health(state)
        if not info:
            # During idle teardown the control socket closes before Chrome exits.
            deadline = time.monotonic() + 3
            while _alive(state["pid"]) and time.monotonic() < deadline:
                time.sleep(0.05)
            if _alive(state["pid"]):
                raise RuntimeError(f"Cannot verify worker {state['pid']}. Try again shortly.")
            remove_state(path, state["generation"])
            continue
        if stop:
            try:
                request(state, "shutdown")
            except ConnectionRefusedError:
                pass  # Already exiting. Verify the same generation below.
            stopping.append((path, state))
        running.append(info)
    deadline = time.monotonic() + STARTUP_SECONDS
    for path, state in stopping:
        while (
            _alive(state["pid"])
            or (read_state(path) or {}).get("generation") == state["generation"]
        ):
            if time.monotonic() >= deadline:
                raise TimeoutError(
                    f"Worker {state['pid']} still draining. Check prl worker status."
                )
            time.sleep(0.025)
    return running
