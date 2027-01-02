# Scientific Animations (`pl.animate` & `session.render_frames`)

Requires `pip install "pretty-lattice[animation]"` (ASE, Pillow, FFmpeg) and a local Chromium-based browser. In a source checkout, run with `uv run --extra animation python`.

## Trajectory / Scene Generator to MP4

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

# Preview key frames first (no video encoder needed)
with pl.Session() as session:
    for idx, res in zip([0, 50, 99], session.render_frames(frames(), indices=[0, 50, 99], supersampling=1, **options), strict=True):
        res.save(f"preview-{idx}.png")
        print(idx, res.warnings)

movie = pl.animate(frames(), "md.mp4", fps=30, **options)
print(movie.path, movie.frame_count, movie.duration, movie.warnings)
```

## Volume Slice Scan (Extract Isosurface Once)

For a static field, extract the isosurface **once** on a base scene and add each slice to `base.copy()` so slices do not accumulate:

```python
import numpy as np
import pretty_lattice as pl

rho = pl.Volume.from_file("CHGCAR")
base = pl.Scene.from_structure(rho.structure, bonding=None)
surface = base.isosurface(rho, level=0.05)

def scan():
    for t in np.linspace(0.1, 0.9, 61):
        frame = base.copy()
        frame.slice(
            rho, hkl=(1, 1, 0), through=(t, t, 0.5),
            extent="box", limits=(0, 0.2), opacity=0.65,
        )
        yield frame

with pl.Session() as session:
    indices = [0, 30, 60]
    for i, r in zip(indices, session.render_frames(scan(), indices=indices), strict=True):
        r.save(f"scan-{i}.png")
        r.slice_image().save(f"plane-{i}.png")  # pre-opacity face-on RGBA texture

pl.animate(scan(), "scan.mp4", fps=24)
```

## Key Operational Invariants

- **Moving coordination cages** — Compute `hull = pl.geometry.convex_hull(oxygen_0)` once for a small distortion, then call `scene.polyhedron(oxygen_i, topology=hull, opacity=0.25)` in each fresh scene. Keep atom IDs, vertex order and periodic images consistent. If neighbors or connectivity change, recompute the cage from current coordinates without `topology=`. Preview consecutive frames to catch flicker. See [coordination polyhedra](python-scene.md#coordination-polyhedra) for shared faces and mesh warnings.
- **Input iterables**: Passing `iread("md.traj")` directly keeps raw coordinates and the first view with no inferred bonds; yield `Scene` instances whenever geometry, styling, or labels change. Generators are consumed once per call.
- **Shared fit vs streaming**: Using `size=` scans the entire sequence to compute a shared orthographic fit and stages selected documents temporarily. For long streams or large changing meshes, pass `frame=pl.Frame.fixed(w, h, pixels_per_angstrom=...)` with an explicit `camera.target` to stream without staging.
- **Orbiting a static scene**: Yield copies with `scene.camera = pl.Camera.orbit(start, 360 * i / n)` for `i in range(n)`, with `start.target` centered on the structure.
- **Compositing panels & legends (`compose`)**: `compose(i, result)` must return an **opaque** Pillow `Image` with constant **even** `(width, height)` for H.264 MP4. Keep PNG frames if alpha is needed. To include a stable legend or swatch icons without frame-to-frame layout jitter, render `Legend` / `render_swatch()` once before encoding and paste inside `compose`.
- **Face-on slices**: `result.slice_image(index=0)` returns the source RGBA texture in insertion order (`u` right, `v` up) **before** plane opacity. Use `extent="box"` on Miller cuts to keep texture size and physical scale constant across a scan, and composite with its alpha channel. On an open axis, the last of `N` samples lies at fractional `(N-1)/N`; raw RGBA bytes start at the bottom while Pillow images start at the top.
- **Scientific fidelity**: Verify atom IDs and periodic wrapping before tracking specific atoms; show real simulation time, NEB reaction coordinate, or phonon phase, and clearly mark any interpolated geometry.
