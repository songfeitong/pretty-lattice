from __future__ import annotations

import socket
import threading
import time
import webbrowser
from importlib.metadata import PackageNotFoundError
from importlib.metadata import version as metadata_version
from typing import TYPE_CHECKING

from rich import box
from rich.console import Console, Group
from rich.panel import Panel
from rich.text import Text

from pretty_lattice import __version__

if TYPE_CHECKING:
    from pretty_lattice.server.launch_session import LaunchSession

PACKAGE_NAME = "pretty-lattice"
DEFAULT_HOST = "127.0.0.1"
DEFAULT_PORT = 8765
FALLBACK_PORT_SPAN = 10
LOCALHOST_DISPLAY_HOST = "localhost"
LOGO_COLOR = "cyan"
PROMPT_SYMBOL = "›"
_LOCALHOST_ALIASES = frozenset({"127.0.0.1", "0.0.0.0", "::", "::1"})


def current_version() -> str:
    try:
        return metadata_version(PACKAGE_NAME)
    except PackageNotFoundError:
        return __version__


def bind_listening_socket(
    host: str,
    requested_port: int,
    *,
    fallback_to_available_port: bool = False,
) -> tuple[socket.socket, int]:
    """Bind a TCP socket via getaddrinfo (IPv4/IPv6) to eliminate port-selection TOCTOU races."""
    try:
        return _bind_socket_for_port(host, requested_port)
    except OSError:
        if fallback_to_available_port and requested_port != 0:
            # Prefer a small deterministic port span before ephemeral port 0 so
            # browser localStorage preferences and static caches stay stable.
            for offset in range(1, FALLBACK_PORT_SPAN + 1):
                candidate = requested_port + offset
                if candidate > 65535:
                    break
                try:
                    return _bind_socket_for_port(host, candidate)
                except OSError:
                    continue
            return _bind_socket_for_port(host, 0)
        raise


def _bind_socket_for_port(host: str, port: int) -> tuple[socket.socket, int]:
    addr_infos = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
    last_error: OSError | None = None
    for family, socktype, proto, _canonname, sockaddr in addr_infos:
        sock = socket.socket(family, socktype, proto)
        try:
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            sock.bind(sockaddr)
            sock.set_inheritable(True)
            bound_port = int(sock.getsockname()[1])
            return sock, bound_port
        except OSError as exc:
            sock.close()
            last_error = exc

    if last_error is not None:
        raise last_error
    raise OSError(f"Could not resolve host address: {host}")


def display_url(
    host: str,
    port: int,
    *,
    launch_token: str | None = None,
) -> str:
    if host in _LOCALHOST_ALIASES:
        base_url = f"http://{LOCALHOST_DISPLAY_HOST}:{port}/"
    elif ":" in host and not host.startswith("["):
        base_url = f"http://[{host}]:{port}/"
    else:
        base_url = f"http://{host}:{port}/"
    if launch_token:
        return f"{base_url}#launch={launch_token}"
    return base_url


def connect_host(host: str) -> str:
    if host == "0.0.0.0":
        return "127.0.0.1"
    if host == "::":
        return "::1"
    return host


def probe_host_for_socket(sock: socket.socket, fallback_host: str) -> str:
    """Return the concrete IP address to probe for a pre-bound listening socket."""
    getsockname = getattr(sock, "getsockname", None)
    if callable(getsockname):
        try:
            sockname = getsockname()
        except OSError:
            sockname = None
        if isinstance(sockname, tuple) and sockname and isinstance(sockname[0], str):
            return connect_host(sockname[0])
    return connect_host(fallback_host)


def wait_for_server(host: str, port: int, timeout_seconds: float = 30.0) -> bool:
    probe_host = connect_host(host)
    deadline = time.monotonic() + timeout_seconds

    while time.monotonic() < deadline:
        try:
            with socket.create_connection((probe_host, port), timeout=0.2):
                return True
        except OSError:
            time.sleep(0.015)

    return False


