"""One Li hop in lithium titanate. NEB images describe a path with no time axis."""

from pathlib import Path

import numpy as np
from ase.io import read
from matplotlib import font_manager
from matplotlib.backends.backend_agg import FigureCanvasAgg
from matplotlib.figure import Figure
from PIL import Image

import pretty_lattice as pl

HERE = Path(__file__).resolve().parent
DATA = HERE / "data"
font_manager.fontManager.addfont(HERE.parents[1] / "web/src/assets/fonts/Geist-Regular.ttf")
LI, OXYGEN, FACE = "#08BC85", "#E7685B", "#7352CC"
INK, MUTED, TEAL = "#192E41", "#52677C", "#078474"

images = read(DATA / "hop.extxyz", index=":")
xyz = np.stack([atoms.positions for atoms in images])
image_no, path, energy = np.loadtxt(DATA / "profile.dat", unpack=True)
energy *= 1000  # eV to meV
is_image = image_no == np.floor(image_no)
# Pause at each computed structure. Other samples interpolate positions for display.
samples = np.repeat(np.arange(len(path)), np.where(is_image, 14, 1))

# Oxygen identities and cage connectivity stay fixed along this path.
cages = [
    (ids, color, pl.geometry.convex_hull(xyz[0, ids]))
    for ids, color in [([1, 2, 3, 4, 5, 6], "#87ADCE"), ([1, 2, 3, 7], "#AB9BE8")]
]


def scene_at(i):
    lo, hi = int(np.floor(image_no[i])), int(np.ceil(image_no[i]))
    p = xyz[lo] + (image_no[i] - lo) * (xyz[hi] - xyz[lo])
    scene = pl.Scene.from_arrays(
        p, ["Li"] + ["O"] * 7, colors=[LI] + [OXYGEN] * 7, radii=[0.4] + [0.235] * 7
    )
    # Local vertices 0, 1, 2 form the shared triangle. Draw it and its edges only once.
    for ids, color, cage in cages:
        vertices = p[ids]
        triangles = cage.triangles_for(vertices)
        scene.mesh(
            vertices,
            triangles[triangles.max(axis=1) > 2],
            color=color,
            opacity=0.16,
            flat_shading=True,
            edges={"color": "#5B758B", "width_px": 3},
            edge_indices=cage.edges[cage.edges.max(axis=1) > 2],
        )
    scene.polygon(
        p[1:4], color=FACE, opacity=0.16, edges={"color": FACE, "width_px": 5}, legend="Shared face"
    )
    scene.camera = pl.Camera.cartesian([1, 0, np.tan(np.deg2rad(25))], up=[0, -1, 0])
    scene.frame = pl.Frame.fit(1060, 770, padding_px=44)
    return scene


def make_compose(legend_image):
    legend_rgba = np.asarray(legend_image)

    def compose(frame_index, result):
        i = samples[frame_index]
        fig = Figure(figsize=(19.2, 10.8), dpi=100)
        canvas = FigureCanvasAgg(fig)
        fig.figimage(np.asarray(result.image), xo=40, yo=150)
        fig.figimage(legend_rgba, xo=165, yo=84)

        def label(x, y, text, size, color=INK, align="left"):
            fig.text(x, y, text, size=size, color=color, ha=align, va="center", family="Geist")

        label(0.045, 0.91, "Li migration in lithium titanate", 38)
        label(0.954, 0.91, f"{energy[i]:.1f} meV", 36, TEAL, "right")

        ax = fig.add_axes([0.635, 0.275, 0.315, 0.425])
        ax.set(
            xlim=(-0.04, 1.45),
            ylim=(-5, 138),
            yticks=[0, 40, 80, 120],
            xticks=[0, 0.35, 0.70, 1.05, 1.40],
        )
        ax.spines[:].set_visible(False)
        ax.tick_params(labelsize=17, colors=MUTED, length=0, pad=12)
        ax.grid(axis="y", color="#DFE6EC", linewidth=1)
        ax.set_xlabel("Path coordinate (Å)", fontsize=22, color=INK, labelpad=18, family="Geist")
        label(0.635, 0.75, "Relative energy (meV)", 23)
        ax.plot(path, energy, color="#A9B8C8", lw=3)
        ax.scatter(path[is_image], energy[is_image], s=138, color=INK, zorder=3)
        ax.plot(path[: i + 1], energy[: i + 1], color=TEAL, lw=3)
        ax.vlines(path[i], 0, energy[i], color=TEAL, lw=1.6, linestyles="dashed")
        ax.scatter(path[i], energy[i], s=430, color=TEAL, edgecolor="white", lw=2, zorder=4)
        status = (
            f"NEB image {int(image_no[i]) + 1} of 5" if is_image[i] else "Interpolated geometry"
        )
        label(0.954, 0.095, status, 23, MUTED, "right")
        canvas.draw()
        return Image.fromarray(np.asarray(canvas.buffer_rgba())).convert("RGB")

    return compose


if __name__ == "__main__":
    legend_image = scene_at(0).legend().render(font_size_px=34, text_color=INK).image
    movie = pl.animate(
        map(scene_at, samples), "lithium.mp4", fps=24, compose=make_compose(legend_image)
    )
    print(movie)
