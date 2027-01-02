# Architecture

## Product Boundary

Pretty Lattice renders publication figures from crystal structures and Cartesian scenes.

- **Read-only on structure files**: prepare, relax, and analyze structures elsewhere, then bring them into Pretty Lattice for viewing, styling, and rendering.
- The GUI and CLI share the crystal export pipeline. The Python SDK compiles Cartesian scenes for a separate renderer. Browser, graphics backend and fonts can affect output.
- **Zero JS toolchain for end users**: users install one Python package (`pretty-lattice`) and run `prl`. Static frontend assets are bundled into the Python wheel at release time (`scripts/build_release.py`).

## System Boundaries

### Rendering paths

- For **crystal figures** (`kind: "crystal"`), Python reads a structure file and builds a `SceneSpec` with cell, symmetry, periodic images, bonds and coordination polyhedra. The web model resolves a sparse `FigureSpec v1` against that scene. The GUI and `prl render` use the crystallographic camera and `prepareFigureExport()` for PNG, JPEG, PDF and ZIP output, including optional legends and axes.
- For **Cartesian scenes** (`kind: "document"`), the Python SDK compiles `Scene`, `Camera` and `Frame` into a `RenderDocument v1` with optional in-memory font and binary buffer assets. The web renderer in `renderDocument/` validates the document, projects primitives at double precision, renders geometry and labels to PNG or PDF, and returns projection metadata for `RenderResult.project()`. Optional `RenderDocument.legend` composites a discrete legend around the frame while updating `ProjectionMetadata`. Standalone `LegendDocument` jobs (`kind: "legend"`) render transparent legend bars or individual swatch icons via the shared subtle-3D Canvas swatch engine (`legendSwatch.ts`) also used by `prl render --legend` (while the interactive GUI legend mirrors the same restrained radial visual grammar in CSS). This path bypasses the crystal spec resolver.

The crystal pipeline and `Scene.polyhedron` share the outward hull construction
in `structures/polyhedra.py`. The SDK retains polygon loops as well as triangles.
For a fixed topology, optional inline mesh `edgeIndices` preserve the original
boundary even when a face bends. Python and the browser validate these pairs
against the triangle edges. Other meshes retain automatic crease detection.
General meshes can represent open surfaces, so diagnostics warn about unstable
smooth normals without changing the supplied winding.

[Scientific animations](animation.md) reuse the Cartesian path and one local
`Session`. A fixed frame streams directly. With fit sizing, Python unions
projected bounds across the sequence, including indexed mesh vertices and
all four corners of each slice. It stages only the requested documents and
their assets in private temporary storage, once per digest. Replay reuses
shared bytes from the previous frame. Each job still validates its manifest
and hashes. Python reuses mesh geometry checks only for matching digests and
layouts from the last successful validation on that thread. Keep the bounds
and visibility rules in `_animation_frames.py` aligned with
`renderDocument/projection.ts` when adding primitives. The browser renders
stills. `RenderResult.slice_image()` reads the corresponding texture directly
from the document, without a second render. Python pipes the PNGs to a local
FFmpeg process and publishes the MP4 after encoding succeeds.

For disordered sites, `Scene.from_structure(source, bonding=None)` displays one sphere per site using the highest occupancy, breaking ties by element symbol then full species string. The snapshot retains all species and occupancies for selection and repetition. Automatic bonding requires an ordered source.

Custom label fonts are identified by lowercase SHA-256 hashes. JSON contains only the references. To restore a serialized document, call `document.with_font_assets({digest: font_bytes, ...})` with exactly the referenced assets. The browser fetches each asset from the authenticated job's in-memory map. One-shot jobs require the render token, and session jobs also require the session token and an active job.

The Python SDK reads VASP and Gaussian Cube grids into an immutable `Volume`. Row vectors give the Cartesian step for each grid index in Å. Python extracts isosurfaces with Marching Cubes, transforms gradients by the inverse transpose of the voxel matrix and caps only the outer display bounds. The surface and caps share one Float64 origin and quantized positions, with distinct normals at creases. Miller slices use an orthonormal rectangle, square physical pixels and an alpha mask. Grid data stays in Python.

