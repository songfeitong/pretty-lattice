from __future__ import annotations

import json
import socket
import subprocess
import sys
from pathlib import Path

import pytest
import typer.main
from typer.testing import CliRunner

import pretty_lattice.cli as cli
import pretty_lattice.server.launcher as launcher
from pretty_lattice import __version__

runner = CliRunner()
FIXTURE_DIR = Path(__file__).parent / "fixtures" / "structures"


class _FakeSocket:
    def __init__(self, port: int, host: str = "127.0.0.1") -> None:
        self.port = port
        self.host = host
        self.closed = False

    def getsockname(self) -> tuple[str, int]:
        return (self.host, self.port)

    def close(self) -> None:
        self.closed = True


def test_bind_listening_socket_free_port() -> None:
    sock, port = launcher.bind_listening_socket("127.0.0.1", 0)
    try:
        assert port > 0
        assert int(sock.getsockname()[1]) == port
    finally:
        sock.close()


def test_bind_listening_socket_falls_back_when_occupied() -> None:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as occupied:
        occupied.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        occupied.bind(("127.0.0.1", 0))
        occupied.listen()
        occupied_port = int(occupied.getsockname()[1])

        sock, fallback_port = launcher.bind_listening_socket(
            "127.0.0.1",
            occupied_port,
            fallback_to_available_port=True,
        )
        try:
            assert fallback_port > 0
            assert fallback_port != occupied_port
        finally:
            sock.close()


