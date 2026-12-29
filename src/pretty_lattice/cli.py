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
        help="Treat FigureSpec mismatches or unresolved references as errors.",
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


def _vector_option(value: str) -> list[float]:
    try:
        vector = [float(coefficient) for coefficient in value.split(",")]
    except ValueError:
        vector = []
    if len(vector) != 3:
        raise ValueError(f"Expected three comma-separated numbers, got {value!r}.")
    return vector


def _explicit_choice(flag: bool | None, enabled: str, disabled: str) -> str | None:
    if flag is None:
        return None
    return enabled if flag else disabled


def _explicit(**values: object) -> dict:
    return {key: value for key, value in values.items() if value is not None and value != {}}


@app.command(context_settings={"help_option_names": HELP_OPTION_NAMES})
def render(
    ctx: typer.Context,
    file: Annotated[Path | None, typer.Argument(help="Crystal structure file to render.")] = None,
    output: Annotated[
        Path | None, typer.Option("--output", "-o", help="PNG, JPG, PDF or ZIP path.")
    ] = None,
    no_daemon: Annotated[
        bool, typer.Option("--no-daemon", help="Render in this process without a worker.")
    ] = False,
    batch: Annotated[
        Path | None, typer.Option("--batch", help="Render a JSON manifest in a shared browser.")
    ] = None,
    spec: SpecOption = None,
    strict: StrictOption = False,
    view: Annotated[str | None, typer.Option(help="Direct lattice direction u,v,w.")] = None,
    plane: Annotated[str | None, typer.Option(help="Reciprocal plane normal h,k,l.")] = None,
    standard: Annotated[bool, typer.Option("--standard", help="Naumann standard view.")] = False,
    roll: Annotated[float | None, typer.Option(help="Camera roll in degrees.")] = None,
    material: Annotated[str | None, typer.Option(help="Material preset.")] = None,
    color_scheme: Annotated[str | None, typer.Option(help="Element color scheme.")] = None,
    algorithm: Annotated[
        str | None, typer.Option(help="crystal-nn, minimum-distance or cut-off-dict.")
    ] = None,
    background: Annotated[
        str | None, typer.Option("--bg", "--background", help="white, black or transparent.")
    ] = None,
    width: Annotated[int | None, typer.Option(min=64, max=6000)] = None,
    height: Annotated[int | None, typer.Option(min=64, max=6000)] = None,
    fit: Annotated[
        bool | None, typer.Option("--fit/--no-fit", help="Fit the projected aspect ratio.")
    ] = None,
    output_format: Annotated[
        str | None, typer.Option("--format", help="png, jpg or pdf. Defaults to output extension.")
    ] = None,
    supersampling: Annotated[int | None, typer.Option(help="1, 2 or 4.")] = None,
    mesh_quality: Annotated[str | None, typer.Option(help="low, medium, high or xhigh.")] = None,
    combined: Annotated[bool | None, typer.Option("--combined/--no-combined")] = None,
    legend: Annotated[bool | None, typer.Option("--legend/--no-legend")] = None,
    axes: Annotated[bool | None, typer.Option("--axes/--no-axes")] = None,
    polyhedra: Annotated[bool | None, typer.Option("--polyhedra/--no-polyhedra")] = None,
    bonds: Annotated[bool | None, typer.Option("--bonds/--no-bonds")] = None,
    unit_cell: Annotated[bool | None, typer.Option("--unit-cell/--no-unit-cell")] = None,
    fog: Annotated[bool | None, typer.Option("--fog/--no-fog")] = None,
    write_spec: Annotated[
        Path | None, typer.Option(help="Save the resolved FigureSpec for reuse.")
    ] = None,
    json_output: Annotated[bool, typer.Option("--json", help="Print a JSON summary.")] = False,
    browser: Annotated[Path | None, typer.Option(help="Chromium browser executable.")] = None,
    backend: Annotated[str, typer.Option(help="auto, gpu or software.")] = "auto",
    timeout: Annotated[float, typer.Option(help="Browser timeout in seconds.")] = 120,
    verbose: Annotated[
        bool,
        typer.Option("--verbose", help="Show worker details or isolated browser and server logs."),
    ] = False,
) -> None:
    """Export a figure using the GUI renderer in a headless Chromium browser."""
    import sys
    from contextlib import redirect_stdout

    try:
        with redirect_stdout(sys.stderr):
            if batch is not None:
                from pretty_lattice.render_engine import render_batch

                shared = {
                    "batch",
                    "no_daemon",
                    "json_output",
                    "browser",
                    "backend",
                    "timeout",
                    "verbose",
                }
                if any(
                    name not in shared and not _parameter_uses_default(ctx, name)
                    for name in ctx.params
                ):
                    raise ValueError(
                        "--batch cannot be combined with FILE, -o or single-file render options."
                    )
                summary = render_batch(
                    batch, browser=browser, backend=backend, timeout=timeout, verbose=verbose
                )
            else:
                if file is None or output is None:
                    raise ValueError("Provide FILE and -o/--output, or --batch MANIFEST.json.")
                overrides = _explicit(
                    camera=_explicit(
                        view=_vector_option(view) if view is not None else None,
                        plane=_vector_option(plane) if plane is not None else None,
                        standard=standard or None,
                        rollDegrees=roll,
                    ),
                    bonding=_explicit(algorithm=algorithm),
                    atoms=_explicit(colorScheme=color_scheme),
                    bonds=_explicit(visible=bonds),
                    polyhedra=_explicit(visible=polyhedra),
                    unitCell=_explicit(visible=unit_cell),
                    scene=_explicit(material=material, fog=_explicit(enabled=fog)),
                    legend=_explicit(visible=legend),
                    axes=_explicit(visible=axes),
                    export=_explicit(
                        widthPx=width,
                        heightPx=height,
                        sizing=_explicit_choice(fit, "fit", "fixed"),
                        format=output_format,
                        background=background,
                        supersampling=supersampling,
                        meshQuality=mesh_quality,
                        composition=_explicit_choice(combined, "combined", "separate"),
                    ),
                )
                if no_daemon:
                    from pretty_lattice.render_engine import render_file
                else:
                    from pretty_lattice.render_client import render_file
                summary = render_file(
                    file,
                    output,
                    overrides=overrides,
                    spec_path=spec,
                    strict=strict,
                    write_spec=write_spec,
                    browser=browser,
                    backend=backend,
                    timeout=timeout,
                    verbose=verbose,
                )
    except KeyboardInterrupt:
        typer.echo("Render interrupted.", err=True)
        raise typer.Exit(code=130) from None
    except (OSError, ValueError, RuntimeError) as exc:
        typer.echo(f"Render failed: {exc}", err=True)
        raise typer.Exit(code=1) from exc

    for result in summary["results"] if batch is not None else [summary]:
        for warning in result["warnings"]:
            typer.echo(f"Warning: {warning['message']}", err=True)
    if json_output:
        typer.echo(json.dumps(summary))
    elif batch is not None:
        typer.echo(f"Rendered {summary['totalJobs']} jobs ({summary['elapsedMs']} ms)", err=True)
    else:
        typer.echo(f"Rendered {output} ({summary['backend']}, {summary['elapsedMs']} ms)", err=True)


