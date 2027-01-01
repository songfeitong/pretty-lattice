# Volumetric Fields (`pl.Volume`, Isosurfaces & Slices)

Reads 3D scalar fields from VASP (`CHGCAR`, `CHG`, `PARCHG`, `LOCPOT`, `ELFCAR`) and Gaussian `.cube` files, extracting capped isosurface meshes and planar slices in Python.

## Quick Pattern

```python
import pretty_lattice as pl

rho = pl.Volume.from_file("CHGCAR")
scene = pl.Scene.from_structure(rho.structure, bonding=None)
surface = scene.isosurface(rho, level=0.05, opacity=0.62, legend="ρ = 0.05 e/Å³")
print(rho.unit, rho.integral(), surface.warnings)

scene.slice(rho, hkl=(1, 1, 0), through=(0.5, 0.5, 0.5), cmap="viridis")
scene.render("density.png", legend=True)
```

## Units & Format Invariants (Critical)

- **VASP files**: `CHGCAR`/`CHG`/`PARCHG` values are divided once by cell volume to give `e/Å³`. `LOCPOT` is in `eV`; `ELFCAR` is dimensionless.
  - Collinear spin density: `channel="diff"`.
  - Non-collinear `CHGCAR`: `channel="mx" | "my" | "mz" | "m_norm"`.
- **VESTA threshold conversion**: VESTA displays charge density in `e/bohr³`. Either convert via `rho.to_unit("e/bohr^3")` and use VESTA's threshold directly, or multiply a VESTA threshold by **6.74833** for `e/Å³`. Geometry always stays in Å; `rho.integral()` returns `field_unit × Å³`.
- **Gaussian `.cube`**: Positive grid counts indicate Bohr coordinates and negative counts indicate Å (override with `length_unit`). Field values default to raw units; for density cubes use:
  ```python
  rho = pl.Volume.from_cube("density.cube", unit="e/bohr^3").to_unit("e/A^3")
  ```
- **Difference density & low-energy pockets**:
  - Aligned grids with identical units support arithmetic: `delta = ab - a - b` preserves `ab`'s structure.
  - Plot signed difference surfaces with `scene.isosurface(delta, level=0.002, bipolar=True)` and a diverging slice colormap such as `cmap="RdBu_r"`.
  - Use `inside="below"` for low-energy/void regions (e.g., `LOCPOT` or migration channels).

## Geometry, Slices & Materials

- **Bounds & `through`**: Both are in fractional coordinates. Periodic grids default to matching scene repeats and cap only the outer box. To center a corner atom, use `bounds=((-0.5, 0.5),) * 3`.
- **Cartesian slices**: Pass `origin`, `u`, and `v` in Å instead of `hkl` / `through`. Slice resolution pairs are `(width, height)` with row 0 along the bottom edge. Use `rho.sample(points)` for numerical values along lines or planes.
- **Per-object `material`**: `isosurface()` (and other primitives) accepts `material="modern-matte" | "classic-matte" | "glossy" | "metallic" | "2-5d" | "2d" | None`. With `material=None` (default), isosurfaces in a `"modern-matte"` scene automatically use `"glossy"` for stronger surface curvature highlights; pass `material="modern-matte"` explicitly if you want a matte isosurface. `shading="unlit"` takes precedence over material lighting.
