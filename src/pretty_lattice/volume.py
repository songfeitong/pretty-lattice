"""Scalar fields sampled on an affine lattice of row vectors in Å."""

from __future__ import annotations

import gzip
import math
from copy import deepcopy
from dataclasses import dataclass, fields, replace
from numbers import Integral, Real
from pathlib import Path
from typing import Self

import numpy as np
from numpy.typing import ArrayLike

from ._structure import _frozen
from .geometry import _array

BOHR_TO_ANGSTROM = 0.529177210544
HARTREE_TO_EV = 27.211386245981
_UNITS = {
    "e/A^3": ("charge", 1.0),
    "e/bohr^3": ("charge", BOHR_TO_ANGSTROM**-3),
    "A^-3": ("density", 1.0),
    "bohr^-3": ("density", BOHR_TO_ANGSTROM**-3),
    "eV": ("energy", 1.0),
    "Ha": ("energy", HARTREE_TO_EV),
    "hartree": ("energy", HARTREE_TO_EV),
    "Ry": ("energy", HARTREE_TO_EV / 2),
    "rydberg": ("energy", HARTREE_TO_EV / 2),
}


def _vasp_channel(data, channel):
    if "diff_x" in data:
        # pymatgen also synthesizes a signed "diff" which is not a spin projection.
        channel = "total" if channel is None else channel
        if channel == "total":
            return channel, data[channel]
        if channel in ("mx", "my", "mz"):
            return channel, data["diff_" + channel[-1]]
        if channel == "m_norm":
            return channel, np.hypot(np.hypot(data["diff_x"], data["diff_y"]), data["diff_z"])
        raise ValueError("Non-collinear magnetization requires total, mx, my, mz or m_norm.")
    if "spin_up" in data:
        channel = "spin_up" if channel is None else channel
        if channel in ("spin_up", "spin_down"):
            return channel, data[channel]
        if channel == "diff":
            return channel, data["spin_up"] - data["spin_down"]
    else:
        channel = "total" if channel is None else channel
        if channel == "total":
            return channel, data[channel]
        if "diff" in data:
            if channel == "diff":
                return channel, data[channel]
            if channel in ("spin_up", "spin_down"):
                sign = 1 if channel == "spin_up" else -1
                return channel, (data["total"] + sign * data["diff"]) / 2
    raise ValueError(f"Unavailable VASP channel {channel!r}.")


def _cube_float(token):
    return float(token.replace("D", "E").replace("d", "e"))


def _read_cube(stream, length_unit, dataset):
    from pymatgen.core import Molecule

    comments = tuple(stream.readline().rstrip("\r\n") for _ in range(2))
    header = stream.readline().split()
    if len(header) not in (4, 5):
        raise ValueError("Expected Cube atom count, origin and optional NVAL.")
    atoms = int(header[0])
    origin = np.array(list(map(_cube_float, header[1:4])))
    count = int(header[4]) if len(header) == 5 else 1
    axes = [stream.readline().split() for _ in range(3)]
    if any(len(axis) != 4 for axis in axes):
        raise ValueError("Expected three Cube voxel vectors.")
    shape = [int(axis[0]) for axis in axes]
    steps = np.array([list(map(_cube_float, axis[1:])) for axis in axes])
    if length_unit == "auto":
        if min(shape) > 0:
            length_unit = "bohr"
        elif max(shape) < 0:
            length_unit = "angstrom"
        else:
            raise ValueError("Mixed signs or zero in Cube voxel counts. Specify length_unit.")
    if length_unit not in ("bohr", "angstrom"):
        raise ValueError("Expected length_unit='auto', 'bohr' or 'angstrom'.")
    scale = BOHR_TO_ANGSTROM if length_unit == "bohr" else 1.0
    shape = tuple(map(abs, shape))
    species, coords, charges = [], [], []
    for _ in range(abs(atoms)):
        atomic_number, charge, x, y, z = stream.readline().split()
        species.append(int(atomic_number))
        charges.append(_cube_float(charge))
        coords.append(list(map(_cube_float, [x, y, z])))
    structure = None
    if atoms:
        structure = Molecule(
            species,
            scale * _array(coords, (abs(atoms), 3), "atom coordinates"),
            site_properties={"charge": charges},
        )
    tokens = (word for line in stream for word in line.split())
    if atoms < 0:
        datasets = int(next(tokens, "0"))
        if count not in (1, datasets):
            raise ValueError("Cube NVAL conflicts with dataset count.")
        count = datasets
        for _ in range(count):
            int(next(tokens, ""))
    if isinstance(dataset, bool) or not isinstance(dataset, Integral) or not 0 <= dataset < count:
        raise ValueError(f"Cube dataset index {dataset!r} out of range for {count} datasets.")
    values = np.fromiter(map(_cube_float, tokens), dtype=float)
    if values.size != math.prod(shape) * count:
        raise ValueError("Cube field length does not match grid and dataset count.")
    return values[dataset::count].reshape(shape), origin * scale, steps * scale, structure, comments


