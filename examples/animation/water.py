"""Follow one hydrogen through a change of acceptor in liquid water (AIMD, 350 K)."""

from pathlib import Path

import numpy as np
from ase.io import read
from PIL import ImageDraw, ImageFont
from scipy.spatial.transform import Rotation

import pretty_lattice as pl

HERE = Path(__file__).resolve().parent
DATA = HERE / "data" / "water.extxyz.gz"
FONT = HERE.parents[1] / "web/src/assets/fonts/Geist-Regular.ttf"
VIEW = pl.Camera.from_matrix(Rotation.from_euler("xyz", [42, -13, -0.8], degrees=True).as_matrix())
A, B = "#058079", "#5364BC"
INK = "#192E41"
BONDS = [[0, 1], [0, 2], [3, 4], [3, 5], [6, 7], [6, 8]]


def measure(xyz):
    # The angle is H–O(donor)–O(acceptor), measured in 3D.
    oh = xyz[1] - xyz[0]
    oo = xyz[[3, 6]] - xyz[0]
    distances = np.linalg.norm(oo, axis=1)
    cosine = (oo @ oh) / (distances * np.linalg.norm(oh))
    angles = np.degrees(np.arccos(np.clip(cosine, -1, 1)))
    return distances, angles, (distances < 3.5) & (angles < 35)


def scene_at(atoms):
    p = atoms.positions
    scene = pl.Scene.from_arrays(p, atoms.get_chemical_symbols(), edges=BONDS)
    scene.atoms.set(radius=[0.48, 0.28, 0.28] * 3, color=["#ED5849", "#DAE6F1", "#DAE6F1"] * 3)
    scene.atoms.where(mask=np.arange(9) == 1).set(color="#FFBB37", radius=0.31)
    scene.bonds.set(color="#B5C2CF", radius=0.13)
    _, _, active = measure(p)
    for j, oxygen in enumerate([3, 6]):
        if active[j]:
            scene.lines(p[1], p[oxygen], color=[A, B][j], width_px=7, dash=(0.09, 0.055))
    scene.labels(
        p[[3, 6]],
        ["A", "B"],
        offset_px=[[-252, 0], [252, 0]],
        font_size_px=54,
        align="center",
        valign="middle",
        color=[A, B],
    )
    scene.material = "modern-matte"
    scene.camera = VIEW
    scene.frame = pl.Frame.fit(1920, 1080, padding_px=155)
    return scene


def annotate(atoms, result):
    image = result.image.convert("RGB")
    draw = ImageDraw.Draw(image)

    def text(x, y, label, size, color=INK, anchor="lm"):
        draw.text((x, y), label, font=ImageFont.truetype(FONT, size), fill=color, anchor=anchor)

    text(84, 88, "Hydrogen bond exchange", 54)
    text(1836, 88, f"{atoms.info['time_fs'] / 1000:.3f} ps", 48, anchor="rm")
    distances, angles, active = measure(atoms.positions)
    for j, color in enumerate([A, B]):
        x = 84 + j * 520
        draw.ellipse(
            (x, 973, x + 24, 997), fill=color if active[j] else "white", outline=color, width=3
        )
        text(x + 44, 985, "AB"[j], 36, color)
        text(x + 244, 985, f"{distances[j]:.3f} Å", 36, color, "rm")
        text(x + 388, 985, f"{angles[j]:.1f}°", 36, color, "rm")
    text(1836, 985, "O···O < 3.5 Å    |    H–O···O < 35°", 32, "#516477", anchor="rm")
    return image


if __name__ == "__main__":
    samples = read(DATA, index=":")
    movie = pl.animate(
        (scene_at(atoms) for atoms in samples),
        "water.mp4",
        fps=30,
        compose=lambda i, result: annotate(samples[i], result),
    )
    print(movie)
