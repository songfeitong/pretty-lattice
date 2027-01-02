# Legends & Transparent Swatch Icons (`pl.Legend`)

Renders micro-3D legend symbols matching scene materials, colors, opacity, and shading (both PNG and vector-text PDF). Prefer this over hand-drawn Matplotlib/Pillow circles.

## 1. Integrated Scene Legend (One Line or Configured)

```python
import pretty_lattice as pl

scene = pl.Scene.from_structure("SrTiO3.cif", bonding="crystal-nn")
scene.camera = pl.Camera.crystal(view=(1, 1, 0))

# Automatic element legend at the bottom
scene.render("sto.png", size=(1600, 1200), background="white", legend=True)

# Right-side vertical legend with restrained relative atom sizing
scene.render(
    "sto-right.png",
    size=(1600, 1200),
    background="white",
    legend={"position": "right", "layout": "vertical", "swatch_sizing": "relative"},
)
```

## 2. Semantic Subset Tags & Editable `Legend`

Tag subsets of atoms, bonds, or geometric primitives with `legend="..."` (or `legend=False` to omit atoms from auto-collection), then derive and refine a `Legend`:

```python
scene.atoms.where(element="H").set(legend="Bulk H")
scene.atoms.where(mask=scene.atoms.source_indices == 0).set(
    color="#e5534b", radius=0.38, legend="Tracked H"
)
scene.bonds.where(element="H").set(legend="O–H bond")
scene.polygon(
    face_xyz, color="#4f8cc9", opacity=0.35, edges={"color": "#2a5a8a"}, legend="Shared face"
)
scene.isosurface(delta, level=0.002, bipolar=True, legend=("+Δρ", "−Δρ"))

leg = scene.legend(layout="horizontal", position="bottom", swatch_sizing="uniform")
leg.rename("Bulk H", "H (host)").reorder(["Tracked H", "H (host)", "O", "Shared face"])
leg.add_arrow("Hop vector", color="#f59e0b")
leg.add_line("Diffusion path", color="#4f8cc9", dash=(2, 1))

result = scene.render("semantic.pdf", background="white", legend=leg)
```

Supported primitive tags: `atoms.set(legend=str|False)`, `bonds.set(legend=str)`, `spheres/cylinders/arrows/lines/polygon/polyhedron/mesh(..., legend=str)`, and `isosurface(..., legend=str | tuple[str, str])`.
Editable helpers on `Legend`: `.rename()`, `.remove()`, `.reorder()`, `.copy()`, `.add_sphere()`, `.add_face()`, `.add_isosurface()`, `.add_line()`, `.add_arrow()`.

## 3. Standalone Legend & Single Transparent Swatches (for Matplotlib / Pillow)

```python
with pl.Session() as session:
    # Standalone legend block (PNG or vector-text PDF)
    leg_res = session.render_legend(leg, "legend.png", background="transparent", font_size_px=32)

    # Single transparent swatch icon (by label, index, or LegendEntry) for custom layouts
    li_icon = session.render_swatch(leg, "Tracked H", "tracked_h.png", size_px=56, padding_px=4)
    pil_rgba = li_icon.image  # Pillow RGBA image ready for paste() or Matplotlib OffsetImage
```

`leg.render(...)` and `leg.render_swatch(...)` also work standalone outside a `Session`.

## Non-Obvious Invariants

- **Canvas extension & projection**: Integrated `legend=` extends the output canvas **outside** the 3D frame without moving or rescaling the scene. `result.project(xyz)` automatically includes the offset when `position` is `"top"` or `"left"`.
- **Relative sizing**: `swatch_sizing="relative"` maps sphere radii into a restrained `0.65×–1.25×` range around their geometric mean; default is `"uniform"`. (`Scene.from_structure()` defaults to `radius_model="uniform"`, so pass `radius_model="atomic" | "ionic" | "vdw"` if you want element-dependent radii.) Non-sphere swatches stay `1.0`.
- **Swatch canvas size**: `render_swatch(..., size_px, padding_px)` produces `(size_px + 2 * padding_px)` px; default `padding_px` is `max(2, round(size_px * 0.08))`. For an exact target pixel size with transparent margin (e.g. `64×64`), choose `size_px + 2 * padding_px == 64`.
- **Visibility filtering**: `scene.legend()` ignores hidden atoms/bonds and near-zero opacity objects (`<= 1e-4`); for bipolar isosurfaces where only one lobe exists, only that lobe enters the legend.
- **Animations**: Fixed-frame `pl.animate()` does not auto-attach a legend. Build a frozen `leg` once (e.g. from the initial scene), render it or its swatches once in a `Session`, and composite in `compose(i, result)` so legend layout stays pixel-stable across frames.
- **Fonts**: Optional `font=` (`.ttf`/`.otf`) on `Legend` shares the scene's 16-font / 32 MiB budget when integrated.
