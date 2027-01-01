"""One full turn around a static two-layer MoS₂ structure."""

from pathlib import Path

import pretty_lattice as pl

CIF = Path(__file__).resolve().parents[2] / "tests/fixtures/structures/MoS2.cif"


def views(count=480):
    scene = pl.Scene.from_structure(CIF, repeat=(5, 4, 1), bonding="crystal-nn")
    scene.atoms.where(element="Mo").set(radius=0.83, color="#4280A7")
    scene.atoms.where(element="S").set(radius=0.64, color="#FFCD57")
    scene.bonds.set(radius=0.14, color="#9EAEB7")
    scene.material = "glossy"
    scene.fog = (0.15, 0.40)
    center = scene.atoms.positions.mean(axis=0)
    start = pl.Camera.cartesian((0.83, 0.56, 0.17), target=center)
    for i in range(count):
        scene.camera = pl.Camera.orbit(start, 360 * i / count)
        yield scene


if __name__ == "__main__":
    print(pl.animate(views(), "turntable.mp4", fps=60, size=(1920, 1080), padding_px=70))
