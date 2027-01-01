"""Scan through a benzene ring in Critic2 example 08_01, qe/rhoae.cube."""

import sys
from pathlib import Path

import numpy as np
from matplotlib.colors import LinearSegmentedColormap
from PIL import Image, ImageDraw, ImageFont

import pretty_lattice as pl

FONT = Path(__file__).resolve().parents[2] / "web/src/assets/fonts/Geist-Regular.ttf"
INK, MUTED, TEAL = "#192E41", "#52677C", "#007E79"
CARBON, HYDROGEN, SURFACE = "#35485F", "#EDF3F9", "#4E9DD1"
CMAP = LinearSegmentedColormap.from_list(
    "density",
    [(0, "#F3F8FB"), (0.10, "#89D3E4"), (0.30, "#008A90"), (0.60, "#F6D561"), (1, "#C63535")],
    N=1024,
)
LEVEL = 0.65
LIMITS = (0, 3)
Z = np.linspace(-1.1, 1.1, 181)


def from_cube(path):
    source = pl.Volume.from_cube(path, unit="e/bohr^3").to_unit("e/A^3")
    atoms = source.structure
    if source.shape != (144, 180, 128) or atoms is None or len(atoms) != 48:
        raise ValueError("Use qe/rhoae.cube from Critic2 example 08_01.")

    # The periodic crystal has a ring centered at the cell corner.
    frac = atoms.cart_coords @ np.linalg.inv(source.cell)
    xyz = (frac - np.rint(frac)) @ source.cell
    selection = np.linalg.norm(xyz, axis=1) < 2.6
    if np.asarray(atoms.atomic_numbers)[selection].tolist() != [6] * 6 + [1] * 6:
        raise ValueError("Expected the six carbons followed by their hydrogens.")
    ring = xyz[selection]
    center = ring[:6].mean(axis=0)
    ring -= center
    normal = np.linalg.svd(ring[:6])[2][-1]
    if normal[2] < 0:
        normal *= -1
    right = ring[0] + ring[4]
    right -= normal * (right @ normal)
    right /= np.linalg.norm(right)
    axes = np.stack([right, np.cross(normal, right), normal])

    periodic = pl.Volume.from_array(
        source.values,
        cell=source.cell @ axes.T,
        origin=(source.origin - center) @ axes.T,
        unit=source.unit,
        pbc=True,
    )
    # Resample a local box in 0.05 Å steps. Its edges lie outside the chosen isosurface.
    q = np.arange(-61, 62) * 0.05
    xy = np.stack(np.meshgrid(q, q, [0], indexing="ij"), axis=-1).reshape(len(q), len(q), 3)
    values = np.stack([periodic.sample(xy + [0, 0, z]) for z in np.arange(-23, 24) * 0.05], axis=2)
    region = pl.Volume.from_array(
        values, spacing=[0.05] * 3, origin=(-3.05, -3.05, -1.15), unit=source.unit, pbc=False
    )
    return ring @ axes.T, region


def molecule(xyz, rho):
    pairs = np.linalg.norm(xyz[:, None] - xyz, axis=2)
    edges = np.argwhere(np.triu(pairs < 1.5, k=1))
    base = pl.Scene.from_arrays(xyz, ["C"] * 6 + ["H"] * 6, edges=edges)
    base.atoms.where(element="C").set(color=CARBON, radius=0.32)
    base.atoms.where(element="H").set(color=HYDROGEN, radius=0.235)
    base.bonds.set(radius=0.105, color="#91A3B3")
    surface = base.isosurface(
        rho,
        level=LEVEL,
        opacity=0.45,
        color=SURFACE,
        legend=f"Isosurface  {LEVEL:.2f} e/Å³",
    )
    if surface.warnings or surface.touched_boundary or not surface.triangle_count:
        raise ValueError(f"Expected a complete isosurface inside the local box. Got {surface}")
    base.camera = pl.Camera.cartesian((0.15, -1, 0.72))
    base.frame = pl.Frame.fit(1100, 810, padding_px=42)
    return base


def frames(base, rho, heights=Z):
    for z in heights:
        scene = base.copy()
        scene.slice(
            rho,
            origin=(-3.05, -3.05, z),
            u=(6.1, 0, 0),
            v=(0, 6.1, 0),
            limits=LIMITS,
            cmap=CMAP,
            opacity=0.46,
            resolution=316,
        )
        corners = np.array([[-1, -1, 0], [1, -1, 0], [1, 1, 0], [-1, 1, 0]]) * 3.05 + [0, 0, z]
        scene.lines(corners, np.roll(corners, 1, axis=0), width_px=2.5, color="#6A8EA8")
        yield scene


def make_compose(legend_image):
    def compose(i, frame):
        image = Image.new("RGB", (1920, 1080), "white")
        image.paste(frame.image, (40, 128))
        cut = frame.slice_image().resize((632, 632), Image.Resampling.BICUBIC)
        image.paste(cut, (1208, 174))
        image.paste(legend_image, (72, 958), mask=legend_image)
        draw = ImageDraw.Draw(image)

        def text(x, y, label, size, color=INK, anchor="lm"):
            draw.text((x, y), label, font=ImageFont.truetype(FONT, size), fill=color, anchor=anchor)

        text(80, 84, "Electron density in crystalline benzene", 55)
        text(1390, 84, "Plane offset", 39, MUTED)
        text(1840, 84, f"{Z[i]:+.2f} Å".replace("-", "−"), 45, TEAL, "rm")
        draw.line((1244, 764, 1244 + 632 / 6.1, 764), fill=INK, width=5)
        text(1296, 734, "1 Å", 26, INK, "mm")
        text(1208, 870, "Electron density (e/Å³)", 31)
        scale = np.rint(255 * CMAP(np.linspace(0, 1, 632)[None, :])).astype(np.uint8)
        image.paste(Image.fromarray(scale).resize((632, 23)), (1208, 915))
        marker = 1208 + np.interp(LEVEL, LIMITS, (0, 631))
        draw.polygon([(marker - 9, 900), (marker + 9, 900), (marker, 912)], fill=INK)
        ticks = np.linspace(*LIMITS, 7)
        for j, val in enumerate(ticks):
            text(
                1208 + 631 * j / (len(ticks) - 1),
                978,
                ("≥" if val == LIMITS[1] else "") + f"{val:g}",
                29,
                MUTED,
                "lm" if j == 0 else "rm" if j == len(ticks) - 1 else "mm",
            )
        return image

    return compose


if __name__ == "__main__":
    if len(sys.argv) != 2:
        raise SystemExit("Usage: python density.py /path/to/example_08_01/qe/rhoae.cube")
    xyz, field = from_cube(sys.argv[1])
    base = molecule(xyz, field)
    legend_image = base.legend().render(font_size_px=34, text_color=INK).image
    movie = pl.animate(
        frames(base, field), "density.mp4", fps=30, compose=make_compose(legend_image)
    )
    print(movie)
