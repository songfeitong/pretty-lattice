# Architecture

## Product Boundary

Pretty Lattice focuses strictly on **crystal visualization and publication-ready figure export**.

- **Read-only on structure files**: prepare, relax, and analyze structures elsewhere, then bring them into Pretty Lattice for viewing, styling, and rendering.
- **Single rendering source of truth**: both the interactive browser GUI and programmatic/headless rendering share the exact same Three.js rendering and export pipeline so outputs are pixel-identical.
- **Zero JS toolchain for end users**: users install one Python package (`pretty-lattice`) and run `prl`. Static frontend assets are bundled into the Python wheel at release time (`scripts/build_release.py`).

## System Boundaries

```text
Structure file (CIF / POSCAR / ...)
  -> Python backend (src/pretty_lattice/structures/)
       - pymatgen IO, normalization, symmetry, neighbor search,
         periodic images, bonding, coordination polyhedra
       - outputs canonical SceneSpec JSON (contract: scene_contract.json)
  -> Web frontend (web/src/)
       - model/: pure, JSON-serializable FigureDocumentState, FigureSpec v1
                 resolver/serializer, and visual policies
       - scene/: Three.js / R3F BatchedMesh rendering, crystallographic camera,
                 pooled offscreen WebGL export renderer
       - export/: shared prepareFigureExport(), lossless raster compositing,
                  legend, crystal axes, PDF text, ZIP
       - render/: bare /render headless runner (zero GUI chrome)
       - app/: interactive UI shell, launch-session hydration, & workspace store
```

### Python (`src/pretty_lattice/`)

Owns structure IO, crystallographic/materials analysis, `SceneSpec` generation, `FigureSpec v1` validation (`figure_spec.py`), local inspection (`inspect_structure.py`), headless browser orchestration (`render_engine.py`), local HTTP serving, and CLI commands (`prl`).

- Core domain modules (`structures/`) stay decoupled from FastAPI/HTTP and expose lazy public entry points via `pretty_lattice.structures`.
- Server state (structure parse cache, concurrency limiter, ephemeral `LaunchSession` / `RenderJob`) lives on `app.state` in `server/app.py`.
- CLI (`cli.py` via `PrettyLatticeGroup`):
  - `prl [FILE] [--spec SPEC]` / `prl gui ...`: starts the local GUI (preloading `FILE` + `SPEC` via an ephemeral `/api/launch-session` token without adding UI chrome).
  - `prl inspect FILE [--json]`: fast Python-only structure summary, bond families, polyhedra, and view suggestions.
  - `prl render FILE -o OUT [--spec SPEC]`: starts an ephemeral `127.0.0.1:0` server + headless Chromium hitting `/render#<token>`, which runs the exact shared export pipeline and `POST`s binary PNG/JPG/PDF/ZIP back for atomic publish (with automatic GPU → SwiftShader fallback).
  - `prl schema`: prints the machine-readable `FigureSpec v1` JSON Schema.
- Stack: Python 3.12+, `uv`, FastAPI, Uvicorn, Typer, Pydantic, `pymatgen-core`, NumPy, SciPy.

### Web (`web/src/`)

Owns visual state, 3D rendering, camera interaction, and figure export.

- **State separation**:
  - `FigureDocumentState` (`model/figureSpec.ts`): canonical, JSON-serializable figure settings (`bonding`, `display`, `style`, `camera`, `lighting`, `export`).
  - `PreviewSettingsState`: interactive viewport preferences (mode, sensitivity, inertia, mesh quality, FPS overlay).
  - Workspace UI & Runtime state: panels, selection, loading, export projection cache, and imperative Three.js bridges (`cameraInteractionStore`, `previewFpsStore`).
- **Rendering & Export**: `scene/` and `export/` stay decoupled from `app/` UI chrome and `i18n` so offscreen rendering can be driven headlessly with identical visual output.
- Stack: Bun, Vite, TypeScript, React, Tailwind CSS, shadcn/ui (`radix-ui`), Three.js + React Three Fiber.