Optional `meshBuffers` and `slices` reference disjoint SHA-256 assets. Restore them with `document.with_buffer_assets({digest: data, ...})`. Mesh buffers contain little-endian Float32 local xyz positions, Float32 xyz normals, then Uint32 triangle triples. Inline and buffered meshes share the 500,000-triangle budget. Slice bytes are straight-alpha sRGB RGBA8, bottom row first. Job-scoped `/buffers/{sha256}` routes use the same tokens and lifetime as fonts.

Both headless job types use the same worker protocol and Chromium runner. [executeRenderJob.ts](../web/src/render/executeRenderJob.ts) selects the rendering path. Both formats limit each canvas dimension to 8192 pixels after supersampling.

### Python (`src/pretty_lattice/`)

Owns structure IO, crystallographic/materials analysis, `SceneSpec` generation, `FigureSpec v1` validation (`figure_spec.py`), local inspection (`inspect_structure.py`), headless browser orchestration (`render_engine.py`), local HTTP serving, and CLI commands (`prl`).

- Core domain modules (`structures/`) stay decoupled from FastAPI/HTTP and expose lazy public entry points via `pretty_lattice.structures`.
- `data/` contains the shared VESTA and Jmol colormaps and element radii.
- Server state (structure parse cache, concurrency limiter, ephemeral `LaunchSession` / `RenderJob`) lives on `app.state` in `server/app.py`.
- CLI (`cli.py` via `PrettyLatticeGroup`):
  - `prl [FILE] [--spec SPEC]` / `prl gui ...`: starts the local GUI (preloading `FILE` + `SPEC` via an ephemeral `/api/launch-session` token without adding UI chrome).
  - `prl inspect FILE [--json]`: fast Python-only structure summary, bond families, polyhedra, and view suggestions.
  - `prl render FILE -o OUT [--spec SPEC]` uses a detached worker by default. The lightweight client reads inputs, sends structure bytes, a basename and validated options over loopback, checks the binary result and atomically replaces each output. Only the client knows the destinations. The CLI option `--standard` clears the inherited camera, including `rollDegrees`. Pass `--roll` in the same call to set a new rotation.
  - `render_runtime.py` isolates workers by protocol, Python environment and sources, built web assets, browser, backend, idle timeout and Linux display environment. A startup lock protects discovery and generation-owned state cleanup. Superseded workers drain independently and expire when idle.
  - `render_worker.py` authenticates CLI and Python SDK requests on a dedicated loopback port. Protocol v6 frames each request with a four-byte big-endian metadata length and JSON metadata. Crystal jobs carry the structure bytes. Document jobs carry `documentSize` bytes of JSON followed by raw font bytes in `fonts` manifest order, then raw buffers in `buffers` manifest order. Legend jobs (`kind: "legend"`) carry `documentSize` bytes of `LegendDocument` JSON followed by raw font bytes in `fonts` manifest order. Each entry gives `sha256` and `size`. The limits are 16 MiB of JSON, 16 fonts totaling up to 32 MiB, and 64 buffers totaling up to 32 MiB. The combined payload is limited to 64 MiB per document and 64 MiB across receiving and queued requests.
  - A bounded FIFO feeds one `RenderSession`. Chromium uses a separate server and `/render#session=<sessionToken>`, with a fresh token for each result. The session replaces failed browsers and reuses a successful SwiftShader fallback for subsequent jobs in that session.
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
- **Rendering and export** use Three.js batched meshes and a pooled offscreen WebGL renderer for crystal figures in `scene/` and `export/`. The Cartesian renderer in `renderDocument/` supports default Geist and custom fonts for PNG and PDF labels. The headless `/render` route runs without the interactive `app/` workspace.
- Stack: Bun, Vite, TypeScript, React, Tailwind CSS, shadcn/ui (`radix-ui`), Three.js + React Three Fiber.
