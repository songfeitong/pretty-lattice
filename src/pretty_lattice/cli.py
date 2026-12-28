from __future__ import annotations

import json
from pathlib import Path
from typing import Annotated

import click
import typer
from rich.console import Console
from typer.core import TyperGroup

from pretty_lattice.server.launcher import (
    DEFAULT_HOST,
    DEFAULT_PORT,
    current_version,
    run_gui,
)

HELP_OPTION_NAMES = ["-h", "--help"]
_ROOT_GUI_OPTION_NAMES = ("host", "port", "no_open", "reload", "verbose", "spec", "strict")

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
SpecOption = Annotated[
    Path | None,
    typer.Option(
        "--spec",
        help="Path to a FigureSpec v1 JSON file to preload with a structure.",
    ),
]
StrictOption = Annotated[
    bool,
    typer.Option(
        "--strict",
        help="Treat FigureSpec mismatches or unresolved references as errors in the GUI.",
    ),
]


class PrettyLatticeGroup(TyperGroup):
    """Route `prl <file> [args...]` to `gui <file> [args...]` unless args[0] is a command."""

    def resolve_command(
        self,
        ctx: click.Context,
        args: list[str],
    ) -> tuple[str | None, click.Command | None, list[str]]:
        if args and not args[0].startswith("-"):
            cmd_name = args[0]
            cmd = self.get_command(ctx, cmd_name)
            if cmd is not None:
                return cmd_name, cmd, args[1:]
            gui_cmd = self.get_command(ctx, "gui")
            if gui_cmd is not None:
                return "gui", gui_cmd, args
        return super().resolve_command(ctx, args)


def _print_version(show_version: bool) -> None:
    if show_version:
        typer.echo(f"Pretty Lattice {current_version()}")
        raise typer.Exit()


app = typer.Typer(
    cls=PrettyLatticeGroup,
    help="Start the Pretty Lattice local GUI.",
    context_settings={"help_option_names": HELP_OPTION_NAMES},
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
    spec: SpecOption = None,
    strict: StrictOption = False,
) -> None:
    """Start the Pretty Lattice local GUI."""
    if ctx.invoked_subcommand is None:
        _validate_gui_launch_options(file=None, spec=spec, strict=strict, reload=reload)
        _run_gui(
            host=host,
            port=port,
            no_open=no_open,
            reload=reload,
            verbose=verbose,
            fallback_to_available_port=_parameter_uses_default(ctx, "port"),
        )
        return

    if ctx.invoked_subcommand != "gui":
        for option_name in _ROOT_GUI_OPTION_NAMES:
            if not _parameter_uses_default(ctx, option_name):
                flag = "--" + option_name.replace("_", "-")
                raise click.UsageError(
                    f"Option '{flag}' is only valid when launching the GUI (prl or prl gui).",
                    ctx=ctx,
                )


def _parameter_uses_default(ctx: click.Context, name: str) -> bool:
    source = ctx.get_parameter_source(name)
    return getattr(source, "name", None) == "DEFAULT"


def _merge_gui_param(
    ctx: typer.Context,
    name: str,
    local_value: object,
) -> object:
    if not _parameter_uses_default(ctx, name):
        return local_value
    parent = ctx.parent
    if parent is not None and name in parent.params and not _parameter_uses_default(parent, name):
        return parent.params[name]
    return local_value


def _port_uses_default(ctx: typer.Context) -> bool:
    if not _parameter_uses_default(ctx, "port"):
        return False
    parent = ctx.parent
    if (
        parent is not None
        and "port" in parent.params
        and not _parameter_uses_default(parent, "port")
    ):
        return False
    return True


def _validate_gui_launch_options(
    *,
    file: Path | None,
    spec: Path | None,
    strict: bool,
    reload: bool,
) -> None:
    stderr = Console(stderr=True)
    if spec is not None and file is None:
        stderr.print("[red]Invalid options:[/red] --spec requires a structure file.")
        raise typer.Exit(code=1)
    if strict and file is None:
        stderr.print("[red]Invalid options:[/red] --strict requires a structure file.")
        raise typer.Exit(code=1)
    if reload and (file is not None or spec is not None):
        stderr.print(
            "[red]Invalid options:[/red] --reload cannot be combined with a preloaded "
            "structure file or --spec."
        )
        raise typer.Exit(code=1)


def _run_gui(
    host: str,
    port: int,
    no_open: bool,
    reload: bool,
    verbose: bool,
    fallback_to_available_port: bool,
    file: Path | None = None,
    spec: Path | None = None,
    strict: bool = False,
) -> None:
    launch_session = None
    if file is not None:
        from pretty_lattice.figure_spec import FigureSpecValidationError
        from pretty_lattice.server.launch_session import (
            LaunchSessionError,
            create_launch_session,
        )

        try:
            launch_session = create_launch_session(
                file,
                spec_path=spec,
                strict=strict,
            )
        except (LaunchSessionError, FigureSpecValidationError) as exc:
            Console(stderr=True).print(f"[red]Could not prepare launch session:[/red] {exc}")
            raise typer.Exit(code=1) from exc

    try:
        if launch_session is not None:
            run_gui(
                host=host,
                port=port,
                no_open=no_open,
                reload=reload,
                verbose=verbose,
                fallback_to_available_port=fallback_to_available_port,
                launch_session=launch_session,
            )
        else:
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


