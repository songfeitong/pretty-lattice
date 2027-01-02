# Scientific animations in Python

Use one input per video frame. Pretty Lattice fits the complete sequence once,
keeps a single browser session open and streams the rendered PNGs to an H.264
encoder. A Python generator can change anything you can draw in a still.

## Render a trajectory

Install a Chromium-based browser and `pip install "pretty-lattice[animation]"`.
The extra includes ASE, Pillow and FFmpeg through `imageio-ffmpeg`. In a source
checkout, [build the web bundle](development.md#headless-rendering) first and
use `uv run --extra animation python`.

```python
from ase.io import iread
import pretty_lattice as pl

movie = pl.animate(iread("md.traj"), "md.mp4", size=(1920, 1080), fps=30)
print(movie.path, movie.frame_count, movie.duration, movie.warnings)
```

Replace `md.traj` with any trajectory ASE can read. To try a small real dataset
from the repository, pass `"examples/animation/data/water.extxyz.gz"`.
Use `iread(path, index="::10")` for every tenth sample. The input can also
be an iterable of pymatgen structures or molecules.

Each structure is drawn with `Scene.from_structure(..., bonding=None)`. This
keeps coordinates as supplied and uses the first structure's view, even for
a changing simulation box. Set `camera=` to choose a view. To add bonds,
draw the cell or style specific atoms, yield scenes instead.

## Draw and preview individual frames

This complete example shows a bond stretching. The selected previews use
the same scale and placement as the movie, including the extrema between
the selected frames.

```python
import numpy as np
import pretty_lattice as pl

def stretch():
    for t in np.linspace(0, 2 * np.pi, 60, endpoint=False):
        d = 1.5 + 0.3 * np.sin(t)
        scene = pl.Scene.from_arrays([[0, 0, 0], [d, 0, 0]], ["Si", "O"], edges=[[0, 1]])
        scene.camera = pl.Camera.cartesian((0, 0, 1), up=(0, 1, 0))
        scene.frame = pl.Frame.fit(960, 540, padding_px=60)
        yield scene

indices = [0, 15, 45]
with pl.Session() as session:
    previews = session.render_frames(stretch(), indices=indices, supersampling=1)
    for i, result in zip(indices, previews, strict=True):
        result.save(f"frame-{i:03}.png")
        print(i, result.project([0, 0, 0]), result.warnings)

movie = pl.animate(stretch(), "stretch.mp4", fps=30)
```

- Each call consumes its input once. Call the generator function again for a
  second pass. You can mutate and yield the same scene between steps.
- `Session.render_frames` yields ordinary PNG `RenderResult` objects in input
  order. Omit `indices` for all frames, or pass increasing zero-based indices.
  It supports transparent backgrounds and needs no encoder.
- With `Frame.fit`, the input is scanned before drawing. The fit covers visible
  geometry including isosurfaces, slice corners, sphere radii and strokes.
  Reserve padding for text. Only selected frame documents and one copy of
  each distinct font, mesh buffer and slice texture need temporary storage.
- For very long runs, set `frame=pl.Frame.fixed(1920, 1080, pixels_per_angstrom=80)`
  and set the camera target explicitly. This streams without caching the
  trajectory. Check the first and last frames for clipping.
- By default all scenes must share a frame specification. Override it with
  `frame=` or `size=(width, height)`. The latter selects fit sizing with
  `padding_px=48` by default. Use `supersampling=1, mesh_quality="low"`
  for quick drafts.

## Animate a coordination polyhedron

For a single frame, `scene.polyhedron(oxygen, opacity=0.25)` builds an outward
convex shell with flat shading. For small motions with fixed connectivity,
compute the topology once to keep the same triangles and edges throughout.
This synthetic example stretches a TiO₆ octahedron along its vertical axis.

```python
import numpy as np
import pretty_lattice as pl

reference = 2 * np.vstack((np.eye(3), -np.eye(3)))
hull = pl.geometry.convex_hull(reference)

def distort():
    for phase in np.linspace(0, 2 * np.pi, 60, endpoint=False):
        oxygen = reference * [1, 1, 1 + 0.1 * np.sin(phase)]
        scene = pl.Scene.from_arrays(np.vstack(([0, 0, 0], oxygen)), ["Ti"] + ["O"] * 6)
        scene.polyhedron(oxygen, topology=hull, color="#598AC0", opacity=0.25,
                         edges={"color": "#31506B", "width_px": 2})
        yield scene

pl.animate(distort(), "octahedron.mp4", size=(960, 540), fps=30,
           camera=pl.Camera.cartesian((1, 1.35, 0.95), up=(0, 0, 1)))
```

Supply Cartesian positions in Å. Keep the same vertex order and choose
[periodic images](../skills/pretty-lattice/references/python-scene.md#coordination-polyhedra)
around the center before building each cage. If neighbors or connectivity
change, omit `topology=` and rebuild from the current neighbors. Check a run
of consecutive frames for sudden changes in lighting or edges.

For two cages with a shared face, the [lithium migration example](../examples/animation/lithium.py)
uses `hull.triangles_for(vertices)` and `hull.edges` to draw only the outer
shells, then adds the common triangle once. Passing raw SciPy
`ConvexHull.simplices` to a smooth lit mesh can make adjacent normals cancel
and cause flicker.

## Move the camera

Keep the target near the center of the object. A positive orbit angle rotates
the view around the specified Cartesian axis by the right-hand rule.
Skip the duplicate 360° frame for a seamless loop.

```python
import pretty_lattice as pl

scene = pl.Scene.from_arrays([[1, 0, 0], [-1, 0, 0]], ["Li", "O"])
start = pl.Camera.cartesian((1, 1, 0.5), target=(0, 0, 0))

def turn():
    for i in range(120):
        scene.camera = pl.Camera.orbit(start, 360 * i / 120, axis=(0, 0, 1))
        yield scene

pl.animate(turn(), "orbit.mp4", fps=30)
```

For a transition between two views, use `pl.Camera.interpolate(start, end, t)`
with a fraction from 0 to 1. It follows the shortest rotation and interpolates
the target linearly. Both helpers use resolved cameras. Supply the cell to
`pl.Camera.crystal(cell, view=...)` before using a crystal view with them.

## Scan a scalar field

This example moves a plane through a static, synthetic field. The two views
use the **same slice**. Extract the surface once, then call `base.copy()` for
each position. Calling `slice()` repeatedly on one scene would accumulate
planes. Fix the color limits so a given color keeps the same meaning.

```python
import numpy as np
from PIL import Image
import pretty_lattice as pl

x, y, z = np.indices((33, 33, 33)) / 8 - 2
field = pl.Volume.from_array(
    np.exp(-((x - 0.3) ** 2 + 2 * y**2 + z**2)),
    spacing=(0.125,) * 3, origin=(-2, -2, -2), pbc=False,
)
base = pl.Scene()
base.camera = pl.Camera.cartesian((0.4, -1, 0.6))
base.isosurface(field, level=0.25, opacity=0.5)

def scan():
    for height in np.linspace(-1.5, 1.5, 61):
        scene = base.copy()
        scene.slice(field, origin=(-2, -2, height), u=(4, 0, 0), v=(0, 4, 0),
                    limits=(0, 1), resolution=400, opacity=0.6)
        yield scene

def panels(i, result):
    canvas = Image.new("RGB", (1080, 480), "white")
    canvas.paste(result.image, (0, 0))
    plane = result.slice_image()
    canvas.paste(plane, (660, 40), mask=plane)
    return canvas

movie = pl.animate(scan(), "scan.mp4", size=(640, 480), fps=24, compose=panels)
print(movie.frame_count, movie.warnings)
```

`result.slice_image(index=0)` returns a Pillow RGBA image at the original
texture resolution, in slice insertion order. The mask and colormap alpha
are preserved before scene opacity, filtering or occlusion. Raw texture
bytes start at the bottom. The Pillow image starts at the top, with **u**
pointing right and **v** up. For a skewed Cartesian patch this is texture
space. Use `field.sample(points)` for numerical values.
Each result retains its slice textures, so consume long sequences as you go.

For a crystallographic scan, use fractional coordinates, for example
`scene.slice(rho, hkl=(1, 1, 0), through=(t, t, 0.5), extent="box", limits=(0, 0.2))`.
With a fixed cell, bounds and Miller indices, parallel planes keep the axes
of the central section. The default `extent="tight"` fits each intersection.
`extent="box"` keeps the projection of the full box at a constant scale and
pixel size. Pixels outside the section are transparent. Apply that mask when
pasting the image, as in `panels` above.

On a non-periodic axis with `N` samples the first and last sample centers
are at fractional coordinates `0` and `(N - 1) / N`. Beyond these, samples
are masked. For a (001) scan use `np.arange(rho.shape[2]) / rho.shape[2]`
to visit each original layer exactly once.

See the [benzene density scan](../examples/animation/README.md#benzene--electron-density)
for a Quantum ESPRESSO grid. Label scans by plane position or isovalue.
For time-dependent fields, load the matching grid and structure at each
step, verify units and alignment, and build that step's surface. A fixed
frame avoids staging a different large mesh for every step.
Check the `triangle_count`, `touched_boundary` and `warnings` returned by
`scene.isosurface()` at extraction time. The movie's `warnings` cover the
subsequent render step.

## Synchronize labels and plots

`compose(i, result)` receives a zero-based frame index and the original PNG
result. Return a Pillow RGB or fully opaque RGBA image. You can add a plot
beside the structure or annotate projected points. Keep the returned size
constant and both dimensions even.

```python
from PIL import ImageDraw, ImageFont

def stamp(i, result):
    image = result.image.convert("RGB")
    font = ImageFont.load_default(size=26)
    ImageDraw.Draw(image).text((24, 20), f"Frame {i}", font=font, fill="#172F40")
    return image

pl.animate(stretch(), "numbered.mp4", compose=stamp)
```

Use `result.project(xyz, convention="canvas")` for Pillow and
`result.project(xyz)` for Matplotlib with `imshow(origin="upper")`.
For publication legends in multi-panel layouts or animations, tag semantic
subsets or primitives with `legend="Name"` and render `scene.legend()` once
outside the frame loop (`legend_img = base.legend().render().image`, or
`legend.render_swatch("Name")` for a single transparent icon) so layout stays
constant across frames. For standalone stills, pass `legend=True` to
`scene.render()`.
See [real data examples](../examples/animation/README.md) for time labels,
dynamic hydrogen bonds and a synchronized energy curve.

## Scientific and export checks

- Playback `fps` sets presentation speed. Use the simulation metadata for
  elapsed time. Label NEB images by path coordinate and normal modes by phase.
- Match atom IDs, unwrap periodic paths and compute any structural descriptors
  before drawing. Pretty Lattice preserves input order and inserts no
  intermediate configurations. Keep quantitative color ranges fixed.
- H.264 MP4 uses even dimensions, an opaque background and 4:2:0 chroma.
  Video is tagged BT.709 with limited range.
  For direct export from a transparent scene set `background="white"` or
  composite onto an opaque canvas. Use PNG frames for exact pixels or alpha.
- The default rate is 24 fps. `movie.duration` is in seconds. Inspect
  `movie.warnings` for distinct render warnings and `movie.webgl_renderer`
  for the actual driver. Browser options match `Session`, with `timeout` per
  render. The destination directory must exist. A successful export replaces
  the requested file.
- Existing installations can also use an FFmpeg executable with `libx264`
  on `PATH` if `imageio-ffmpeg` is absent. Rendering and encoding run locally.
