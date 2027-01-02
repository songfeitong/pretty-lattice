<h1 align="center">Pretty Lattice</h1>

<p align="center">
  Pretty Lattice is a crystal visualization tool for creating beautiful, publication-ready figures.
</p>
<p align="center">
  <a href="https://github.com/songfeitong/pretty-lattice/actions/workflows/ci.yml"><img alt="Build status" src="https://img.shields.io/github/actions/workflow/status/songfeitong/pretty-lattice/ci.yml?branch=main&label=CI&style=flat-square"></a>
  <a href="https://pypi.org/project/pretty-lattice/"><img alt="PyPI" src="https://img.shields.io/pypi/v/pretty-lattice?style=flat-square"></a>
  <img alt="Python 3.12+" src="https://img.shields.io/badge/python-3.12+-3776ab?style=flat-square">
  <img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-green?style=flat-square">
</p>

<p align="center">
  English | <a href="README_zh_CN.md">简体中文</a>
</p>

- **Pretty**: tasteful defaults for colors, materials, lighting, and depth
- **Simple**: an intuitive browser GUI for loading, viewing, and exporting structures
- **Reliable**: structure parsing and analysis powered by the mature [pymatgen](https://github.com/materialsproject/pymatgen) package
- **Scalable**: smooth interaction with systems up to 10k atoms
- **Customizable**: tune colors, radii, materials, opacity, orientation, and export settings

<p align="center">
  <img src="https://github.com/user-attachments/assets/2c70cb8e-d908-4455-9908-dc6009792177" alt="Pretty Lattice interface preview" width="90%">
</p>


## Why

I always find it harder than it should be to make a good-looking crystal figure.

Traditional crystallographic tools such as VESTA are powerful, but their visual defaults often feel outdated: harsh color palettes, low-quality 3D shading, and a lot of manual tweaking before the result looks acceptable. You could import the structure into professional 3D software such as Cinema 4D or Blender, but that feels like overkill and comes with a much steeper learning curve.

Pretty Lattice is my attempt to fill that gap. Built on [Three.js](https://github.com/mrdoob/three.js), it stays (relatively) lightweight without compromising visual quality. It offers a modern, intuitive interface with familiar controls researchers expect, and produces clean, aesthetically pleasing figures out of the box.

> [!NOTE]
> By design, Pretty Lattice focuses on **visualization**. It is not intended to replace mature materials-analysis tools such as VESTA and Materials Studio, and it does not try to provide complex structure editing or analysis workflows. Input files are treated as read-only. The intended workflow is to prepare and analyze structures with more specialized tools, then bring the final structure into Pretty Lattice for viewing, styling, and export.

## Install

```shell
pip install pretty-lattice
```

Or install as an isolated tool with [uv](https://github.com/astral-sh/uv):

```shell
uv tool install pretty-lattice
```

Requirements:

- Python 3.12+
- macOS, Linux, or Windows
- Any modern browser

## Quick start

After installation, start the local GUI:

```shell
prl
```

Pretty Lattice starts a local server and opens your browser automatically.

Run once without installing:

```shell
uvx --from pretty-lattice prl
```

Useful launch options:

```shell
prl SrTiO3.cif                   # open a structure directly in the GUI
prl SrTiO3.cif --spec fig.json   # open a structure with a FigureSpec recipe
prl --no-open                    # start the server without opening a browser
prl -p 0                         # choose any available port automatically
```

`prl gui` is the explicit subcommand for the same GUI launcher.

### CLI & Headless Rendering (Script & Agent Friendly)

Pretty Lattice also provides a headless CLI that shares the exact same Three.js rendering and export pipeline as the GUI:

```shell
# Inspect a crystal structure (formula, symmetry, bond families, polyhedra)
prl inspect SrTiO3.cif --json

# Render a publication figure headlessly (PNG, JPG, PDF, or ZIP)
prl render SrTiO3.cif \
  --view 1,1,0 --material modern-matte \
  --polyhedra --legend --axes --combined \
  --bg white --width 2400 --fit \
  --write-spec fig.json -o fig.png

# Re-render from a saved recipe, or print the FigureSpec v1 JSON Schema
prl render SrTiO3.cif --spec fig.json -o fig.pdf
prl schema
```

Single-file renders automatically reuse a local Python worker and headless browser.
The worker exits after five idle minutes. Use `prl worker status` to list workers,
`prl worker stop` to drain and stop them, or `prl render --no-daemon` for an isolated run.

### Programmable Python API

Use `Scene` with crystal files, ASE objects, or NumPy arrays, `Volume` for VASP
(`CHGCAR`, `LOCPOT`, `ELFCAR`) and `.cube` isosurfaces/slices, and `Legend` for
native micro-3D legends and transparent swatch icons. Set `shading="unlit"` for
quantitative colors and `valign="middle"` to center labels vertically.

```python
import pretty_lattice as pl

scene = pl.Scene.from_structure("SrTiO3.cif", repeat=(2, 2, 1), bonding="crystal-nn")
scene.atoms.where(element="Ti").set(radius=0.55)
scene.camera = pl.Camera.cartesian(outward=(1, 1, 1), up=(0, 0, 1))
scene.frame = pl.Frame.fixed(width_px=1600, height_px=1200, pixels_per_angstrom=80)
result = scene.render("SrTiO3.png", background="transparent", legend=True)
xy = result.project(scene.atoms.positions)
```

From a source checkout, use [`scene.polyhedron(positions)`](skills/pretty-lattice/references/python-scene.md#coordination-polyhedra)
to draw a coordination cage or [reuse its topology across frames](docs/animation.md#animate-a-coordination-polyhedron).

See the [Python quickstart](skills/pretty-lattice/references/python-scene.md)
for runnable cluster and periodic edge examples, or point your coding agent at
the bundled [Pretty Lattice Agent Skill](skills/pretty-lattice/SKILL.md) (CLI,
Python SDK, legends, volumetric fields, and animations). Check `result.warnings`
for software fallback and export warnings.

### Scientific animations

Install `pip install "pretty-lattice[animation]"` and a Chromium-based browser.
Turn an ASE trajectory into an H.264 MP4 with a single view and scale.

```python
from ase.io import iread
import pretty_lattice as pl

movie = pl.animate(iread("md.traj"), "md.mp4", fps=30, size=(1920, 1080))
print(movie.frame_count, movie.duration, movie.warnings)
```

For full control, yield one `Scene` per frame. You can also [move a slice
through an isosurface](docs/animation.md#scan-a-scalar-field) and show the same
slice face-on beside the 3D view. The [examples](examples/animation/README.md)
cover benzene electron density, liquid water, lithium migration and MoS₂.

## Examples

### Material presets

<p align="center">
  <img src="https://github.com/user-attachments/assets/9f7ce8f2-939f-4221-ac1c-087d7d5f2664" alt="SrTiO3 material preset examples" width="75%">
</p>

### Color scheme presets

<p align="center">
  <img src="https://github.com/user-attachments/assets/51f2d5de-b73a-466e-931c-cd0b50b98c32" alt="Ba2Ca2Cu3HgO8 color scheme examples" width="90%">
</p>

## Contributing

This project is still in an early stage, and the main functionality is not complete yet.

For now, development is maintainer-led, and I’m not accepting pull requests. This helps keep the project direction focused while the core experience is still being shaped.

You’re welcome to fork the project or open issues for bug reports, suggestions, or feedback.

## License

Pretty Lattice is released under the [MIT License](LICENSE).
