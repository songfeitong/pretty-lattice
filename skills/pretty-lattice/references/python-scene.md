# Python Engine (`pretty_lattice.Scene`)

Compiles Cartesian scenes into `RenderDocument` for headless PNG/PDF rendering. Use `scene.compile()` to validate without launching a browser, and `pl.Session()` to reuse one warm browser across multiple renders.

## Clusters, ASE Objects & Labels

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
    png = session.render(scene, "cluster.png", background="white")
    pdf = session.render(scene, "cluster.pdf", background="transparent")
xy = png.project(xyz)
print(xy, png.backend, png.webgl_renderer, png.warnings, pdf.warnings)
```

With ASE or crystal files, `Scene.from_structure` supports `repeat`, `bonding`, `palette`, `radius_model` (`"uniform"` default; pass `"atomic"`, `"ionic"`, or `"vdw"` for physical radii), and `radius_scale`:

```python
from ase.build import molecule
import pretty_lattice as pl

scene = pl.Scene.from_structure(molecule("H2O"), bonding=None)
scene.atoms.set(radius=0.23)
scene.cylinders.between(scene.edges([0, 0], [1, 2]), radius=0.05)
scene.camera = pl.Camera.cartesian(outward=(1, 0, 0), up=(0, 0, 1))
scene.render("ase-water.png")
```

- `atoms.where(element=..., mask=...)` and `bonds.where(...)` support `.set(...)`, `.hide()`, and `.show()`. Under `repeat`, `atoms.source_indices` matches all periodic copies of a site; combine with `atoms.images` to target a single periodic copy.
- `scene.add_unit_cell(cell=...)` draws a wireframe box; `scene.cell` remains the unrepeated cell, so pass `cell=np.diag(repeat) @ scene.cell` for a supercell outline.

## Periodic Directed Edges, Arrows & Dashed Lines

```python
import numpy as np
import pretty_lattice as pl

cell = np.diag([4.0, 4.0, 6.0])
xyz = np.array([[0, 0, 0], [2, 1, 0]])
scene = pl.Scene.from_arrays(xyz, ["Si", "O"], cell=cell, pbc=(True, True, False))
edges = scene.edges(src=[0, 1], dst=[1, 0], image=[[0, 0, 0], [1, 0, 0]], directed=True)

# Edges end at xyz[dst] + image @ cell; add out-of-cell image spheres explicitly when needed.
scene.spheres(edges.ends[1], radius=0.4, color=scene.atoms.colors[0])
weights = np.array([0.2, 0.9])
rgba = np.column_stack([weights, np.full(2, 0.25), 1 - weights, np.ones(2)])
scene.arrows.between(
    edges, radius=0.07, head_radius=0.16, head_length=0.32,
    clearance="atoms", color=rgba, shading="unlit",
)
scene.lines([0, -0.6, 0], [4, -0.6, 0], width_px=2, dash=(0.2, 0.1))
scene.camera = pl.Camera.cartesian(outward=(0, 0, 1), up=(0, 1, 0))
result = scene.render("edges.pdf", size=(1000, 500))
```

- `arrows.between` defaults to `clearance="atoms"` (trims to visible atom surfaces; pass `clearance=0` for full segments); `scene.arrows(starts, ends, ...)` draws standalone Cartesian arrows. `cylinders.between` defaults to `clearance=0`.
- `pl.geometry` provides periodic image, path, and local-frame helpers; `pl.palettes` exposes color schemes.

## Coordination Polyhedra

If `pl.Scene.polyhedron` is missing (e.g. PyPI 0.3.0), use a current source
checkout with its matching web bundle. Pass at least four distinct,
noncoplanar Cartesian positions (Å) to `scene.polyhedron()`.
Select the neighbors and their periodic images first. For example, three oxygen
sites and their translated copies surround a Ti at the origin in this ideal cell.

```python
import numpy as np
import pretty_lattice as pl

oxygen = pl.geometry.image_positions(
    positions=2 * np.eye(3), cell=4 * np.eye(3),
    indices=[0, 1, 2, 0, 1, 2],
    images=[[0, 0, 0]] * 3 + [[-1, 0, 0], [0, -1, 0], [0, 0, -1]],
)
scene = pl.Scene.from_arrays(np.vstack(([0, 0, 0], oxygen)), ["Ti"] + ["O"] * 6)
scene.polyhedron(oxygen, color="#598AC0", opacity=0.25,
                 edges={"color": "#31506B", "width_px": 2}, legend="TiO₆")