@app.command(context_settings={"help_option_names": HELP_OPTION_NAMES})
def gui(
    ctx: typer.Context,
    file: Annotated[
        Path | None,
        typer.Argument(help="Optional structure file to preload in the local GUI."),
    ] = None,
    spec: SpecOption = None,
    strict: StrictOption = False,
    host: HostOption = DEFAULT_HOST,
    port: PortOption = DEFAULT_PORT,
    no_open: NoOpenOption = False,
    reload: ReloadOption = False,
    verbose: VerboseOption = False,
) -> None:
    """Start the local Pretty Lattice GUI server."""
    merged_host = str(_merge_gui_param(ctx, "host", host))
    merged_port = int(_merge_gui_param(ctx, "port", port))  # type: ignore[arg-type]
    merged_no_open = bool(_merge_gui_param(ctx, "no_open", no_open))
    merged_reload = bool(_merge_gui_param(ctx, "reload", reload))
    merged_verbose = bool(_merge_gui_param(ctx, "verbose", verbose))
    merged_spec = _merge_gui_param(ctx, "spec", spec)
    resolved_spec = merged_spec if isinstance(merged_spec, Path) else None
    merged_strict = bool(_merge_gui_param(ctx, "strict", strict))

    _validate_gui_launch_options(
        file=file,
        spec=resolved_spec,
        strict=merged_strict,
        reload=merged_reload,
    )

    fallback = _port_uses_default(ctx)
    if file is not None or resolved_spec is not None or merged_strict:
        _run_gui(
            host=merged_host,
            port=merged_port,
            no_open=merged_no_open,
            reload=merged_reload,
            verbose=merged_verbose,
            fallback_to_available_port=fallback,
            file=file,
            spec=resolved_spec,
            strict=merged_strict,
        )
        return

    _run_gui(
        host=merged_host,
        port=merged_port,
        no_open=merged_no_open,
        reload=merged_reload,
        verbose=merged_verbose,
        fallback_to_available_port=fallback,
    )


@app.command(context_settings={"help_option_names": HELP_OPTION_NAMES})
def inspect(
    file: Annotated[Path, typer.Argument(help="Crystal structure file to inspect.")],
    json_output: Annotated[
        bool,
        typer.Option("--json", help="Print machine-readable JSON output to stdout."),
    ] = False,
    connectivity: Annotated[
        bool,
        typer.Option(
            "--connectivity",
            help="Force connectivity analysis on large structures (>= 1024 atoms).",
        ),
    ] = False,
    algorithm: Annotated[
        str | None,
        typer.Option(
            "--algorithm",
            help="Bond perception algorithm (crystal-nn, minimum-distance, cut-off-dict).",
        ),
    ] = None,
    sites: Annotated[
        bool,
        typer.Option("--sites", help="Include canonical unit-cell sites."),
    ] = False,
    bonds: Annotated[
        bool,
        typer.Option("--bonds", help="Include deduplicated logical bond relations."),
    ] = False,
    symprec: Annotated[
        float,
        typer.Option("--symprec", help="Symmetry precision tolerance in Angstroms."),
    ] = 1e-5,
) -> None:
    """Inspect a crystal structure file without starting the GUI server."""
    from pretty_lattice.inspect_structure import (
        inspect_structure_file,
        render_inspection_rich,
    )
    from pretty_lattice.structures.preview_limits import PreviewLimitExceeded
    from pretty_lattice.structures.readers import StructureReadError
    from pretty_lattice.structures.schema import (
        CustomBondRecalculationError,
        UnsupportedBondAlgorithmError,
    )

    try:
        report = inspect_structure_file(
            file,
            include_connectivity=connectivity,
            bond_algorithm=algorithm,
            include_sites=sites,
            include_bonds=bonds,
            symprec=symprec,
        )
    except (
        StructureReadError,
        UnsupportedBondAlgorithmError,
        CustomBondRecalculationError,
        PreviewLimitExceeded,
        ValueError,
    ) as exc:
        Console(stderr=True).print(f"[red]Inspection failed:[/red] {exc}")
        raise typer.Exit(code=1) from exc

    if json_output:
        typer.echo(json.dumps(report, indent=2))
        return

    render_inspection_rich(report, console=Console())


@app.command(context_settings={"help_option_names": HELP_OPTION_NAMES})
def schema() -> None:
    """Print the FigureSpec v1 JSON Schema."""
    from pretty_lattice.figure_spec import figure_spec_json_schema

    typer.echo(json.dumps(figure_spec_json_schema(), indent=2))
