---
name: pretty-lattice
description: Inspect crystal structures and render publication-ready crystal figures (PNG, JPG, PDF, ZIP) headlessly with Pretty Lattice (`prl`), or launch the interactive GUI preloaded with a structure and FigureSpec recipe. Use the Python engine for molecular clusters, periodic graph edges, data-driven styling, Matplotlib projections, isosurfaces and scientific animations (MD trajectories, NEB paths, volume scans and camera orbits to MP4).
---

# Pretty Lattice (`prl`) — Agent Crystal Figure Workflow

The GUI and headless CLI share the crystal export pipeline and treat structure files as read-only. The Python SDK compiles Cartesian scenes into `RenderDocument` for a separate rendering path.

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
   Opens the structure and saved recipe in the local browser GUI.

## Key CLI Reference

- **Camera orientation**:
  - Viewing direction (mutually exclusive):
    - `--standard` selects the Naumann/VESTA-style standard view and clears inherited `view`, `plane`, `up` and `rollDegrees`. Use `--standard --roll DEG` to set a rotation in the same call.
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
  - Both `widthPx × supersampling` and `heightPx × supersampling` must be `<= 8192` pixels. At 4× sampling the maximum output side is 2048 px.
  - `--write-spec PATH` saves a canonical `FigureSpec v1` snapshot with `source.sha256` and realized `sizing: "fixed"` dimensions for re-rendering and GUI handoff. Browser, graphics backend and fonts can affect the result.
  - `--strict`: fail instead of warning if a spec references missing elements/sites/bonds or a different `source.sha256`.
  - `--backend auto|gpu|software`: defaults to `auto` (GPU with automatic SwiftShader fallback).
  - `prl render` reuses a local worker to avoid repeated browser startup. By default it exits after five idle minutes. Use `--no-daemon` for isolated one-shot CI runs, `prl worker status|stop` to inspect or stop the worker, or `prl render --batch manifest.json --json` to render a multi-figure manifest in one browser session.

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

## Python Engine Quickstart

Use Python 3.12+ with `pretty-lattice` installed and a local Chromium-based browser.
The cluster and edge examples need no input files. In a source checkout, build
the matching web bundle first with `(cd web && bun install && bun run build)`.
Use `scene.compile()` to validate the scene without a browser.

### Non-periodic cluster and centered labels

```python
import numpy as np
from scipy.spatial.transform import Rotation
import pretty_lattice as pl

xyz = np.array([[0, 0, 0], [0.76, 0.59, 0], [-0.76, 0.59, 0]])
symbols = ["O", "H", "H"]
scene = pl.Scene.from_arrays(xyz, symbols, edges=[[0, 1], [0, 2]])
scene.atoms.set(radius=[0.32, 0.22, 0.22], color=["#ec856d", "#b2dcef", "#b2dcef"])
scene.bonds.set(radius=0.06)
scene.labels(xyz, symbols, align="center", valign="middle", font_size_px=28)
R = Rotation.from_euler("xy", [20, -15], degrees=True).as_matrix()
scene.camera = pl.Camera.from_matrix(R)
scene.frame = pl.Frame.fit(900, 600, padding_px=60)
with pl.Session() as session:
    result = session.render(scene, "cluster.png", background="white")
    pdf = session.render(scene, "cluster.pdf", background="transparent")
xy = result.project(xyz)
print(xy, result.backend, result.webgl_renderer, result.warnings, pdf.warnings)
```

With optional ASE installed, a non-periodic `Atoms` object can be passed directly.
This example draws its bonds explicitly.

```python
from ase.build import molecule
import pretty_lattice as pl

atoms = molecule("H2O")
scene = pl.Scene.from_structure(atoms, bonding=None)
scene.atoms.set(radius=0.23)
scene.cylinders.between(scene.edges([0, 0], [1, 2]), radius=0.05)
scene.camera = pl.Camera.cartesian(outward=(1, 0, 0), up=(0, 0, 1))
scene.render("ase-water.png")
```

