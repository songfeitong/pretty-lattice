---
name: pretty-lattice
description: Render publication-ready crystal figures, volumetric fields, legends, and scientific animations with Pretty Lattice (`prl` CLI and `pretty_lattice` Python SDK), or open structures and recipes in its local GUI.
---

# Pretty Lattice (`prl` / `pretty_lattice`)

Pretty Lattice has two separate rendering paths; both treat input structure files as read-only and require a local Chromium-based browser for headless rendering (in a source checkout, build the web bundle first: `cd web && bun install && bun run build`).

## Choose the Path

| Task | Path | Schema / Entry | Reference |
|---|---|---|---|
| Standard crystal figure, automatic polyhedra/axes, batch series, or handoff to human GUI tuning | **`prl` CLI** | `FigureSpec v1` (`prl inspect`, `prl render`, `prl schema`) | [references/cli-figurespec.md](references/cli-figurespec.md) |
| Explicit coordination cages, moving polyhedra or shared faces | **Python SDK** | `scene.polyhedron()`, `pl.geometry.convex_hull()` | [references/python-scene.md](references/python-scene.md#coordination-polyhedra) |
| Non-periodic clusters, ASE/NumPy geometry, periodic arrows/lines/polygons/meshes, custom labels/fonts, Matplotlib/Pillow compositing | **Python SDK** | `RenderDocument` (`pl.Scene`, `pl.Session`) | [references/python-scene.md](references/python-scene.md) |
| Discrete legends, semantic subset labels, or transparent micro-3D swatch icons for Matplotlib/Pillow | **Python SDK** (or `prl --legend`) | `scene.legend()`, `pl.Legend`, `render_swatch()` | [references/legend.md](references/legend.md) |
| Charge/spin density, potentials, ELF, difference density, isosurfaces, planar slices | **Python SDK** | `pl.Volume`, `scene.isosurface()`, `scene.slice()` | [references/volumetric.md](references/volumetric.md) |
| MD trajectories, NEB paths, phonon modes, volume slice scans, camera orbits to MP4 | **Python SDK** | `pl.animate()`, `session.render_frames()` | [references/animation.md](references/animation.md) |

Read only the reference file(s) needed for the current task. Do not mix `FigureSpec v1` keys with Python `Scene` arguments.

## High-Value Invariants

- **Convex cages** — Pass Cartesian neighbor positions in the correct periodic images to `scene.polyhedron()`. Reuse `topology=pl.geometry.convex_hull(reference)` for small motions with fixed connectivity and vertex order. Raw SciPy `ConvexHull.simplices` can produce inconsistent normals and flicker in `scene.mesh()`.
- **Use native micro-3D legends and swatches**: In Python figures and Matplotlib/Pillow composites, use `scene.render(..., legend=...)`, `scene.legend()`, or `render_swatch()` instead of hand-drawn flat circles — swatches inherit scene material, color, opacity, and shading, and PDF legends emit native vector text.
- **Crystal viewing direction**: `--plane h,k,l` looks normal to `(h k l)` via the reciprocal lattice (essential for monoclinic/triclinic cells); `--view u,v,w` looks along direct lattice vector `[u v w]`.
- **Quantitative colors**: Set `shading="unlit"` on data-colored primitives so 3D lighting does not distort colormap values.
- **Hard rendering limits**:
  - `width × supersampling <= 8192` and `height × supersampling <= 8192` (max 2048 px per side at 4×).
  - Depth peeling resolves up to **8 overlapping transparent surfaces per pixel** (`transparent-depth-peeling-overflow`).
- **Validation & warnings**: Use `scene.compile()` (Python) or `prl inspect` (CLI) to validate without launching a browser. Check `result.warnings` (`missing-glyph`, `transparent-depth-peeling-overflow`, `webgl2-gpu-fallback-to-software`) and inspect rendered PNGs or animation keyframes visually before finalizing.
