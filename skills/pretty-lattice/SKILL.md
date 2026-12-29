---
name: pretty-lattice
description: Inspect crystal structures and render publication-ready crystal figures (PNG, JPG, PDF, ZIP) headlessly with Pretty Lattice (`prl`), or launch the interactive GUI preloaded with a structure and FigureSpec recipe. Use whenever asked to visualize CIF/POSCAR/crystal structures, generate multi-angle paper figures, or iterate on crystal figure styling.
---

# Pretty Lattice (`prl`) — Agent Crystal Figure Workflow

Pretty Lattice renders crystal structures using a single Three.js WebGL pipeline shared identically between the interactive GUI and headless CLI. Input structure files are treated as read-only.

## Recommended Multimodal Loop

1. **Inspect the crystal first** (fast, Python-only, no browser):
   ```bash
   prl inspect structure.cif --json
   ```
   Read `structure` (formula, elementCounts, sizeTier), `lattice`, `symmetry`, `connectivity.bondFamilies`, `polyhedra`, `views.suggestions`, `source.sha256`, and `capabilities` (available presets & color schemes).
   - For large structures (`>= 1024` atoms, `connectivity.status == "deferred"`), pass `--connectivity` if you need bond families or polyhedra.
   - To target specific atoms or bonds, pass `--sites` and/or `--bonds`.

2. **Check the schema if authoring a detailed `FigureSpec` JSON**:
   ```bash
   prl schema
   ```

3. **Render a figure headlessly**:
   - Quick flags (great for a first draft):
     ```bash
     prl render structure.cif \
       --view 1,1,0 --roll 0 \
       --material modern-matte --color-scheme vesta-soft \
       --polyhedra --legend --axes --combined \
       --bg white --width 2400 --fit \
       --write-spec fig1.json --json \
       -o fig1.png
     ```
   - Or drive from a `FigureSpec v1` JSON file (partial specs merge cleanly onto defaults):
     ```bash
     prl render structure.cif --spec fig1.json --json -o fig1.png
     ```

4. **Visually inspect the rendered PNG** with your image-reading tool:
   - Check orientation clarity (are layers/channels/octahedra clearly visible or occluded?).
   - Check contrast, background (`white` vs `transparent` vs `black`), polyhedra opacity, legend readability, and cropping.
   - Refine `fig1.json` (or CLI flags) and re-render until publication-ready.

5. **Hand off to the human for interactive fine-tuning (when helpful)**:
   ```bash
   prl structure.cif --spec fig1.json
   ```
   Opens the exact resolved figure in the local browser GUI with full interactive controls.

## Key CLI Reference

- **Camera orientation**:
  - Viewing direction (mutually exclusive):
    - `--standard` (default): Naumann/VESTA-style standard crystallographic view (clears any inherited `view`/`plane`/`up`).
    - `--view u,v,w`: look along direct lattice vector `[u v w]` (outward toward viewer).
    - `--plane h,k,l`: look normal to crystallographic plane `(h k l)` (uses reciprocal lattice — critical for monoclinic/triclinic cells).
  - In-plane rotation (combinable with any direction above):
    - `--roll DEG`: right-handed rotation in degrees (`camera.rollDegrees`).
- **Materials, schemes & bonding**:
  - `--material`: `modern-matte` (default), `classic-matte`, `glossy`, `metallic`, `2-5d`, `2d`.
  - `--color-scheme`: `vesta-soft` (default), `vesta`, `jmol-soft`, `jmol`.
  - `--algorithm`: `crystal-nn`, `minimum-distance`, `cut-off-dict`.
- **Output formats & rules**:
  - `-o fig.png` / `fig.jpg` / `fig.pdf` infers format from extension.
  - Multi-component outputs (`--legend`, `--axes`) default to `--combined` (`export.composition: "combined"`). For separate files, pass `--no-combined -o panels.zip` (optional `--format pdf|png|jpg`).
  - JPG defaults to `white` background; `--bg transparent` with JPG is rejected.
  - `--width` / `--height`: `64..6000` px (`export.widthPx` / `export.heightPx`); `--supersampling`: `1 | 2 | 4`; `--mesh-quality`: `low | medium | high | xhigh`; `--fit / --no-fit`: `export.sizing` (`"fit"` vs `"fixed"`).
  - `--write-spec PATH`: saves a reproducible canonical `FigureSpec v1` snapshot (including `source.sha256` and realized `sizing: "fixed"` dimensions) for pixel-identical raster re-renders in the same rendering environment and GUI handoff.
  - `--strict`: fail instead of warning if a spec references missing elements/sites/bonds or a different `source.sha256`.
  - `--backend auto|gpu|software`: defaults to `auto` (GPU with automatic SwiftShader fallback).
  - **Warm worker & batch mode**: `prl render` automatically starts and reuses an idle-timeout local render worker (exits after 5 minutes idle), dropping repeat/iterated renders from ~2.3s to **~0.25–0.4s** with byte-identical output. Use `--no-daemon` for isolated one-shot CI runs, `prl worker status|stop` to inspect or stop the worker, or `prl render --batch manifest.json --json` to render a multi-figure manifest in one browser session.