### Fonts and disordered sites

Built-in fonts cover common chemical labels such as `Li⁺ O²⁻ Fe³⁺ V₀ ΔE σ μ Å ° → ↔ ⇌`.
For other glyphs, pass a standalone TTF or OTF path to each label batch.
The SDK snapshots the bytes when you call `scene.labels`. Identical files share
one asset. Use up to 16 distinct fonts totaling 32 MiB per scene. Export a single
face from a TTC or OTC collection before loading it.

```python
import pretty_lattice as pl

cif = "mixed-sites.cif"
scene = pl.Scene.from_structure(cif, bonding=None)
atoms = scene.atoms
print(atoms.species, atoms.occupancies, atoms.compositions)
partial = atoms.where(mask=atoms.occupancies < 1)
if len(partial):
    scene.labels(partial.positions, partial.species, font="MyFont.ttf")
scene.render("mixed-sites.pdf")
```

Use `bonding=None` for disordered CIFs, pymatgen structures or molecules, and
ASE atoms. Each site uses the most abundant species, with ties resolved by
element symbol then species string. `atoms.species` preserves oxidation states,
`atoms.occupancies` gives the total per site, and `atoms.compositions` retains
each species' fraction. These read-only values follow `where()` and `repeat`.
Inspect compositions to find mixed sites even when the total is 1.

### Directed periodic edges with quantitative colors

```python
import numpy as np
import pretty_lattice as pl

cell = np.diag([4.0, 4.0, 6.0])
xyz = np.array([[0, 0, 0], [2, 1, 0]])
scene = pl.Scene.from_arrays(xyz, ["Si", "O"], cell=cell, pbc=(True, True, False))
edges = scene.edges(src=[0, 1], dst=[1, 0], image=[[0, 0, 0], [1, 0, 0]], directed=True)
scene.spheres(edges.ends[1], radius=0.4, color=scene.atoms.colors[0])
weights = np.array([0.2, 0.9])
rgba = np.column_stack([weights, np.full(2, 0.25), 1 - weights, np.ones(2)])
scene.arrows.between(edges, radius=0.07, head_radius=0.16, head_length=0.32,
                     clearance="atoms", color=rgba, shading="unlit")
scene.lines([0, -0.6, 0], [4, -0.6, 0], width_px=2, dash=(0.2, 0.1))
scene.camera = pl.Camera.cartesian(outward=(0, 0, 1), up=(0, 1, 0))
result = scene.render("edges.pdf", size=(1000, 500))
for warning in result.warnings:
    print(warning.code, warning.path, warning.message)
```

Each edge ends at `xyz[dst] + image @ cell`. Rows retain their input order.
The second edge reaches an image outside the displayed atoms, so the example
adds that sphere explicitly. Arrows default to visible atom surface clearance.
Use `clearance=0` for full segments. Cylinders default to zero clearance.

### Volumes, isosurfaces and slices

```python
import pretty_lattice as pl

rho = pl.Volume.from_file("CHGCAR")
scene = pl.Scene.from_structure(rho.structure, bonding=None)
surface = scene.isosurface(rho, level=0.05, opacity=0.62)
print(rho.unit, rho.integral(), surface.warnings)
scene.slice(rho, hkl=(1, 1, 0), through=(0.5, 0.5, 0.5), cmap="viridis")
scene.render("density.png")
```

