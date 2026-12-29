# Architecture

## Product Boundary

Pretty Lattice focuses strictly on **crystal visualization and publication-ready figure export**.

- **Read-only on structure files**: prepare, relax, and analyze structures elsewhere, then bring them into Pretty Lattice for viewing, styling, and rendering.
- **Single rendering source of truth**: both the interactive browser GUI and programmatic/headless rendering share the exact same Three.js rendering and export pipeline so outputs are pixel-identical.
- **Zero JS toolchain for end users**: users install one Python package (`pretty-lattice`) and run `prl`. Static frontend assets are bundled into the Python wheel at release time (`scripts/build_release.py`).

## System Boundaries

```text
Structure file (CIF / POSCAR / ...)
  -> Python backend (src/pretty_lattice/)
       - structures/: pymatgen IO, normalization, symmetry, neighbor search,
         periodic images, bonding, coordination polyhedra -> SceneSpec JSON
       - data/: shared VESTA/Jmol colormaps and element radii (single source of truth)
       - Python SDK (import pretty_lattice as pl): Scene, Camera, Frame, Session,
         RenderResult.project(), geometry helpers -> RenderDocument v1 JSON
  -> Web frontend (web/src/)
       - model/: pure FigureDocumentState, FigureSpec v1 resolver/serializer
       - scene/: Three.js / R3F BatchedMesh rendering, crystallographic camera,
                 pooled offscreen WebGL export renderer
       - renderDocument/: crystal-agnostic RenderDocument v1 validator, double-precision
                          projection, batched primitives, unified Geist TTF PNG/PDF labels
       - export/: shared prepareFigureExport(), raster compositing, legend, axes, PDF, ZIP
       - render/: bare /render headless runner supporting crystal and document jobs
       - app/: interactive UI shell, launch-session hydration, & workspace store
```

### Python (`src/pretty_lattice/`)

Owns structure IO, crystallographic/materials analysis, `SceneSpec` generation, `FigureSpec v1` validation (`figure_spec.py`), local inspection (`inspect_structure.py`), headless browser orchestration (`render_engine.py`), local HTTP serving, and CLI commands (`prl`).

- Core domain modules (`structures/`) stay decoupled from FastAPI/HTTP and expose lazy public entry points via `pretty_lattice.structures`.
- Server state (structure parse cache, concurrency limiter, ephemeral `LaunchSession` / `RenderJob`) lives on `app.state` in `server/app.py`.
- CLI (`cli.py` via `PrettyLatticeGroup`):
  - `prl [FILE] [--spec SPEC]` / `prl gui ...`: starts the local GUI (preloading `FILE` + `SPEC` via an ephemeral `/api/launch-session` token without adding UI chrome).
  - `prl inspect FILE [--json]`: fast Python-only structure summary, bond families, polyhedra, and view suggestions.
  - `prl render FILE -o OUT [--spec SPEC]` uses a detached worker by default. The lightweight client reads inputs, sends structure bytes, a basename and validated options over loopback, checks the binary result and atomically replaces each output. Only the client knows the destinations.
  - `render_runtime.py` isolates workers by protocol, Python environment and sources, built web assets, browser, backend, idle timeout and Linux display environment. A startup lock protects discovery and generation-owned state cleanup. Superseded workers drain independently and expire when idle.
  - `render_worker.py` authenticates CLI and Python SDK requests on a dedicated loopback port (Protocol v3 supporting discriminated `kind: "crystal"` and `kind: "document"` jobs with bounded payload/queue budgets). A bounded FIFO feeds one `RenderSession`. Chromium uses a separate server and `/render#session=<sessionToken>`, with a fresh token for each result. The session replaces failed browsers and reuses a successful SwiftShader fallback for subsequent jobs in that session.
  - `--no-daemon` runs the original one-shot renderer. `--batch` owns an in-process `RenderSession` for the whole manifest.
  - `prl schema`: prints the machine-readable `FigureSpec v1` JSON Schema.
- Stack: Python 3.12+, `uv`, FastAPI, Uvicorn, Typer, Pydantic, `pymatgen-core`, NumPy, SciPy.

### Web (`web/src/`)

Owns visual state, 3D rendering, camera interaction, and figure export.

- **State separation**:
  - `FigureSpec v1` (`src/pretty_lattice/figure_spec.py` & `web/src/model/figureSpecResolver.ts`): public, sparse, object-centric declarative protocol (`version`, `source`, `structure`, `bonding`, `camera`, `atoms`, `bonds`, `polyhedra`, `unitCell`, `scene`, `legend`, `axes`, `export`).
  - `FigureDocumentState` (`model/figureDocument.ts`): internal editable GUI document state.
  - `PreviewSettingsState`: interactive viewport preferences (mode, sensitivity, inertia, mesh quality, FPS overlay).
  - Workspace UI & Runtime state: panels, selection, loading, export projection cache, and imperative Three.js bridges (`cameraInteractionStore`, `previewFpsStore`).
- **Rendering & Export**: `scene/` and `export/` stay decoupled from `app/` UI chrome and `i18n` so offscreen rendering can be driven headlessly with identical visual output.
- Stack: Bun, Vite, TypeScript, React, Tailwind CSS, shadcn/ui (`radix-ui`), Three.js + React Three Fiber.