worker = typer.Typer(help="Manage local render workers.", no_args_is_help=True)
app.add_typer(worker, name="worker")
WorkerJsonOption = Annotated[bool, typer.Option("--json", help="Print machine-readable JSON.")]


@worker.command("status")
def worker_status(json_output: WorkerJsonOption = False) -> None:
    """List running render workers."""
    _manage_workers(False, json_output)


@worker.command("stop")
def worker_stop(json_output: WorkerJsonOption = False) -> None:
    """Drain pending renders and stop all local workers."""
    _manage_workers(True, json_output)


def _manage_workers(stop: bool, json_output: bool) -> None:
    from pretty_lattice.render_runtime import workers

    try:
        records = workers(stop=stop)
    except (OSError, ValueError, RuntimeError) as exc:
        typer.echo(f"Worker management failed: {exc}", err=True)
        raise typer.Exit(code=1) from exc
    status = "stopped" if stop or not records else "running"
    if json_output:
        report = {"status": status, "workers": [] if stop else records}
        if stop:
            report["stopped"] = [row["pid"] for row in records]
        typer.echo(json.dumps(report))
    elif stop or not records:
        typer.echo(f"Stopped {len(records)} worker(s)." if stop else "stopped")
    else:
        for row in records:
            typer.echo(
                f"{row['status']} PID {row['pid']} on port {row['port']} "
                f"({row['backend']}, {row['browser']}) "
                f"uptime {row['uptimeSeconds']:.1f}s, {row['jobsServed']} jobs, "
                f"idle timeout {row['idleTimeoutSeconds']:g}s"
            )