- CHGCAR/CHG and PARCHG values are divided once by cell volume to give e/Å³. LOCPOT uses eV and ELFCAR is dimensionless. For collinear spin density use `channel="diff"`. For non-collinear CHGCAR choose `mx`, `my`, `mz` or `m_norm`.
- Check the units displayed in VESTA before copying thresholds. For a value in e/bohr³ use `rho.to_unit("e/bohr^3")` with the same level, or multiply the level by about 6.74833 for e/Å³. Geometry stays in Å. The integral uses the field's current units times Å³.
- Cube coordinates use Bohr for positive grid counts and Å for negative counts. Override with `length_unit` if needed. The field defaults to raw values. For known density data use `pl.Volume.from_cube("density.cube", unit="e/bohr^3").to_unit("e/A^3")`.
- For aligned grids with identical units, `delta = ab - a - b` retains the structure of `ab`. Use `scene.isosurface(delta, level=0.002, bipolar=True)` and a diverging slice palette such as `"RdBu_r"`. For a low-energy region use `inside="below"`.
- Bounds and Miller-plane `through` are fractional. Periodic grids default to the matching scene repeats and cap only the outer box. To center a corner atom use `bounds=((-0.5, 0.5),) * 3`. For a Cartesian slice pass `origin`, `u` and `v` in Å instead of Miller indices. Resolution pairs are (width, height) and the first row lies along the bottom edge.
- Per-object `material` overrides (`"modern-matte"`, `"classic-matte"`, `"glossy"`, `"metallic"`, `"2-5d"`, `"2d"`) work on `atoms.set()`, `bonds.set()`, `spheres()`, `cylinders()`, `arrows()`, `mesh()`, `polygon()`, and `isosurface()`. Use `material=None` for automatic styling. The default follows the scene except that isosurfaces in a `"modern-matte"` scene default to `"glossy"`. Pass `material="modern-matte"` explicitly for a matte surface. `shading="unlit"` takes precedence.

### Scientific animation

Install `pip install "pretty-lattice[animation]"` for ASE, Pillow and FFmpeg.
Use a Chromium-based browser. In a checkout, build the web bundle as above
and run Python with `uv run --extra animation python`.

```python
from ase.io import iread
import pretty_lattice as pl

def frames():
    for atoms in iread("md.traj"):
        scene = pl.Scene.from_structure(atoms, bonding=None)
        scene.atoms.where(element="Li").set(radius=0.55, color="#00AC83")
        yield scene

view = pl.Camera.cartesian((1, 1, 0.4))
options = dict(size=(1280, 720), camera=view)
with pl.Session() as session:
    previews = session.render_frames(frames(), indices=[0], supersampling=1, **options)
    for result in previews:
        result.save("preview.png")
        print(result.warnings)

movie = pl.animate(frames(), "md.mp4", fps=30, **options)
print(movie.path, movie.frame_count, movie.duration, movie.warnings)
```

- For plain playback pass `iread("md.traj")` directly. Structures keep their
  coordinates and the first view, with no bonds inferred. Yield scenes to
  change geometry, labels and styling. Each call consumes the iterable once.
- Preview the first, key event and last frames using increasing zero-based
  `indices`. Check for clipped labels and occlusion. Shared fit scans the full
  sequence, with temporary storage for selected documents. For a long stream
  pass `frame=pl.Frame.fixed(...)` instead of `size=` and set a camera target.
- One sample becomes one video frame. Check IDs, periodic images and sampling
  before tracking atoms. Read time from the simulation. Use path coordinate
  for NEB and phase for modes. Mark any interpolated geometry.
- To orbit a static scene, yield it with `scene.camera = pl.Camera.orbit(start,
  360 * i / n)` for `i in range(n)`. Center `start.target` on the object.
- Use `compose(i, result)` to return an opaque Pillow image with synchronized
  plots. MP4 needs constant even dimensions. Keep PNGs for alpha and inspect
  the encoded file and warnings before handoff.

### Animate a volume

For a static charge density, extract the surface **once**. Add each plane
to a fresh copy so planes do not accumulate. Choose levels and fixed color
limits from the input data and units. For example, with a VASP CHGCAR in e/Å³