scene.camera = pl.Camera.cartesian((1, 1.35, 0.95))
scene.render("octahedron.png")
```

- The convex shell has outward triangles and flat shading by default. Omit `edges` for a surface alone. Use `scene.polygon()` for a single planar convex face in boundary order.
- For [small distortions](animation.md#key-operational-invariants), compute `hull = pl.geometry.convex_hull(oxygen)` once. Pass `topology=hull` to keep the same triangles and edge pairs as positions change. Preserve vertex identity and order. Rebuild when coordination changes.
- For custom geometry, `hull.triangles`, polygon loops in `hull.faces` and boundary pairs in `hull.edges` index the original vertex order. `hull.triangles_for(vertices)` checks a new configuration before reusing the indices. To highlight a shared face, remove its triangles and perimeter edges from **both** cages, draw each remaining shell with `scene.mesh(vertices, triangles, flat_shading=True, edges=style, edge_indices=pairs)`, then draw the face and its outline once with `scene.polygon()`.
- For a smooth lit `scene.mesh()` with automatic normals, inconsistent triangle winding can cancel vertex normals and cause flicker. Watch for a Python `UserWarning` when adding the mesh. The SDK preserves your triangles. Orient adjacent triangles so they traverse each shared edge in opposite directions. Avoid passing SciPy `ConvexHull.simplices` directly.

## Disordered Sites & Custom Fonts

```python
import pretty_lattice as pl

scene = pl.Scene.from_structure("mixed-sites.cif", bonding=None)
atoms = scene.atoms
partial = atoms.where(mask=atoms.occupancies < 1)
if len(partial):
    scene.labels(partial.positions, partial.species, font="MyFont.ttf")
scene.render("mixed-sites.pdf")
```

- Use `bonding=None` for disordered structures (CIF, pymatgen, ASE). Each site displays its most abundant species (ties broken by element symbol, then species string). Read-only `atoms.species`, `atoms.occupancies`, and `atoms.compositions` propagate through `where()` and `repeat`. Check `compositions` for mixed sites summing to 1.
- Built-in fonts cover common chemical notation (`Li⁺ O²⁻ Fe³⁺ V₀ ΔE σ μ Å ° → ↔ ⇌`). For other glyphs, pass a standalone `.ttf`/`.otf` path (extract single faces from `.ttc`/`.otc` first). Bytes are snapshotted at `scene.labels()` and deduplicated by digest; budget is **16 distinct fonts / 32 MiB** per scene (shared with legend fonts).

## Geometry, Color & Export Conventions

- **Units**: Positions, radii, arrow dimensions, numeric `clearance`, and `dash=(length, gap)` are in **Å**. `width_px`, `font_size_px`, and `offset_px=(right, down)` are in **final image pixels**.
- **Scale across panels**: Use `pl.Frame.fixed(width_px, height_px, pixels_per_angstrom=...)` for identical physical scale across panels.
- **Cameras**: `Camera.crystal(view=..., plane=..., up=..., roll_degrees=0)` accepts integer or float vectors (pass `up=(0, 0, 1)` to keep `c` upright on off-axis views). `Camera.from_matrix(R)` expects a world-to-camera rotation with rows `[right, up, outward]` (`outward` points toward the viewer); pass `convention="camera_to_world"` if axes are columns.
- **2D projection**: `result.project(xyz)` returns Matplotlib pixel centers matching `imshow(..., origin="upper")` (`(0, 0)` at first pixel center). Pass `convention="canvas"` (+0.5 on both axes) for HTML Canvas coordinates.
- **Colors & materials**: Accepts `#RRGGBB` or RGB(A) arrays in `0..1` (alpha multiplies `opacity`). Background accepts `"white"`, `"black"`, `"transparent"`, or `#RRGGBB`. Per-object `material` overrides work on `atoms.set()`, `bonds.set()`, `spheres()`, `cylinders()`, `arrows()`, `mesh()`, `polygon()`, `polyhedron()`, and `isosurface()`. `shading="unlit"` takes precedence over material lighting.
- **PDF & headless GPU**: PDF labels are native vector text over raster geometry (check `missing-glyph` warnings). On headless Linux, `backend="auto"` tries ANGLE EGL and caches a SwiftShader fallback for the session (`webgl2-gpu-fallback-to-software`); pass `backend="gpu"` to forbid fallback.
