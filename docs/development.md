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