def test_bind_listening_socket_fallback_order_ephemeral_and_upper_bound(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    attempted: list[int] = []

    def fake_bind_span(_host: str, port: int) -> tuple[_FakeSocket, int]:
        attempted.append(port)
        if port in {8765, 8766}:
            raise OSError("address already in use")
        return _FakeSocket(port), port

    monkeypatch.setattr(launcher, "_bind_socket_for_port", fake_bind_span)
    _, selected = launcher.bind_listening_socket(
        "127.0.0.1",
        8765,
        fallback_to_available_port=True,
    )
    assert selected == 8767
    assert attempted == [8765, 8766, 8767]

    attempted.clear()

    def fake_bind_all_busy(_host: str, port: int) -> tuple[_FakeSocket, int]:
        attempted.append(port)
        if port != 0:
            raise OSError("address already in use")
        return _FakeSocket(49152), 49152

    monkeypatch.setattr(launcher, "_bind_socket_for_port", fake_bind_all_busy)
    _, ephemeral = launcher.bind_listening_socket(
        "127.0.0.1",
        8765,
        fallback_to_available_port=True,
    )
    assert ephemeral == 49152
    assert attempted == [8765, *range(8766, 8766 + launcher.FALLBACK_PORT_SPAN), 0]

    attempted.clear()
    _, near_limit = launcher.bind_listening_socket(
        "127.0.0.1",
        65534,
        fallback_to_available_port=True,
    )
    assert near_limit == 49152
    assert attempted == [65534, 65535, 0]


def test_bind_listening_socket_strict_port_raises_when_occupied() -> None:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as occupied:
        occupied.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        occupied.bind(("127.0.0.1", 0))
        occupied.listen()
        occupied_port = int(occupied.getsockname()[1])

        with pytest.raises(OSError):
            launcher.bind_listening_socket(
                "127.0.0.1",
                occupied_port,
                fallback_to_available_port=False,
            )


def test_cli_import_defers_server_app() -> None:
    result = subprocess.run(
        [
            sys.executable,
            "-c",
            (
                "import sys; "
                "import pretty_lattice.cli; "
                "print('pretty_lattice.server.app' in sys.modules)"
            ),
        ],
        check=True,
        capture_output=True,
        text=True,
    )

    assert result.stdout.strip() == "False"


@pytest.fixture
def gui_calls(monkeypatch: pytest.MonkeyPatch) -> list[dict[str, object]]:
    calls: list[dict[str, object]] = []

    def capture_run_gui(**kwargs: object) -> None:
        calls.append(kwargs)

    monkeypatch.setattr(cli, "_run_gui", capture_run_gui)
    return calls


def test_root_command_starts_gui(gui_calls) -> None:
    result = runner.invoke(cli.app, [])

    assert result.exit_code == 0
    assert gui_calls == [
        {
            "host": "127.0.0.1",
            "port": 8765,
            "no_open": False,
            "reload": False,
            "verbose": False,
            "fallback_to_available_port": True,
        }
    ]


def test_root_command_accepts_gui_options(gui_calls) -> None:
    result = runner.invoke(
        cli.app,
        ["--host", "0.0.0.0", "-p", "0", "--no-open", "--reload", "--verbose"],
    )

    assert result.exit_code == 0
    assert gui_calls == [
        {
            "host": "0.0.0.0",
            "port": 0,
            "no_open": True,
            "reload": True,
            "verbose": True,
            "fallback_to_available_port": False,
        }
    ]


def test_root_command_treats_explicit_default_port_as_strict(gui_calls) -> None:
    result = runner.invoke(cli.app, ["--port", "8765"])

    assert result.exit_code == 0
    assert gui_calls == [
        {
            "host": "127.0.0.1",
            "port": 8765,
            "no_open": False,
            "reload": False,
            "verbose": False,
            "fallback_to_available_port": False,
        }
    ]


def test_gui_command_remains_compatibility_alias(gui_calls) -> None:
    result = runner.invoke(cli.app, ["gui", "--no-open"])

    assert result.exit_code == 0
    assert gui_calls == [
        {
            "host": "127.0.0.1",
            "port": 8765,
            "no_open": True,
            "reload": False,
            "verbose": False,
            "fallback_to_available_port": True,
        }
    ]


def test_run_gui_prints_startup_banner_and_passes_prebound_socket(monkeypatch) -> None:
    fake_sock = _FakeSocket(8765)
    serve_calls: list[dict[str, object]] = []

    def serve_with_socket(app: object, **kwargs: object) -> None:
        serve_calls.append({"app": app, **kwargs})

    monkeypatch.setattr(launcher, "metadata_version", lambda package_name: __version__)
    monkeypatch.setattr(
        launcher,
        "bind_listening_socket",
        lambda host, port, *, fallback_to_available_port=False: (fake_sock, 8765),
    )
    monkeypatch.setattr(launcher, "_serve_with_socket", serve_with_socket)

    result = runner.invoke(cli.app, ["--no-open"])

    assert result.exit_code == 0
    assert "Pretty Lattice" in result.output
    assert f"v{__version__}" in result.output
    assert "Local server:" in result.output
    assert "http://localhost:8765/" in result.output
    assert "ctrl + c" in result.output
    assert fake_sock.closed is True
    assert len(serve_calls) == 1
    assert serve_calls[0]["host"] == "127.0.0.1"
    assert serve_calls[0]["port"] == 8765
    assert serve_calls[0]["sock"] is fake_sock
    assert serve_calls[0]["log_options"] == {"access_log": False, "log_level": "warning"}


def test_run_gui_does_not_print_banner_or_open_browser_when_bind_fails(monkeypatch) -> None:
    banner_calls: list[str] = []
    opener_calls: list[tuple[str, str, int]] = []

    def fail_bind(*_args: object, **_kwargs: object):
        raise OSError("Address already in use")

    monkeypatch.setattr(launcher, "bind_listening_socket", fail_bind)
    monkeypatch.setattr(launcher, "print_startup_banner", lambda url: banner_calls.append(url))
    monkeypatch.setattr(
        launcher,
        "start_browser_opener",
        lambda url, host, port: opener_calls.append((url, host, port)),
    )

    result = runner.invoke(cli.app, ["--port", "8765"])

    assert result.exit_code == 1
    assert banner_calls == []
    assert opener_calls == []
    assert "Could not bind local server" in result.output


def test_run_gui_falls_back_from_default_port_when_occupied(monkeypatch) -> None:
    fake_sock = _FakeSocket(54321)
    serve_calls: list[dict[str, object]] = []

    def bind_fallback(
        host: str,
        port: int,
        *,
        fallback_to_available_port: bool = False,
    ):
        assert fallback_to_available_port is True
        return fake_sock, 54321

    monkeypatch.setattr(launcher, "bind_listening_socket", bind_fallback)
    monkeypatch.setattr(
        launcher,
        "_serve_with_socket",
        lambda app, **kwargs: serve_calls.append(kwargs),
    )

    result = runner.invoke(cli.app, ["--no-open"])

    assert result.exit_code == 0
    assert "http://localhost:54321/" in result.output
    assert serve_calls == [
        {
            "host": "127.0.0.1",
            "port": 54321,
            "sock": fake_sock,
            "log_options": {"access_log": False, "log_level": "warning"},
        }
    ]


def test_display_url_and_connect_host_handle_wildcards_and_ipv6() -> None:
    assert launcher.display_url("127.0.0.1", 8765) == "http://localhost:8765/"
    assert launcher.display_url("0.0.0.0", 8765) == "http://localhost:8765/"
    assert launcher.display_url("::", 8765) == "http://localhost:8765/"
    assert launcher.display_url("::1", 8765) == "http://localhost:8765/"
    assert launcher.display_url("2001:db8::1", 8765) == "http://[2001:db8::1]:8765/"
    assert launcher.display_url("192.168.1.5", 8765) == "http://192.168.1.5:8765/"

    assert launcher.connect_host("0.0.0.0") == "127.0.0.1"
    assert launcher.connect_host("::") == "::1"
    assert launcher.connect_host("127.0.0.1") == "127.0.0.1"
    assert launcher.connect_host("::1") == "::1"
    assert launcher.connect_host("192.168.1.5") == "192.168.1.5"


def test_startup_banner_does_not_clear_terminal(monkeypatch) -> None:
    console_calls: list[str] = []

    class FakeConsole:
        def clear(self) -> None:
            console_calls.append("clear")

        def print(self, *_args: object, **_kwargs: object) -> None:
            console_calls.append("print")

    monkeypatch.setattr(launcher, "Console", FakeConsole)

    launcher.print_startup_banner("http://localhost:8765/")

    assert "clear" not in console_calls
    assert console_calls == ["print"]


def test_run_gui_verbose_enables_server_logs(monkeypatch) -> None:
    fake_sock = _FakeSocket(8765)
    serve_calls: list[dict[str, object]] = []

    monkeypatch.setattr(
        launcher,
        "bind_listening_socket",
        lambda host, port, *, fallback_to_available_port=False: (fake_sock, 8765),
    )
    monkeypatch.setattr(
        launcher,
        "_serve_with_socket",
        lambda app, **kwargs: serve_calls.append(kwargs),
    )

    result = runner.invoke(cli.app, ["--no-open", "--verbose"])

    assert result.exit_code == 0
    assert serve_calls == [
        {
            "host": "127.0.0.1",
            "port": 8765,
            "sock": fake_sock,
            "log_options": {"access_log": True, "log_level": "info"},
        }
    ]


def test_run_gui_wildcard_host_opens_localhost(monkeypatch) -> None:
    fake_sock = _FakeSocket(8765, host="0.0.0.0")
    opener_calls: list[tuple[str, str, int]] = []

    monkeypatch.setattr(
        launcher,
        "bind_listening_socket",
        lambda host, port, *, fallback_to_available_port=False: (fake_sock, 8765),
    )
    monkeypatch.setattr(
        launcher,
        "start_browser_opener",
        lambda url, host, port: opener_calls.append((url, host, port)),
    )
    monkeypatch.setattr(launcher, "_serve_with_socket", lambda app, **kwargs: None)

    result = runner.invoke(cli.app, ["--host", "0.0.0.0"])

    assert result.exit_code == 0
    assert opener_calls == [("http://localhost:8765/", "127.0.0.1", 8765)]


def test_run_gui_reload_passes_prebound_socket_to_change_reload_and_closes_in_finally(
    monkeypatch,
) -> None:
    import uvicorn
    import uvicorn.supervisors

    fake_sock = _FakeSocket(8765, host="::1")
    reload_calls: list[dict[str, object]] = []
    opener_calls: list[tuple[str, str, int]] = []

    class FakeServer:
        def __init__(self, config: object) -> None:
            self.config = config

        def run(self, sockets: list[object] | None = None) -> None:
            pass

    class FakeChangeReload:
        def __init__(self, config: object, target: object, sockets: list[object]) -> None:
            reload_calls.append(
                {
                    "config": config,
                    "target": target,
                    "sockets": sockets,
                    "closed_before_run": fake_sock.closed,
                }
            )

        def run(self) -> None:
            assert fake_sock.closed is False

    monkeypatch.setattr(
        launcher,
        "bind_listening_socket",
        lambda host, port, *, fallback_to_available_port=False: (fake_sock, 8765),
    )
    monkeypatch.setattr(
        launcher,
        "start_browser_opener",
        lambda url, host, port: opener_calls.append((url, host, port)),
    )
    monkeypatch.setattr(uvicorn, "Server", FakeServer)
    monkeypatch.setattr(uvicorn.supervisors, "ChangeReload", FakeChangeReload)

    result = runner.invoke(cli.app, ["--host", "localhost", "--reload"])

    assert result.exit_code == 0
    assert fake_sock.closed is True
    assert opener_calls == [("http://localhost:8765/", "::1", 8765)]
    assert len(reload_calls) == 1
    assert reload_calls[0]["sockets"] == [fake_sock]
    assert reload_calls[0]["closed_before_run"] is False
    config = reload_calls[0]["config"]
    assert isinstance(config, uvicorn.Config)
    assert config.reload is True
    assert config.factory is True


def test_probe_host_for_socket_and_dual_stack_wait_for_server_isolate_address_families() -> None:
    ipv4_wildcard = _FakeSocket(8765, host="0.0.0.0")
    ipv6_wildcard = _FakeSocket(8765, host="::")
    ipv6_loopback = _FakeSocket(8765, host="::1")

    assert launcher.probe_host_for_socket(ipv4_wildcard, "localhost") == "127.0.0.1"
    assert launcher.probe_host_for_socket(ipv6_wildcard, "localhost") == "::1"
    assert launcher.probe_host_for_socket(ipv6_loopback, "localhost") == "::1"

    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as ipv4_server:
        ipv4_server.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        ipv4_server.bind(("127.0.0.1", 0))
        ipv4_server.listen()
        port = int(ipv4_server.getsockname()[1])

        assert launcher.wait_for_server("127.0.0.1", port, timeout_seconds=0.3) is True
        # Probing ::1 on the same port must NOT connect to the unrelated IPv4 listener.
        assert launcher.wait_for_server("::1", port, timeout_seconds=0.15) is False


def test_run_gui_handles_keyboard_interrupt_without_traceback(monkeypatch) -> None:
    fake_sock = _FakeSocket(8765)

    class InterruptServer:
        def __init__(self, _config: object) -> None:
            pass

        def run(self, *, sockets: list[object]) -> None:
            assert sockets == [fake_sock]
            raise KeyboardInterrupt

    import uvicorn

    monkeypatch.setattr(
        launcher,
        "bind_listening_socket",
        lambda host, port, *, fallback_to_available_port=False: (fake_sock, 8765),
    )
    monkeypatch.setattr(uvicorn, "Server", InterruptServer)

    result = runner.invoke(cli.app, ["--no-open"])

    assert result.exit_code == 0
    assert "Pretty Lattice stopped" not in result.output
    assert "KeyboardInterrupt" not in result.output
    assert fake_sock.closed is True


def test_gui_help_shows_port_short_option() -> None:
    command = typer.main.get_command(cli.app).commands["gui"]
    port_option = next(param for param in command.params if param.name == "port")

    assert "--port" in port_option.opts
    assert "-p" in port_option.opts


def test_root_version_option_is_registered() -> None:
    command = typer.main.get_command(cli.app)
    version_option = next(param for param in command.params if param.name == "version")

    assert "--version" in version_option.opts
    assert "-V" in version_option.opts
    assert "version" not in command.commands


def test_root_version_option_prints_current_version(monkeypatch) -> None:
    monkeypatch.setattr(launcher, "metadata_version", lambda package_name: __version__)

    result = runner.invoke(cli.app, ["--version"])

    assert result.exit_code == 0
    assert result.output == f"Pretty Lattice {__version__}\n"


def test_root_version_short_option_prints_current_version(monkeypatch) -> None:
    monkeypatch.setattr(launcher, "metadata_version", lambda package_name: __version__)

    result = runner.invoke(cli.app, ["-V"])

    assert result.exit_code == 0
    assert result.output == f"Pretty Lattice {__version__}\n"


def test_help_accepts_short_option() -> None:
    root_result = runner.invoke(cli.app, ["-h"])
    gui_result = runner.invoke(cli.app, ["gui", "-h"])

    assert root_result.exit_code == 0
    assert gui_result.exit_code == 0
    assert "Start the Pretty Lattice local GUI." in root_result.output
    assert "gui" in root_result.output
    assert "inspect" in root_result.output
    assert "schema" in root_result.output
    assert "Start the local Pretty Lattice GUI server." in gui_result.output


def test_wait_for_server_accepts_ready_port() -> None:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as server:
        server.bind(("127.0.0.1", 0))
        server.listen()
        port = int(server.getsockname()[1])

        assert launcher.wait_for_server("127.0.0.1", port, timeout_seconds=0.5)


def test_open_browser_when_ready_waits_for_server(monkeypatch) -> None:
    opened_urls: list[str] = []

    def wait_for_server(host: str, port: int) -> bool:
        assert host == "localhost"
        assert port == 8765
        return True

    def open_browser(url: str) -> bool:
        opened_urls.append(url)
        return True

    monkeypatch.setattr(launcher, "wait_for_server", wait_for_server)
    monkeypatch.setattr(launcher.webbrowser, "open", open_browser)

    launcher.open_browser_when_ready("http://localhost:8765/", "localhost", 8765)

    assert opened_urls == ["http://localhost:8765/"]


def test_open_browser_when_ready_reports_unavailable_server(monkeypatch, capsys) -> None:
    opened_urls: list[str] = []

    monkeypatch.setattr(launcher, "wait_for_server", lambda host, port: False)
    monkeypatch.setattr(launcher.webbrowser, "open", lambda url: opened_urls.append(url) or True)

    launcher.open_browser_when_ready("http://localhost:8765/", "localhost", 8765)

    assert opened_urls == []
    error_output = capsys.readouterr().err
    assert "Could not start the local server" in error_output
    assert "prl --verbose" in error_output


def test_open_browser_when_ready_reports_browser_failure(monkeypatch, capsys) -> None:
    monkeypatch.setattr(launcher, "wait_for_server", lambda host, port: True)
    monkeypatch.setattr(launcher.webbrowser, "open", lambda url: False)

    launcher.open_browser_when_ready("http://localhost:8765/", "localhost", 8765)

    error_output = capsys.readouterr().err
    assert "Could not open a browser automatically" in error_output
    assert "http://localhost:8765/" in error_output


def test_pretty_lattice_group_routes_file_and_merges_root_and_gui_options(
    gui_calls,
    tmp_path: Path,
) -> None:
    cif = tmp_path / "SrTiO3.cif"
    spec = tmp_path / "fig.json"

    first = runner.invoke(cli.app, ["--no-open", str(cif), "--spec", str(spec), "--strict"])
    second = runner.invoke(cli.app, [str(cif), "--no-open", "--spec", str(spec), "--strict"])
    explicit_port_root = runner.invoke(cli.app, ["--port", "8765", str(cif)])
    explicit_port_gui = runner.invoke(cli.app, [str(cif), "--port", "8765"])
    dot_inspect = runner.invoke(cli.app, ["./inspect"])
    gui_render = runner.invoke(cli.app, ["gui", "render"])

    assert first.exit_code == 0
    assert second.exit_code == 0
    assert gui_calls[0] == gui_calls[1] == {
        "host": "127.0.0.1",
        "port": 8765,
        "no_open": True,
        "reload": False,
        "verbose": False,
        "fallback_to_available_port": True,
        "file": cif,
        "spec": spec,
        "strict": True,
    }
    assert explicit_port_root.exit_code == 0
    assert explicit_port_gui.exit_code == 0
    assert gui_calls[2]["fallback_to_available_port"] is False
    assert gui_calls[3]["fallback_to_available_port"] is False
    assert dot_inspect.exit_code == 0
    assert gui_calls[4]["file"] == Path("./inspect")
    assert gui_render.exit_code == 0
    assert gui_calls[5]["file"] == Path("render")


def test_cli_omits_launch_session_kwarg_without_preloaded_file(monkeypatch) -> None:
    calls: list[dict[str, object]] = []

    def fake_run_gui(
        *,
        host: str,
        port: int,
        no_open: bool,
        reload: bool,
        verbose: bool,
        fallback_to_available_port: bool,
    ) -> None:
        calls.append(
            {
                "host": host,
                "port": port,
                "no_open": no_open,
                "reload": reload,
                "verbose": verbose,
                "fallback_to_available_port": fallback_to_available_port,
            }
        )

    monkeypatch.setattr(cli, "run_gui", fake_run_gui)

    result = runner.invoke(cli.app, ["gui", "--no-open"])

    assert result.exit_code == 0
    assert calls == [
        {
            "host": "127.0.0.1",
            "port": 8765,
            "no_open": True,
            "reload": False,
            "verbose": False,
            "fallback_to_available_port": True,
        }
    ]


def test_cli_rejects_reload_with_file_and_spec_without_file(tmp_path: Path) -> None:
    cif = FIXTURE_DIR / "SrTiO3.cif"
    spec = tmp_path / "fig.json"
    spec.write_text('{"version": 1}', encoding="utf-8")

    reload_before = runner.invoke(cli.app, ["--reload", str(cif)])
    reload_after = runner.invoke(cli.app, [str(cif), "--reload"])
    spec_root = runner.invoke(cli.app, ["--spec", str(spec)])
    spec_gui = runner.invoke(cli.app, ["gui", "--spec", str(spec)])

    for result in (reload_before, reload_after):
        assert result.exit_code == 1
        assert "--reload cannot be combined" in result.output

    for result in (spec_root, spec_gui):
        assert result.exit_code == 1
        assert "--spec requires a structure file" in result.output


def test_cli_preload_gui_creates_launch_session_and_hash_url(
    monkeypatch,
    tmp_path: Path,
) -> None:
    fake_sock = _FakeSocket(8765)
    served_apps: list[object] = []
    opened_urls: list[str] = []

    spec_path = tmp_path / "fig.json"
    spec_path.write_text(
        json.dumps({"version": 1, "scene": {"material": "glossy"}}),
        encoding="utf-8",
    )

    monkeypatch.setattr(
        launcher,
        "bind_listening_socket",
        lambda host, port, *, fallback_to_available_port=False: (fake_sock, 8765),
    )
    monkeypatch.setattr(
        launcher,
        "start_browser_opener",
        lambda url, host, port: opened_urls.append(url),
    )
    monkeypatch.setattr(
        launcher,
        "_serve_with_socket",
        lambda app, **kwargs: served_apps.append(app),
    )

    result = runner.invoke(
        cli.app,
        [str(FIXTURE_DIR / "SrTiO3.cif"), "--spec", str(spec_path), "--strict"],
    )

    assert result.exit_code == 0
    assert len(served_apps) == 1
    session = served_apps[0].state.launch_session  # type: ignore[attr-defined]
    assert session.file_name == "SrTiO3.cif"
    assert session.spec_dict == {"version": 1, "scene": {"material": "glossy"}}
    assert session.strict is True
    expected_url = f"http://localhost:8765/#launch={session.token}"
    assert expected_url in result.output
    assert opened_urls == [expected_url]


def test_cli_preload_gui_fails_before_binding_when_spec_invalid(
    monkeypatch,
    tmp_path: Path,
) -> None:
    bind_called = False

    def fail_if_called(*_args: object, **_kwargs: object):
        nonlocal bind_called
        bind_called = True
        raise AssertionError("bind_listening_socket should not be called")

    monkeypatch.setattr(launcher, "bind_listening_socket", fail_if_called)
    bad_spec = tmp_path / "bad.json"
    bad_spec.write_text(
        json.dumps({"version": 1, "scene": {"material": "ceramic"}}),
        encoding="utf-8",
    )

    result = runner.invoke(
        cli.app,
        [str(FIXTURE_DIR / "SrTiO3.cif"), "--spec", str(bad_spec)],
    )

    assert result.exit_code == 1
    assert bind_called is False
    assert "/scene/material" in result.output


def test_cli_schema_command_emits_valid_json_and_defers_heavy_imports() -> None:
    result = runner.invoke(cli.app, ["schema"])
    assert result.exit_code == 0
    schema = json.loads(result.output)
    assert schema["title"] == "Pretty Lattice FigureSpec v1"
    assert schema["required"] == ["version"]
    assert "$defs" in schema

    proc = subprocess.run(
        [
            sys.executable,
            "-c",
            (
                "import io, json, sys; "
                "from typer.testing import CliRunner; "
                "import pretty_lattice.cli as cli; "
                "res = CliRunner().invoke(cli.app, ['schema']); "
                "assert res.exit_code == 0; "
                "print(json.dumps({"
                "'fastapi': 'fastapi' in sys.modules, "
                "'pymatgen': 'pymatgen' in sys.modules, "
                "'scipy': 'scipy' in sys.modules"
                "}))"
            ),
        ],
        check=True,
        capture_output=True,
        text=True,
    )
    assert json.loads(proc.stdout) == {"fastapi": False, "pymatgen": False, "scipy": False}


def test_cli_inspect_json_and_human_output() -> None:
    cif = str(FIXTURE_DIR / "SrTiO3.cif")

    json_result = runner.invoke(
        cli.app,
        ["inspect", cif, "--json", "--sites", "--bonds", "--algorithm", "minimum-distance"],
    )
    assert json_result.exit_code == 0
    payload = json.loads(json_result.output)
    assert payload["version"] == 1
    assert payload["structure"]["formula"] == "SrTiO3"
    assert payload["connectivity"]["algorithm"] == "minimum-distance"
    assert len(payload["sites"]) == 5
    assert len(payload["bonds"]) == payload["connectivity"]["bondRelationCount"]

    rich_result = runner.invoke(cli.app, ["inspect", cif])
    assert rich_result.exit_code == 0
    assert "SrTiO3" in rich_result.output
    assert "Pm-3m" in rich_result.output

    bad_result = runner.invoke(cli.app, ["inspect", cif, "--algorithm", "unknown-algo"])
    assert bad_result.exit_code == 1
    assert "Unsupported bond algorithm" in bad_result.output


@pytest.fixture
def render_calls(monkeypatch):
    import pretty_lattice.render_engine as engine
    from pretty_lattice.server.render_job import OUTPUT_TYPES

    calls = []

    def run(job, browser, backend, timeout, verbose):
        payload = json.loads(job.payload)
        calls.append((payload, browser, backend, timeout, verbose))
        print("third-party output")
        mime, magic = OUTPUT_TYPES[job.output_format]
        size = None if job.output_format == "zip" else 256
        meta = {
            "fileName": "unused",
            "mimeType": mime,
            "width": size,
            "height": size,
            "webglRenderer": "test renderer",
            "warnings": [{"path": "/scene/material", "message": "test warning", "code": "test"}],
        }
        if payload["includeResolvedSpec"]:
            meta["resolvedSpec"] = {
                "version": 1,
                "source": {"sha256": payload["sourceSha256"]},
                "polyhedra": {"edgeWidthScale": 1},
                "unitCell": {"lineWidthScale": 1},
                "atoms": {"radiusModel": "uniform"},
                "bonds": {"color": "#AAAAAA"},
                "legend": {"layout": "vertical"},
            }
        return job.validate_result(magic, mime, json.dumps(meta).encode()), "software"

    monkeypatch.setattr(engine, "run_browser", run)
    monkeypatch.setattr(engine, "discover_browser", lambda path: path or Path("chrome"))
    return calls


def test_render_cli_flags_json_and_gui_spec_reload(tmp_path, render_calls, monkeypatch):
    source = FIXTURE_DIR / "SrTiO3.cif"
    base = tmp_path / "input.json"
    base.write_text(
        json.dumps(
            {
                "version": 1,
                "camera": {"plane": [0, 0, 1], "up": [0, 1, 0]},
                "scene": {"fog": {"enabled": True}},
                "legend": {"visible": True},
                "export": {"format": "jpg"},
            }
        )
    )
    output = tmp_path / "out.png"
    written = tmp_path / "resolved.json"
    result = runner.invoke(
        cli.app,
        [
            "render",
            "--no-daemon",
            str(source),
            "--output",
            str(output),
            "--spec",
            str(base),
            "--strict",
            "--view",
            "-1, 1,0",
            "--roll",
            "0",
            "--material",
            "glossy",
            "--color-scheme",
            "jmol",
            "--algorithm",
            "minimum-distance",
            "--background",
            "transparent",
            "--width",
            "420",
            "--height",
            "300",
            "--fit",
            "--supersampling",
            "1",
            "--mesh-quality",
            "xhigh",
            "--combined",
            "--no-legend",
            "--axes",
            "--polyhedra",
            "--no-bonds",
            "--no-unit-cell",
            "--no-fog",
            "--write-spec",
            str(written),
            "--json",
            "--browser",
            "/custom/chrome",
            "--backend",
            "software",
            "--timeout",
            "4.5",
            "--verbose",
        ],
    )
    assert result.exit_code == 0, result.output
    assert "test warning" in result.stderr and "third-party output" in result.stderr
    summary = json.loads(result.stdout)
    assert summary.pop("elapsedMs") >= 0
    assert summary == {
        "file": str(output),
        "format": "png",
        "width": 256,
        "height": 256,
        "backend": "software",
        "webglRenderer": "test renderer",
        "writtenSpec": str(written),
        "warnings": [{"path": "/scene/material", "message": "test warning", "code": "test"}],
    }
    [(payload, browser, backend, timeout, verbose)] = render_calls
    assert (browser, backend, timeout, verbose) == (Path("/custom/chrome"), "software", 4.5, True)
    assert payload["strict"] and payload["includeResolvedSpec"]
    assert "fitToAspect" not in payload
    assert payload["scene"]["bondAlgorithm"] == "minimum-distance"
    assert payload["spec"] == {
        "version": 1,
        "camera": {"view": [-1, 1, 0], "rollDegrees": 0},
        "bonding": {"algorithm": "minimum-distance"},
        "polyhedra": {"visible": True},
        "bonds": {"visible": False},
        "unitCell": {"visible": False},
        "atoms": {"colorScheme": "jmol"},
        "scene": {"fog": {"enabled": False}, "material": "glossy"},
        "legend": {"visible": False},
        "axes": {"visible": True},
        "export": {
            "widthPx": 420,
            "heightPx": 300,
            "sizing": "fit",
            "format": "png",
            "background": "transparent",
            "supersampling": 1,
            "meshQuality": "xhigh",
            "composition": "combined",
        },
    }
    assert output.read_bytes() == b"\x89PNG\r\n\x1a\n"
    resolved = json.loads(written.read_text())
    assert written.read_text() == json.dumps(resolved, indent=2) + "\n"
    sessions = []
    monkeypatch.setattr(cli, "run_gui", lambda **kwargs: sessions.append(kwargs["launch_session"]))
    gui = runner.invoke(cli.app, [str(source), "--spec", str(written)])
    assert gui.exit_code == 0 and sessions[0].spec_dict == resolved


@pytest.mark.parametrize(
    "ext,options,fmt",
    [
        ("png", [], "png"),
        ("jpg", [], "jpg"),
        ("JPEG", [], "jpg"),
        ("pdf", [], "pdf"),
        ("zip", ["--legend", "--axes", "--no-combined"], "png"),
        ("zip", ["--format", "pdf"], "pdf"),
        ("zip", ["--spec", "base"], "jpg"),
    ],
)
def test_render_output_inference(tmp_path, render_calls, ext, options, fmt):
    spec = tmp_path / "figure.json"
    spec.write_text('{"version":1,"export":{"format":"jpg"}}')
    output = tmp_path / f"figure.{ext}"
    args = [str(spec) if arg == "base" else arg for arg in options]
    result = runner.invoke(
        cli.app,
        [
            "render",
            "--no-daemon",
            str(FIXTURE_DIR / "SrTiO3.cif"),
            "-o",
            str(output),
            "--json",
            *args,
        ],
    )
    assert result.exit_code == 0, result.output
    payload, _, backend, timeout, verbose = render_calls[0]
    assert (backend, timeout, verbose) == ("auto", 120, False)
    assert payload["spec"]["export"]["format"] == fmt
    assert payload["outputKind"] == ("zip" if ext == "zip" else "single")
    assert not payload["includeResolvedSpec"]
    summary = json.loads(result.stdout)
    assert summary["format"] == ("zip" if ext == "zip" else fmt)
    assert summary["writtenSpec"] is None


@pytest.mark.parametrize(
    "ext,options,expected",
    [
        ("png", ["--legend", "--no-combined"], "-o *.zip or --combined"),
        ("jpg", ["--background", "transparent"], "transparent"),
        ("jpeg", ["--spec", "base"], "transparent"),
        ("png", ["--view", "1,0,0", "--plane", "1,1,1"], "mutually exclusive"),
        ("pdf", ["--standard", "--view", "1,0,0"], "mutually exclusive"),
        ("png", ["--view", "bad"], "three comma-separated"),
        ("png", ["--plane", "0,0,0"], "non-zero"),
        ("png", ["--backend", "bad"], "--backend"),
        ("png", ["--timeout", "nan"], "--timeout"),
        ("png", ["--timeout", "0"], "--timeout"),
        ("png", ["--supersampling", "3"], "supersampling"),
        ("png", ["--format", "jpg"], "conflicts"),
        ("unknown", [], "output path"),
    ],
)
def test_render_cli_rejects_invalid_input_before_discovery(
    monkeypatch, tmp_path, ext, options, expected
):
    monkeypatch.setattr("pretty_lattice.render_client.discover_browser", pytest.fail)
    spec = tmp_path / "base.json"
    spec.write_text('{"version":1,"export":{"background":"transparent"}}')
    args = [str(spec) if arg == "base" else arg for arg in options]
    result = runner.invoke(
        cli.app,
        [
            "render",
            str(FIXTURE_DIR / "SrTiO3.cif"),
            "-o",
            str(tmp_path / f"out.{ext}"),
            "--json",
            *args,
        ],
    )
    assert result.exit_code == 1 and result.stdout == ""
    assert expected in result.stderr


def test_render_refuses_input_aliases_and_colliding_outputs(tmp_path, monkeypatch):
    monkeypatch.setattr("pretty_lattice.render_client.discover_browser", pytest.fail)
    source = tmp_path / "source.cif"
    source.write_text("original")
    alias = tmp_path / "alias.png"
    alias.hardlink_to(source)
    spec = tmp_path / "input.json"
    spec.write_text("{}")
    output = tmp_path / "out.png"
    for target, written in (
        (source, None),
        (alias, None),
        (spec, None),
        (output, source),
        (output, spec),
        (output, output),
    ):
        args = ["render", str(source), "-o", str(target), "--spec", str(spec)]
        if written:
            args.extend(["--write-spec", str(written)])
        result = runner.invoke(cli.app, args)
        assert result.exit_code == 1
        assert "overwrite" in result.stderr or "different paths" in result.stderr
    assert source.read_text() == "original" and spec.read_text() == "{}"


def test_render_keyboard_interrupt_exits_130(monkeypatch, tmp_path):
    def interrupt(*args, **kwargs):
        raise KeyboardInterrupt

    monkeypatch.setattr("pretty_lattice.render_client.render_file", interrupt)
    result = runner.invoke(cli.app, ["render", "file.cif", "-o", str(tmp_path / "out.png")])
    assert result.exit_code == 130
    assert result.stdout == "" and "interrupted" in result.stderr


@pytest.mark.parametrize(
    "flags",
    [
        ["a.cif"],
        ["-o", "a.png"],
        ["--spec", "a.json"],
        ["--fit"],
        ["--strict"],
        ["--view", "1,0,0"],
        ["--no-fog"],
        ["--no-combined"],
        ["--width", "256"],
        ["--write-spec", "spec.json"],
        ["--format", "pdf"],
    ],
)
def test_batch_rejects_single_file_options(monkeypatch, flags):
    monkeypatch.setattr("pretty_lattice.render_engine.render_batch", pytest.fail)
    result = runner.invoke(cli.app, ["render", "--batch", "manifest.json", "--json", *flags])
    assert result.exit_code == 1 and not result.stdout
    assert "--batch cannot be combined" in result.stderr


@pytest.mark.parametrize("args", [[], ["a.cif"], ["--output", "image.png"]])
def test_render_requires_batch_or_file_and_output(args):
    result = runner.invoke(cli.app, ["render", *args])
    assert result.exit_code == 1 and not result.stdout
    assert "FILE and -o/--output, or --batch" in result.stderr


def test_batch_cli_reuses_session_and_keeps_json_clean(tmp_path, monkeypatch, render_calls):
    import pretty_lattice.render_engine as engine
    from pretty_lattice.server.render_session import SessionState

    sessions = []

    def render(session, job):
        sessions.append(session)
        return engine.run_browser(
            job, Path("chrome"), session.backend, session.timeout, session.verbose
        )

    monkeypatch.setattr(engine.RenderSession, "render_job", render)
    root = tmp_path / "input"
    root.mkdir()
    (root / "out").mkdir()
    (root / "a.cif").write_bytes((FIXTURE_DIR / "SrTiO3.cif").read_bytes())
    (root / "shared.json").write_text(
        '{"version":1,"camera":{"rollDegrees":12},"export":{"widthPx":800}}'
    )
    (root / "job.json").write_text('{"version":1,"export":{"widthPx":500}}')
    manifest = root / "batch.json"
    manifest.write_text(
        json.dumps(
            {
                "version": 1,
                "defaults": {
                    "spec": "shared.json",
                    "strict": True,
                    "overrides": {"export": {"sizing": "fit"}},
                },
                "jobs": [
                    {"file": "a.cif", "output": "out/a.png", "writeSpec": "out/a.json"},
                    {
                        "file": "a.cif",
                        "output": "out/b.pdf",
                        "strict": False,
                        "overrides": {"camera": {"view": [1, 1, 0]}, "export": {"sizing": "fixed"}},
                    },
                    {"file": "a.cif", "output": "out/c.zip", "spec": "job.json"},
                ],
            }
        )
    )
    monkeypatch.chdir(tmp_path)
    result = runner.invoke(
        cli.app,
        [
            "render",
            "--batch",
            "input/batch.json",
            "--json",
            "--backend",
            "auto",
            "--browser",
            "chrome",
            "--timeout",
            "15",
            "--verbose",
        ],
    )
    assert result.exit_code == 0, result.stderr
    assert "third-party output" in result.stderr and "test warning" in result.stderr
    summary = json.loads(result.stdout)
    assert set(summary) == {"version", "totalJobs", "backend", "elapsedMs", "results"}
    assert summary["version"] == 1 and summary["totalJobs"] == 3
    assert summary["backend"] == "auto" and summary["elapsedMs"] >= 0
    assert [item["format"] for item in summary["results"]] == ["png", "pdf", "zip"]
    assert {item["backend"] for item in summary["results"]} == {"software"}
    assert summary["results"][0]["writtenSpec"] == str(root / "out/a.json")
    assert json.loads((root / "out/a.json").read_text())["version"] == 1
    assert (root / "out/a.png").read_bytes().startswith(b"\x89PNG")
    assert (root / "out/b.pdf").read_bytes().startswith(b"%PDF")
    assert (root / "out/c.zip").read_bytes().startswith(b"PK")
    assert len(sessions) == 3 and len(set(sessions)) == 1
    assert sessions[0].state == SessionState.STOPPED
    assert all(call[2:] == ("auto", 15, True) for call in render_calls)
    first, second, third = [call[0] for call in render_calls]
    assert all("fitToAspect" not in job for job in (first, second, third))
    assert first["strict"] and first["includeResolvedSpec"]
    assert first["spec"]["camera"] == {"rollDegrees": 12}
    assert first["spec"]["export"]["sizing"] == "fit"
    assert not second["strict"] and not second["includeResolvedSpec"]
    assert second["spec"]["camera"] == {"view": [1, 1, 0], "rollDegrees": 12}
    assert second["spec"]["export"] == {"widthPx": 800, "format": "pdf", "sizing": "fixed"}
    assert third["spec"]["export"] == {"widthPx": 500, "format": "png", "sizing": "fit"}
    assert "camera" not in third["spec"]


@pytest.mark.parametrize(
    "flags,camera",
    [
        (["--standard"], {}),
        (["--standard", "--roll", "180"], {"rollDegrees": -180}),
        (["--view", "1,0,0"], {"view": [1, 0, 0], "rollDegrees": 15}),
        (["--plane", "0,0,1", "--roll", "30"], {"plane": [0, 0, 1], "rollDegrees": 30}),
        (["--roll", "0"], {"plane": [0, 1, 0], "up": [1, 0, 0], "rollDegrees": 0}),
    ],
)
def test_render_cli_camera_reset_and_inherited_sizing(tmp_path, render_calls, flags, camera):
    path = tmp_path / "base.json"
    path.write_text(
        json.dumps(
            {
                "version": 1,
                "camera": {"plane": [0, 1, 0], "up": [1, 0, 0], "rollDegrees": 15},
                "export": {"sizing": "fit"},
            }
        )
    )
    result = runner.invoke(
        cli.app,
        [
            "render",
            "--no-daemon",
            str(FIXTURE_DIR / "SrTiO3.cif"),
            "--spec",
            str(path),
            "-o",
            str(tmp_path / "a.png"),
            *flags,
        ],
    )
    assert result.exit_code == 0, result.output
    spec = render_calls[0][0]["spec"]
    assert spec["camera"] == camera
    assert spec["export"]["sizing"] == "fit"


@pytest.mark.parametrize("flag", ["--preset", "--quality"])
def test_retired_render_options_are_not_aliases(flag):
    result = runner.invoke(cli.app, ["render", "a.cif", "-o", "a.png", flag, "glossy"])
    assert result.exit_code == 2