## Minimal `FigureSpec v1` Example

```json
{
  "version": 1,
  "camera": { "view": [1, 1, 0], "rollDegrees": 15 },
  "bonding": {
    "algorithm": "crystal-nn",
    "cutoffs": { "Ti|O": { "minAngstrom": 1.5, "maxAngstrom": 2.3 } }
  },
  "atoms": {
    "colorScheme": "vesta-soft",
    "elements": {
      "Ti": { "color": "#4F8CC9" },
      "Sr": { "opacity": 0.7 }
    }
  },
  "bonds": {
    "visible": true,
    "families": { "Ti|O": { "radiusAngstrom": 0.08 } }
  },
  "polyhedra": { "visible": true, "opacity": 0.45 },
  "unitCell": { "visible": true },
  "scene": {
    "material": "modern-matte",
    "lighting": { "intensityScale": 1.05 }
  },
  "legend": { "visible": true },
  "axes": { "visible": true },
  "export": {
    "widthPx": 2400,
    "heightPx": 2000,
    "sizing": "fit",
    "background": "white",
    "supersampling": 2,
    "meshQuality": "high",
    "composition": "combined"
  }
}
```

## Programmable Python Engine (`import pretty_lattice as pl`)

For data-driven figures, custom 3D overlays (arrows, polygons, dashed lines, 3D-anchored labels), non-periodic clusters/molecules, arbitrary SciPy camera matrices, equal physical scale (`pixels_per_angstrom`), or Matplotlib/SVG compositing via exact 3D→2D pixel projection, use the Python API directly instead of stretching CLI flags:

```python
import pretty_lattice as pl

scene = pl.Scene.from_structure("SrTiO3.cif", repeat=(2, 2, 1), bonding="crystal-nn")
scene.atoms.where(element="Ti").set(radius=0.55)
scene.camera = pl.Camera.cartesian(outward=(1, 1, 1), up=(0, 0, 1))  # or Camera.crystal / Camera.from_matrix(R)
scene.frame = pl.Frame.fixed(width_px=1600, height_px=1200, pixels_per_angstrom=80)
result = scene.render("SrTiO3.png", supersampling=2, background="transparent")
xy = result.project(scene.atoms.positions)  # pixel-center coords matching plt.imshow(..., origin="upper")
```

For ML/MoE directed periodic edges or non-periodic clusters (`ase.Atoms`, `pymatgen`, or raw NumPy arrays):

```python
scene = pl.Scene.from_structure(atoms, bonding=None)  # or pl.Scene.from_arrays(positions=xyz, elements=els)
edges = scene.edges(src=edge_index[0], dst=edge_index[1], image=edge_shift, directed=True)
scene.arrows.between(edges, color=edge_colors, radius=edge_radii, clearance="atoms")
scene.mesh(vertices=plane_xyz, triangles=tris, color="#74c2f5", opacity=0.35)
scene.labels(positions=xyz, texts=names, offset_px=(12, -12))
result = scene.render("attention.pdf")  # vector Geist text in PDF; use `with pl.Session() as s:` for loops
```

## Tips for Publication Figures

- **Batch consistency across doped/relaxed variants**: design one portable recipe (omitting `source.sha256`, `atoms.sites`, and `bonds.relations`), then apply `--spec style.json` to every structure in the series. Unordered bond-family keys (`Ti|O` == `O|Ti`) match automatically, and explicit `atoms.elements.*.color` overrides layer cleanly on top of `autoDistinguishColors`.
- **Avoid overwriting inputs**: `-o` and `--write-spec` refuse to overwrite the input structure or `--spec` file.
- **Fast iteration**: thanks to the auto-warm render worker, tweaking views/colors/opacity on the same crystal takes only ~0.25–0.4s after the first call. For multi-panel paper series, use `prl render --batch manifest.json` (with `{ "version": 1, "defaults": { "spec": "...", "overrides": {...} }, "jobs": [{ "file": "...", "output": "...", "overrides": {...} }] }`).