@dataclass(frozen=True, eq=False)
class Volume:
    """Immutable grid. Arithmetic retains the left operand's structure and grid."""

    _values: np.ndarray
    _spacing: np.ndarray
    _origin: np.ndarray
    pbc: tuple[bool, bool, bool]
    unit: str
    quantity: str
    _structure: object
    source_format: str
    original_unit: str
    conversion_factor: float = 1.0
    channel: str | None = None
    comments: tuple[str, ...] = ()

    def __post_init__(self):
        if self._values.ndim != 3 or min(self._values.shape) < 2:
            raise ValueError("Expected a 3D grid with at least two samples per axis.")
        for name, shape in (("_values", self.shape), ("_spacing", (3, 3)), ("_origin", (3,))):
            array = _array(getattr(self, name), shape, name[1:])
            object.__setattr__(self, name, _frozen(array))
        det = np.linalg.det(self._spacing)
        if not np.isfinite(det) or abs(det) < 1e-12:
            raise ValueError("Singular voxel spacing.")
        object.__setattr__(self, "_structure", deepcopy(self._structure))

    def __reduce__(self):
        # Rebuild immutable bytes-backed arrays on pickle and deepcopy.
        return type(self), tuple(getattr(self, f.name) for f in fields(self))

    @classmethod
    def from_array(
        cls,
        values: ArrayLike,
        *,
        cell=None,
        spacing=None,
        origin=(0, 0, 0),
        pbc=True,
        unit="raw",
        quantity="unknown",
        structure=None,
    ) -> Self:
        """Use cell[i] = shape[i] * spacing[i], also on open axes."""
        values = np.asarray(values)
        if values.ndim != 3 or min(values.shape) < 2:
            raise ValueError("Expected a 3D grid with at least two samples per axis.")
        if (cell is None) == (spacing is None):
            raise ValueError("Specify exactly one of cell and spacing.")
        if cell is not None:
            spacing = _array(cell, (3, 3), "cell") / np.array(values.shape)[:, None]
        elif np.shape(spacing) == (3,):
            lengths = _array(spacing, (3,), "spacing")
            if min(lengths) <= 0:
                raise ValueError("Diagonal spacing lengths must be positive.")
            spacing = np.diag(lengths)
        if isinstance(pbc, (bool, np.bool_)):
            pbc = (bool(pbc),) * 3
        if np.shape(pbc) != (3,) or np.asarray(pbc).dtype.kind != "b":
            raise ValueError("Expected pbc to be a boolean or three booleans.")
        return cls(
            values, spacing, origin, tuple(map(bool, pbc)), unit, quantity, structure, "array", unit
        )

    @classmethod
    def from_file(
        cls,
        path,
        *,
        format="auto",
        channel=None,
        length_unit="auto",
        unit=None,
        quantity=None,
        dataset=0,
    ) -> Self:
        """Recognize Cube suffixes and VASP filename prefixes, including gzip files."""
        fmt = format.lower()
        if fmt in ("cube", "cub") or (
            fmt == "auto"
            and Path(path).name.lower().removesuffix(".gz").endswith((".cube", ".cub"))
        ):
            if channel is not None:
                raise ValueError("Select Cube data with dataset, not channel.")
            return cls.from_cube(
                path, length_unit=length_unit, unit=unit, quantity=quantity, dataset=dataset
            )
        if length_unit != "auto" or dataset != 0 or quantity is not None:
            raise ValueError("length_unit, dataset and quantity apply only to Cube files.")
        result = cls.from_vasp(path, kind="auto" if fmt == "vasp" else fmt, channel=channel)
        return result if unit is None else result.to_unit(unit)

    @classmethod
    def from_vasp(cls, path, *, kind="auto", channel=None) -> Self:
        """Read VASP values in e/Å³ (CHGCAR/PARCHG), eV (LOCPOT) or 1 (ELFCAR)."""
        from pymatgen.io.vasp.outputs import Chgcar, Elfcar, Locpot

        readers = {"chgcar": Chgcar, "parchg": Chgcar, "locpot": Locpot, "elfcar": Elfcar}
        kind = kind.lower()
        if kind == "auto":
            name = Path(path).name.lower()
            kind = next(
                (k for k in readers if name.startswith(k)),
                "chgcar" if name.startswith("chg") else "",
            )
        if kind not in readers:
            raise ValueError("Expected a CHGCAR, CHG, PARCHG, LOCPOT or ELFCAR filename or kind.")
        source = readers[kind].from_file(str(path))
        channel, values = _vasp_channel(source.data, channel)
        cell = source.structure.lattice.matrix
        factor = 1.0
        if kind == "locpot":
            unit, original, quantity = "eV", "eV", "local_potential"
        elif kind == "elfcar":
            unit, original, quantity = "1", "1", "elf"
        else:
            # The raw grid mean already equals the integrated electron count.
            unit, original, quantity = "e/A^3", "e/cell", "electron_density"
            factor = 1.0 / abs(np.linalg.det(cell))
        return cls(
            values * factor,
            cell / np.array(values.shape)[:, None],
            np.zeros(3),
            (True,) * 3,
            unit,
            quantity,
            source.structure,
            kind,
            original,
            float(factor),
            channel,
        )

    @classmethod
    def from_cube(cls, path, *, length_unit="auto", unit=None, quantity=None, dataset=0) -> Self:
        """Convert coordinates to Å. The optional unit describes unscaled field values."""
        path = Path(path)
        opener = gzip.open if path.suffix.lower() == ".gz" else open
        with opener(path, "rt", encoding="utf-8") as stream:
            values, origin, steps, structure, comments = _read_cube(stream, length_unit, dataset)
        return cls(
            values,
            steps,
            origin,
            (False,) * 3,
            unit or "raw",
            quantity or "unknown",
            structure,
            "cube",
            unit or "raw",
            comments=comments,
        )

    @property
    def values(self):
        return self._values.view()

    @property
    def shape(self):
        return self._values.shape

    @property
    def origin(self):
        return self._origin.view()

    @property
    def spacing(self):
        return self._spacing.view()

    @property
    def cell(self):
        return _frozen(self._spacing * np.array(self.shape)[:, None])

    @property
    def structure(self):
        return deepcopy(self._structure)

    def _compatible(self, other):
        if not isinstance(other, Volume):
            raise TypeError("Expected another Volume.")
        for name in ("shape", "pbc", "unit"):
            if getattr(self, name) != getattr(other, name):
                raise ValueError(f"Volume {name} mismatch.")
        for name in ("spacing", "origin"):
            if not np.allclose(getattr(self, name), getattr(other, name), atol=1e-5, rtol=0):
                raise ValueError(f"Volume {name} mismatch.")
        return other._values

    def __add__(self, other):
        return replace(self, _values=self._values + self._compatible(other))

    def __sub__(self, other):
        return replace(self, _values=self._values - self._compatible(other))

    def __neg__(self):
        return self * -1

    def __mul__(self, scalar):
        if not isinstance(scalar, Real) or not math.isfinite(scalar):
            raise ValueError("Expected a finite scalar.")
        return replace(self, _values=self._values * float(scalar))

    __rmul__ = __mul__

    def __truediv__(self, scalar):
        if not isinstance(scalar, Real) or not math.isfinite(scalar) or scalar == 0:
            raise ValueError("Expected a non-zero finite scalar.")
        return self * (1.0 / scalar)

    def to_unit(self, target_unit: str) -> Self:
        """Convert field values only. Coordinates and voxel volumes remain in Å and Å³."""
        if target_unit == self.unit:
            return self
        if (
            self.unit not in _UNITS
            or target_unit not in _UNITS
            or _UNITS[self.unit][0] != _UNITS[target_unit][0]
        ):
            raise ValueError(f"Cannot convert {self.unit} to {target_unit}.")
        factor = _UNITS[self.unit][1] / _UNITS[target_unit][1]
        return replace(
            self,
            _values=self._values * factor,
            unit=target_unit,
            conversion_factor=self.conversion_factor * factor,
        )

    def integral(self) -> float:
        return float(self._values.sum() * abs(np.linalg.det(self._spacing)))

    def sample(self, points: ArrayLike) -> np.ndarray:
        """Trilinear interpolation in Cartesian Å. Open axes return NaN outside sample centers."""
        points = np.asarray(points)
        if points.shape[-1:] != (3,):
            raise ValueError("Expected points of shape (..., 3).")
        pts = _array(points, points.shape, "points")
        inv = np.linalg.inv(self._spacing)
        coords = (pts - self._origin) @ inv
        return self._interpolate(coords, tolerance=self._boundary_tolerance(inv))

    def _boundary_tolerance(self, inv, *, local=False):
        # Roundoff in Cartesian coordinates is amplified by the inverse voxel
        # matrix. Bound it in voxel units, never including a neighboring sample.
        magnitude = np.array(self.shape) @ abs(self._spacing)
        if not local:
            magnitude += abs(self._origin)
        return np.clip(4 * np.finfo(float).eps * (magnitude @ abs(inv)), 1e-12, 0.5)

    def _interpolate(self, coords, *, tolerance=1e-12):
        shape = np.array(self.shape)
        periodic = np.array(self.pbc)
        outside = (~periodic & ((coords < -tolerance) | (coords > shape - 1 + tolerance))).any(
            axis=-1
        )
        coords = np.where(periodic, coords % shape, np.clip(coords, 0, shape - 1))
        base = np.floor(coords).astype(np.intp)
        weights = coords - base
        i, j, k = np.moveaxis(base % shape, -1, 0)
        a, b, c = np.moveaxis((base + 1) % shape, -1, 0)
        x, y, z = np.moveaxis(weights, -1, 0)
        f = self._values
        # Combine per-axis active flags with boolean & so tiny weights (e.g. d * 0.5 * 0.5)
        # never underflow to False while zero-weight corners stay excluded from subnormal scaling.
        x0, x1 = x < 1.0, x > 0.0
        y0, y1 = y < 1.0, y > 0.0
        z0, z1 = z < 1.0, z > 0.0
        corners = (
            (f[i, j, k], x0 & y0 & z0),
            (f[i, j, c], x0 & y0 & z1),
            (f[i, b, k], x0 & y1 & z0),
            (f[i, b, c], x0 & y1 & z1),
            (f[a, j, k], x1 & y0 & z0),
            (f[a, j, c], x1 & y0 & z1),
            (f[a, b, k], x1 & y1 & z0),
            (f[a, b, c], x1 & y1 & z1),
        )
        active = [np.where(mask, v, 0.0) for v, mask in corners]
        scale = np.where(np.maximum.reduce([np.abs(v) for v in active]) < 1e-290, 2.0**64, 1.0)
        f000, f001, f010, f011, f100, f101, f110, f111 = (v * scale for v in active)

        def lerp(u, v, t):
            return np.where(
                t == 0.0, u, np.where(t == 1.0, v, np.where(u == v, u, (1.0 - t) * u + t * v))
            )

        c00 = lerp(f000, f001, z)
        c01 = lerp(f010, f011, z)
        c10 = lerp(f100, f101, z)
        c11 = lerp(f110, f111, z)
        lo = lerp(c00, c01, y)
        hi = lerp(c10, c11, y)
        return np.where(outside, np.nan, lerp(lo, hi, x) / scale)
