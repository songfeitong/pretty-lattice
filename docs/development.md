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
uv run --extra animation pytest tests/test_animation.py tests/test_volume_animation.py
```

The last command exercises ASE input and a real FFmpeg encode/decode.
After building the web bundle, set `PRETTY_LATTICE_BROWSER` to the absolute
path of a Chromium executable and repeat it to also check the full path
from scene and volume through SwiftShader to decoded H.264 frames. The same
variable enables WebGL pixel tests in `cd web && bun run test`. See the
[animation examples](../examples/animation/README.md) for visual checks.

## Headless rendering

Install Chrome, Chromium, Edge or Brave. In a source checkout, build the web bundle
after changing frontend code. Packaged releases already include it.

```bash
(cd web && bun install && bun run build)
uv run prl render tests/fixtures/structures/SrTiO3.cif --view 1,1,0 --material glossy \
  --polyhedra --legend --axes --combined --write-spec fig.json --json -o fig.png
uv run prl tests/fixtures/structures/SrTiO3.cif --spec fig.json
```

Use `--browser PATH` or `PRETTY_LATTICE_BROWSER` to select an executable.
The default `--backend auto` tries GPU rendering and retries with SwiftShader only
on WebGL2 context creation failure. Both attempts share the browser timeout.
The session reuses a successful fallback and reports
`webgl2-gpu-fallback-to-software` on every affected render. Use `--backend gpu`
to disable fallback or `--backend software` to start with SwiftShader.

On Linux without `DISPLAY` or `WAYLAND_DISPLAY`, GPU launches request ANGLE
with EGL. Changing either display variable selects a separate worker. Check
`result.webgl_renderer` to see which driver Chromium actually used.

Single-file renders start a local worker on demand. Use `prl worker status --json`
to check its PID, backend, uptime, pending jobs and completed renders. Workers
exit after 300 idle seconds by default. Set `PRETTY_LATTICE_WORKER_IDLE_SECONDS`
to a positive number to change this. Set `PRETTY_LATTICE_RUNTIME_DIR` to a
private directory (0700 on POSIX) to isolate state, especially in tests.
`prl worker stop [--json]` drains and stops all workers in that directory.
A worker accepts one active job and 16 waiting jobs. If it returns
`worker-busy`, retry after the pending count drops.

Use `prl render --no-daemon` for isolated CI jobs, or add `--verbose` to that
command for browser and server logs. `prl render --batch MANIFEST.json` runs a
single in-process session and closes it after the batch.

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