def open_browser_when_ready(url: str, host: str, port: int) -> None:
    if not wait_for_server(host, port):
        Console(stderr=True).print(
            "[yellow]Could not start the local server.[/yellow] "
            "Run [bold]prl --verbose[/bold] for details."
        )
        return

    try:
        opened = webbrowser.open(url)
    except webbrowser.Error:
        opened = False

    if not opened:
        Console(stderr=True).print(
            "[yellow]Could not open a browser automatically.[/yellow] "
            f"Open [cyan]{url}[/cyan] manually."
        )


def start_browser_opener(url: str, host: str, port: int) -> None:
    threading.Thread(
        target=open_browser_when_ready,
        args=(url, host, port),
        daemon=True,
    ).start()


def uvicorn_log_options(verbose: bool) -> dict[str, object]:
    return {
        "access_log": verbose,
        "log_level": "info" if verbose else "warning",
    }


def _startup_title() -> Text:
    return Text.assemble(
        "💠 ",
        ("Pretty", f"bold {LOGO_COLOR}"),
        " ",
        ("Lattice", f"bold {LOGO_COLOR}"),
        "  ",
        (f"v{current_version()}", "dim"),
    )


def _startup_server_line(url: str) -> Text:
    return Text.assemble(
        (PROMPT_SYMBOL, "green"),
        "  ",
        ("Local server:", "bold"),
        "  ",
        (url, "cyan"),
    )


def _startup_quit_line() -> Text:
    return Text.assemble(
        (PROMPT_SYMBOL, "green"),
        "  ",
        ("press ", "dim"),
        ("ctrl + c", "bold"),
        (" to quit", "dim"),
    )


def print_startup_banner(url: str) -> None:
    console = Console()
    console.print(
        Panel.fit(
            Group(
                _startup_title(),
                Text(),
                _startup_server_line(url),
                _startup_quit_line(),
            ),
            box=box.ROUNDED,
            border_style="dim",
            padding=(0, 1),
        ),
        highlight=False,
    )


def _serve_with_socket(
    app: object,
    *,
    host: str,
    port: int,
    sock: socket.socket,
    log_options: dict[str, object],
) -> None:
    import uvicorn

    config = uvicorn.Config(app, host=host, port=port, **log_options)
    server = uvicorn.Server(config)
    try:
        server.run(sockets=[sock])
    except KeyboardInterrupt:
        pass


def _run_reload_server(
    *,
    host: str,
    port: int,
    sock: socket.socket,
    log_options: dict[str, object],
) -> None:
    import uvicorn
    from uvicorn.supervisors import ChangeReload

    config = uvicorn.Config(
        "pretty_lattice.server.app:create_app",
        host=host,
        port=port,
        factory=True,
        reload=True,
        **log_options,
    )
    server = uvicorn.Server(config)
    try:
        ChangeReload(config, target=server.run, sockets=[sock]).run()
    except KeyboardInterrupt:
        pass


def run_gui(
    host: str,
    port: int,
    no_open: bool,
    reload: bool,
    verbose: bool,
    fallback_to_available_port: bool,
    launch_session: LaunchSession | None = None,
) -> None:
    if reload and launch_session is not None:
        raise ValueError("--reload cannot be combined with a preloaded structure file or --spec.")

    sock, selected_port = bind_listening_socket(
        host,
        port,
        fallback_to_available_port=fallback_to_available_port,
    )
    launch_token = launch_session.token if launch_session is not None else None
    url = display_url(host, selected_port, launch_token=launch_token)
    probe_host = probe_host_for_socket(sock, host)
    log_options = uvicorn_log_options(verbose)

    try:
        print_startup_banner(url)
        if not no_open:
            start_browser_opener(url, probe_host, selected_port)

        if reload:
            _run_reload_server(
                host=host,
                port=selected_port,
                sock=sock,
                log_options=log_options,
            )
            return

        from pretty_lattice.server.app import create_app

        _serve_with_socket(
            create_app(launch_session=launch_session),
            host=host,
            port=selected_port,
            sock=sock,
            log_options=log_options,
        )
    finally:
        sock.close()
