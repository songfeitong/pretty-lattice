# Development Setup

## Python

Run the local GUI server:

```bash
uv run prl
```

Useful development options:

```bash
uv run prl --no-open
uv run prl --reload
uv run prl -p 0
uv run prl --verbose
```

Run checks:

```bash
uv run ruff check .
uv run pytest
```

## Headless rendering

Install Chrome, Chromium, Edge or Brave. In a source checkout, build the web bundle
after changing frontend code. Packaged releases already include it.

```bash
(cd web && bun install && bun run build)
uv run prl render tests/fixtures/structures/SrTiO3.cif --view 1,1,0 --preset glossy \
  --polyhedra --legend --axes --combined --write-spec fig.json --json -o fig.png
uv run prl tests/fixtures/structures/SrTiO3.cif --spec fig.json
```

Use `--browser PATH` or `PRETTY_LATTICE_BROWSER` to select an executable.
The default `--backend auto` tries GPU rendering and retries with SwiftShader only
on WebGL2 context creation failure. Both attempts share the browser timeout.
Use `--backend software` to start with SwiftShader.

CLI flags override the input FigureSpec. The output extension selects PNG, JPEG,
PDF or a ZIP archive. For separate components, use `--no-combined --legend --axes
-o figure.zip`. The archive uses `--format`, then the spec format, then PNG.
With `--json`, stdout contains only the summary. Diagnostics go to stderr.

## Web

Install frontend dependencies:

```bash
cd web
bun install
```

Run the Vite development server:

```bash
bun run dev
```

Run frontend checks:

```bash
bun run test
bun run typecheck
bun run build
```

## Current Development Flow

For now, run the Python server and Vite server separately:

```bash
uv run prl --no-open
cd web && bun run dev
```

Open the Vite URL in the browser. For release builds, run `uv run python scripts/build_release.py`
to build `web/dist`, copy the static bundle into `src/pretty_lattice/web_static/`, build and verify
the Python wheel and source distribution, and clean up the temporary static files.