```python
import numpy as np
import pretty_lattice as pl

rho = pl.Volume.from_file("CHGCAR")
base = pl.Scene.from_structure(rho.structure, bonding=None)
surface = base.isosurface(rho, level=0.05)
print(rho.unit, surface.triangle_count, surface.warnings)

def scan():
    for t in np.linspace(0.1, 0.9, 61):
        frame = base.copy()
        frame.slice(rho, hkl=(1, 1, 0), through=(t, t, 0.5), extent="box",
                    limits=(0, 0.2), opacity=0.65)
        yield frame

with pl.Session() as session:
    indices = [0, 30, 60]
    for i, r in zip(indices, session.render_frames(scan(), indices=indices), strict=True):
        r.save(f"scan-{i}.png")
        r.slice_image().save(f"plane-{i}.png")
        print(r.warnings)
print(pl.animate(scan(), "scan.mp4", fps=24).warnings)
```

- `result.slice_image(index=0)` gives the source RGBA texture in insertion
  order, with u right and v up, before plane opacity. Use it in `compose`
  to show the same cut face-on. For Miller cuts, `extent="box"` keeps the
  texture size and scale fixed across a scan of the same volume and bounds.
  Composite using its alpha mask. Use `rho.sample(points)` for numerical values.
- On an open axis the last of N samples lies at fractional `(N-1)/N`.
  Raw RGBA bytes start at the bottom, while Pillow images start at the top.
- Label the scan by position. For actual time evolution, read the matching
  grid and structure each step and verify units, origin and alignment.
  Use `Frame.fixed` to stream large changing meshes without staging them.

### Units and export checks

- Each frame dimension multiplied by the supersampling factor must be `<= 8192` pixels.
- Positions, radii, arrow heads, numerical clearance and both values in
  `dash=(length, gap)` use Å. Line widths, label sizes and `offset_px=(right, down)`
  use final image pixels. For equal scale across panels use
  `pl.Frame.fixed(1200, 900, pixels_per_angstrom=80)` and check for clipping.
- `Camera.from_matrix(R)` takes a world-to-camera rotation with rows
  `[right, up, outward]`. Outward points toward the viewer. For axes in columns
  pass `convention="camera_to_world"`.
- `result.project(xyz)` returns Matplotlib pixel centers for
  `imshow(..., origin="upper")`, with (0, 0) at the first pixel center.
  For canvas coordinates use `convention="canvas"`, which adds 0.5 on both axes.
- Use `#RRGGBB` or RGB(A) arrays in 0..1. Alpha multiplies opacity.
  Set `shading="unlit"` to keep lighting from changing quantitative colormaps.
  Compositing still changes translucent pixels. Background accepts `"white"`,
  `"black"`, `"transparent"` or `#RRGGBB`.
- PDF labels are native vector text over raster geometry. PNG and PDF use
  Geist Regular by default. Check for `missing-glyph` warnings and choose a
  custom font that covers your text.
- Depth peeling handles eight transparent layers **per pixel**. If you see
  `transparent-depth-peeling-overflow`, reduce overlapping translucent surfaces
  or change the view. Count surface intersections, not just objects.
- On headless Linux the GPU launch requests ANGLE EGL. If WebGL2 initialization
  fails, `backend="auto"` reuses SwiftShader for the session and reports
  `webgl2-gpu-fallback-to-software`. Inspect `result.webgl_renderer` for the
  actual renderer. Use `backend="gpu"` to disable the retry.

## Tips for Publication Figures

- **Batch consistency across doped/relaxed variants**: design one portable recipe (omitting `source.sha256`, `atoms.sites`, and `bonds.relations`), then apply `--spec style.json` to every structure in the series. Unordered bond-family keys (`Ti|O` == `O|Ti`) match automatically, and explicit `atoms.elements.*.color` overrides layer cleanly on top of `autoDistinguishColors`.
- **Avoid overwriting inputs**: `-o` and `--write-spec` refuse to overwrite the input structure or `--spec` file.
- For a multi-panel series, use `prl render --batch manifest.json` (with `{ "version": 1, "defaults": { "spec": "...", "overrides": {...} }, "jobs": [{ "file": "...", "output": "...", "overrides": {...} }] }`).
