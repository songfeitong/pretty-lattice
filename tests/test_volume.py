import gzip
import pickle
from copy import deepcopy

import numpy as np
import pytest

import pretty_lattice as pl
from pretty_lattice.volume import BOHR_TO_ANGSTROM


def write_vasp(path, *blocks):
    header = "H\n1.0\n2 0 0\n0 3 0\n0 0 4\nH\n1\nDirect\n0.25 0.5 0.75\n\n"
    for block in blocks:
        header += " ".join(map(str, block.shape)) + "\n"
        header += " ".join(f"{x:.10f}" for x in block.ravel(order="F")) + "\n"
    raw = header.encode()
    path.write_bytes(gzip.compress(raw) if path.suffix == ".gz" else raw)
    return path


@pytest.mark.parametrize("name", ["CHGCAR", "chg.gz", "PARCHG.0001"])
def test_density_fft_normalization_and_spin(tmp_path, name):
    for n in (4, 8):
        i, j, k = np.indices((n, n + 2, n + 4))
        raw = 12.0 + (i % 2) * 4 + (j % 2) * 2 + (k % 2)
        path = write_vasp(tmp_path / name, raw, raw / 4)
        vol = pl.Volume.from_file(path)
        assert vol.integral() == pytest.approx(15.5)
        assert vol.values.max() == pytest.approx(19 / 24)
        assert (vol.unit, vol.quantity, vol.original_unit) == (
            "e/A^3",
            "electron_density",
            "e/cell",
        )
        assert vol.conversion_factor == pytest.approx(1 / 24)
        assert vol.pbc == (True,) * 3 and vol.channel == "total"
        np.testing.assert_allclose(vol.values, raw / 24)
        np.testing.assert_allclose(vol.cell, np.diag([2, 3, 4]))
        for channel, scale in {"diff": 0.25, "spin_up": 0.625, "spin_down": 0.375}.items():
            other = pl.Volume.from_vasp(path, channel=channel)
            np.testing.assert_allclose(other.values, raw * scale / 24)
        vol.structure.translate_sites([0], [0.1, 0, 0])
        mol = pl.Scene.from_structure(vol.structure, bonding=None)
        np.testing.assert_allclose(mol.atoms.positions, [[0.5, 1.5, 3]])
        for copy in (deepcopy(vol), pickle.loads(pickle.dumps(vol))):
            assert copy.structure == vol.structure and not copy.values.flags.writeable
        assert (
            vol - pl.Volume.from_array(vol.values, cell=vol.cell, unit=vol.unit)
        ).structure == vol.structure


@pytest.mark.parametrize(
    "name,unit,quantity", [("Locpot", "eV", "local_potential"), ("ELFCAR", "1", "elf")]
)
def test_potential_and_elf_channels(tmp_path, name, unit, quantity):
    up = np.full((3, 4, 5), 0.75)
    path = write_vasp(tmp_path / name, up)
    one = pl.Volume.from_file(path)
    assert (
        one.channel == "total"
        and one.unit == one.original_unit == unit
        and one.quantity == quantity
    )
    assert one.conversion_factor == 1
    np.testing.assert_allclose(one.values, up)
    write_vasp(path, up, up / 3)
    for channel, value in [(None, 0.75), ("spin_up", 0.75), ("spin_down", 0.25), ("diff", 0.5)]:
        vol = pl.Volume.from_file(path, channel=channel)
        assert vol.channel == (channel or "spin_up")
        np.testing.assert_allclose(vol.values, value)


def test_noncollinear(tmp_path):
    block = np.ones((2, 3, 4)) * 24
    path = write_vasp(tmp_path / "CHGCAR", block, block * -3, block * 4, block * 12)
    for channel, val in [(None, 1), ("mx", -3), ("my", 4), ("mz", 12), ("m_norm", 13)]:
        np.testing.assert_allclose(pl.Volume.from_file(path, channel=channel).values, val)
    for channel in ("diff", "spin_up", "spin_down"):
        with pytest.raises(ValueError, match="Non-collinear"):
            pl.Volume.from_file(path, channel=channel)


@pytest.mark.parametrize("counts,scale", [((2, 3, 4), BOHR_TO_ANGSTROM), ((-2, -3, -4), 1)])
@pytest.mark.parametrize("orbital", [True, False])
def test_cube_affine_interleaved(tmp_path, counts, scale, orbital):
    path = tmp_path / "orbital.cube.gz"
    header = "first\nsecond\n" + ("-1 1 2 3\n" if orbital else "1 1 2 3 2\n")
    header += f"{counts[0]} 1 0 0\n{counts[1]} -.5 1 0\n{counts[2]} 0 0 2\n1 1 2 4 6\n"
    if orbital:
        header += "2 11\n15\n"
    body = " ".join(f"{i}D+00" for i in range(48))
    path.write_bytes(gzip.compress((header + body).encode()))
    vol = pl.Volume.from_file(path, dataset=1)
    assert vol.comments == ("first", "second") and vol.pbc == (False,) * 3
    assert (vol.unit, vol.quantity) == ("raw", "unknown")
    np.testing.assert_allclose(vol.values, np.arange(1, 48, 2).reshape(2, 3, 4))
    np.testing.assert_allclose(vol.spacing, scale * np.array([[1, 0, 0], [-0.5, 1, 0], [0, 0, 2]]))
    np.testing.assert_allclose(vol.origin, scale * np.array([1, 2, 3]))
    np.testing.assert_allclose(
        pl.Scene.from_structure(vol.structure).atoms.positions, scale * np.array([[2, 4, 6]])
    )
    with pytest.raises(ValueError, match="dataset"):
        pl.Volume.from_cube(path, dataset=2)


