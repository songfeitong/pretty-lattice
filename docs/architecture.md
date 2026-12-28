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
       - model/: pure, JSON-serializable FigureDocumentState & visual policies
       - scene/: Three.js / R3F BatchedMesh rendering, crystallographic camera,
                 pooled offscreen WebGL export renderer
       - export/: lossless raster compositing, legend, crystal axes, PDF text, ZIP
       - app/: interactive UI shell & per-instance workspace store
```

### Python (`src/pretty_lattice/`)

Owns structure IO, crystallographic/materials analysis, `SceneSpec` generation, local HTTP serving, and CLI commands (`prl`).

- Core domain modules (`structures/`) stay decoupled from FastAPI/HTTP and expose lazy public entry points via `pretty_lattice.structures`.
- Server state (structure parse cache, concurrency limiter) lives on `app.state` in `server/app.py`.
- Stack: Python 3.12+, `uv`, FastAPI, Uvicorn, Typer, `pymatgen-core`, NumPy, SciPy.

### Web (`web/src/`)

Owns visual state, 3D rendering, camera interaction, and figure export.

- **State separation**:
  - `FigureDocumentState` (`model/figureSpec.ts`): canonical, JSON-serializable figure settings (`bonding`, `display`, `style`, `camera`, `lighting`, `export`).
  - `PreviewSettingsState`: interactive viewport preferences (mode, sensitivity, inertia, mesh quality, FPS overlay).
  - Workspace UI & Runtime state: panels, selection, loading, export projection cache, and imperative Three.js bridges (`cameraInteractionStore`, `previewFpsStore`).
- **Rendering & Export**: `scene/` and `export/` stay decoupled from `app/` UI chrome and `i18n` so offscreen rendering can be driven headlessly with identical visual output.
- Stack: Bun, Vite, TypeScript, React, Tailwind CSS, shadcn/ui (`radix-ui`), Three.js + React Three Fiber.
