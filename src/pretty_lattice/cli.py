from __future__ import annotations

from typing import Annotated

import typer
from rich.console import Console

from pretty_lattice.server.launcher import (
    DEFAULT_HOST,
    DEFAULT_PORT,
    current_version,
    run_gui,
)

HELP_OPTION_NAMES = ["-h", "--help"]

HostOption = Annotated[str, typer.Option(help="Host address for the local GUI server.")]
PortOption = Annotated[
    int,
    typer.Option(
        "--port",
        "-p",
        help=(
            "Port for the local GUI server. The default falls back automatically; "
            "use 0 for any free port."
        ),
    ),
]
NoOpenOption = Annotated[
    bool,
    typer.Option("--no-open", help="Do not open the browser automatically."),
]
ReloadOption = Annotated[bool, typer.Option(help="Reload the server when Python files change.")]
VerboseOption = Annotated[
    bool,
    typer.Option("--verbose", help="Show server startup and request logs."),
]


def _print_version(show_version: bool) -> None:
    if show_version:
        typer.echo(f"Pretty Lattice {current_version()}")
        raise typer.Exit()


app = typer.Typer(
    help="Start the Pretty Lattice local GUI.",
    context_settings={"help_option_names": HELP_OPTION_NAMES},
    subcommand_metavar="",
)


@app.callback(invoke_without_command=True)
def main(
    ctx: typer.Context,
    version: Annotated[
        bool,
        typer.Option(
            "--version",
            "-V",
            help="Show the installed Pretty Lattice version.",
            callback=_print_version,
            is_eager=True,
        ),
    ] = False,
    host: HostOption = DEFAULT_HOST,
    port: PortOption = DEFAULT_PORT,
    no_open: NoOpenOption = False,
    reload: ReloadOption = False,
    verbose: VerboseOption = False,
) -> None:
    """Start the Pretty Lattice local GUI."""
    if ctx.invoked_subcommand is None:
        _run_gui(
            host=host,
            port=port,
            no_open=no_open,
            reload=reload,
            verbose=verbose,
            fallback_to_available_port=_parameter_uses_default(ctx, "port"),
        )


def _parameter_uses_default(ctx: typer.Context, name: str) -> bool:
    source = ctx.get_parameter_source(name)
    return getattr(source, "name", None) == "DEFAULT"


def _run_gui(
    host: str,
    port: int,
    no_open: bool,
    reload: bool,
    verbose: bool,
    fallback_to_available_port: bool,
) -> None:
    try:
        run_gui(
            host=host,
            port=port,
            no_open=no_open,
            reload=reload,
            verbose=verbose,
            fallback_to_available_port=fallback_to_available_port,
        )
    except OSError as exc:
        Console(stderr=True).print(
            f"[red]Could not bind local server on {host}:{port}:[/red] {exc}"
        )
        raise typer.Exit(code=1) from exc


@app.command(context_settings={"help_option_names": HELP_OPTION_NAMES}, hidden=True)
def gui(
    ctx: typer.Context,
    host: HostOption = DEFAULT_HOST,
    port: PortOption = DEFAULT_PORT,
    no_open: NoOpenOption = False,
    reload: ReloadOption = False,
    verbose: VerboseOption = False,
) -> None:
    """Start the local Pretty Lattice GUI server.

    Kept as a compatibility alias for `prl`.
    """
    _run_gui(
        host=host,
        port=port,
        no_open=no_open,
        reload=reload,
        verbose=verbose,
        fallback_to_available_port=_parameter_uses_default(ctx, "port"),
    )