def test_cube_signs_and_units(tmp_path):
    path = tmp_path / "test.cub"
    path.write_text("a\nb\n0 1 0 0\n2 1 0 0\n-2 0 1 0\n2 0 0 1\n" + "2 " * 8)
    with pytest.raises(ValueError, match="Mixed"):
        pl.Volume.from_file(path)
    vol = pl.Volume.from_file(path, length_unit="angstrom", unit="e/bohr^3")
    assert vol.structure is None and vol.origin[0] == 1
    assert vol.to_unit("e/A^3").integral() == pytest.approx(16 / 0.529177210544**3)
    assert pl.Volume.from_cube(path, length_unit="bohr").origin[0] == BOHR_TO_ANGSTROM


@pytest.mark.parametrize("offset", [0, 300, 3e6])
def test_open_boundaries_distinguish_origin_roundoff_from_outside_points(offset):
    cell = [[3, 0, 0], [-1, 1.917, 0], [0.6, 0.3, 4.123]]
    v = pl.Volume.from_array(
        np.ones((256, 32, 32)), cell=cell, origin=(offset, -offset, offset), pbc=False
    )
    j, k = np.indices((32, 32))
    for i, sign in [(0, -1), (255, 1)]:
        centers = np.stack([np.full_like(j, i), j, k], axis=-1)
        points = v.origin + centers @ v.spacing
        np.testing.assert_allclose(v.sample(points), 1)
        assert np.isnan(v.sample(points + sign * 1e-5 * v.spacing[0])).all()


def test_grid_arithmetic_and_interpolation():
    i, j, k = np.indices((3, 4, 5))
    grid = 2 * i + 3 * j - 4 * k
    args = dict(
        spacing=[[1, 0, 0], [-0.5, 0.866, 0], [0.2, 0.5, 2]],
        origin=(1, 2, 3),
        pbc=(True, False, True),
        unit="Ha",
    )
    v = pl.Volume.from_array(grid, **args)
    grid[:] = 0
    for arr in [v.values, v.cell, v.spacing, v.origin]:
        assert arr.dtype == np.float64
        with pytest.raises(ValueError):
            arr.setflags(write=True)
    coords = np.array([[[0.5, 1.5, 2.25], [-0.5, 3, 5.5]], [[2.5, -0.01, 0], [0, 3.1, 0]]])
    np.testing.assert_allclose(
        v.sample(v.origin + coords @ v.spacing), [[-3.5, 9], [np.nan, np.nan]]
    )
    np.testing.assert_allclose((2 * v + v / 2 - (-v)).values, 3.5 * v.values)
    np.testing.assert_allclose(v.to_unit("Ry").values, 2 * v.values)
    np.testing.assert_allclose(v.to_unit("eV").values, 27.211386245981 * v.values, rtol=1e-14)
    np.testing.assert_allclose(v.to_unit("rydberg").to_unit("hartree").values, v.values)
    with pytest.raises(ValueError):
        v.to_unit("e/A^3")
    for change in [
        dict(spacing=[1, 1, 1]),
        dict(origin=(1.001, 2, 3)),
        dict(unit="Ry"),
        dict(pbc=True),
    ]:
        with pytest.raises(ValueError, match="mismatch"):
            v - pl.Volume.from_array(grid, **(args | change))
    with pytest.raises(ValueError, match="shape"):
        v + pl.Volume.from_array(grid[:2], **args)
    with pytest.raises(ValueError):
        v / 0
    with pytest.raises(ValueError):
        v * np.ones(3)


@pytest.mark.parametrize(
    "changes",
    [
        {"values": np.ones((2, 1, 4))},
        {"values": np.ones((3, 4))},
        {"values": np.full((2, 2, 2), np.nan)},
        {"cell": np.eye(3)},
        {"spacing": None},
        {"spacing": [1, -1, 1]},
        {"spacing": np.ones((3, 3))},
        {"origin": [1, 2]},
        {"pbc": (1, 0, 0)},
    ],
)
def test_grid_validation(changes):
    with pytest.raises(ValueError):
        pl.Volume.from_array(**(dict(values=np.ones((2, 2, 2)), spacing=[1, 1, 1]) | changes))
