# Scientific animation examples

Start at the repository root with Python 3.12+, a local Chromium-based browser,
[uv](https://docs.astral.sh/uv/) and [Bun](https://bun.sh/). These examples
read local files only. Build the browser bundle once in a fresh checkout.

```sh
(cd web && bun install --frozen-lockfile && bun run build)
uv run --extra animation python examples/animation/water.py
uv run --extra animation python examples/animation/lithium.py
uv run --extra animation python examples/animation/turntable.py
```

Each script writes a 1920 × 1080 MP4 to the current directory. Run individual
scripts as needed. See the [animation guide](../../docs/animation.md) for
simpler trajectories, frame previews and encoder setup.

## Benzene · electron density

[density.py](density.py) needs a separate data file. Download the archive
`example_08_01.tar.xz` at the bottom of
[Critic2 example 08_01](https://aoterodelaroza.github.io/critic2/examples/example_08_01_gridcps/)
and extract its **qe/rhoae.cube**. Run the following with the extracted path.

```sh
uv run --extra animation python examples/animation/density.py /path/to/qe/rhoae.cube
```

The input is the reconstructed all-electron density of crystalline benzene
from Quantum ESPRESSO ([pp.x](https://www.quantum-espresso.org/Doc/INPUT_PP.html),
`plot_num=21`). The script converts e/bohr³ to e/Å³, wraps the molecule at a
cell corner and resamples the periodic crystal around it on a local 0.05 Å
grid by trilinear interpolation. Only the selected molecule's atoms are shown.

The plane moves from −1.10 to +1.10 Å along the normal to the least-squares
carbon ring plane. The density field stays fixed throughout the 181 frames.
The right panel comes from the same slice texture before scene opacity.
The marker on the color bar denotes the isosurface level (0.65 e/Å³).
Colors saturate at 3 e/Å³ to keep the bonding region readable. Use the
[self-contained example](../../docs/animation.md#scan-a-scalar-field) to
try this workflow without downloading data.

## Water · molecular dynamics

[water.py](water.py) follows the gold hydrogen on the donor water. Dashed
lines mark candidate hydrogen bonds to acceptors A and B. The distances and
angles use the 3D coordinates. At **35.705–35.708 ps** both acceptors satisfy
the display criteria of O···O < 3.5 Å and H–O(donor)–O(acceptor) < 35°.
The hydrogen remains covalently bound to the same donor throughout.

[data/water.extxyz.gz](data/water.extxyz.gz) is a transformed excerpt of
[Giuseppe Cassone's liquid water AIMD data (2023)](https://doi.org/10.5281/zenodo.10029720),
licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
See also [Cassone and Martelli (2024)](https://doi.org/10.1038/s41467-024-46131-z).
We selected the 350 K trajectory from 35.557 to 35.857 ps at 1 fs intervals.
Molecules 9, 6 and 10 (zero-based) were reordered as donor, A and B. Each
molecule keeps the periodic image nearest to the donor oxygen at 35.707 ps.
All 301 frames share a rigid translation and rotation. The video shows one
sample per frame at 30 fps.

## Lithium titanate · migration path

[lithium.py](lithium.py) combines a moving Li ion and two oxygen cages with
a Matplotlib energy profile. The purple triangle is their shared oxygen face.
The video holds the five computed configurations and marks intermediate
geometries explicitly. Positions are linearly interpolated between neighboring
images for display. The curve uses the authors' energy spline. The horizontal
coordinate measures progress along the full NEB path in Å. It represents
neither elapsed time nor the displacement of a single ion.

Data adapted from [Tina Chen and Dong-hwa Seo (2020), Materials Cloud Archive](https://doi.org/10.24435/materialscloud:2020.0006/v1),
licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
See [Zhang et al. (2020)](https://doi.org/10.1126/science.aax3520).
We selected `neb/NEB_Li5+x/neb_hop_1` from `neb.tar.gz`.

- [data/hop.extxyz](data/hop.extxyz) contains the endpoints from
  `00/POSCAR` and `04/POSCAR` and the three interior `CONTCAR` files.
  We kept atoms 5, 99, 110, 164, 115, 126, 137 and 145 in that order
  (zero-based). Periodic images were chosen around Li in the middle
  configuration, converted with each image's own cell and translated by
  the same Cartesian offset. The path and energy metadata come from `neb.dat`.
- [data/profile.dat](data/profile.dat) contains the first three columns of
  `spline.dat`, rounded to the indicated precision. The script converts eV to meV.

## MoS₂ · camera orbit

[turntable.py](turntable.py) rotates the view of a static two-layer crop made
from the [MoS₂ fixture](../../tests/fixtures/structures/MoS2.cif)
([source notes](../../tests/fixtures/structures/SOURCE_NOTES.md)). The target
is the atom centroid. There are 480 views at 60 fps, with the duplicate end
angle omitted. The atoms stay fixed.
