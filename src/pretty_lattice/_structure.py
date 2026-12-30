"""Copied source coordinates, display images, and automatic connectivity."""

from __future__ import annotations

import math
import warnings
from collections.abc import Mapping
from dataclasses import dataclass
from itertools import product
from numbers import Integral, Real
from pathlib import Path

import numpy as np

from .geometry import _array
from .render_document import MAX_CYLINDERS


def _frozen(a):
    return np.frombuffer(a.tobytes(), dtype=a.dtype).reshape(a.shape)


@dataclass(frozen=True)
class _Site:
    element: str
    species: str
    composition: Mapping[str, float]
    occupancy: float


class _Composition(Mapping[str, float]):
    __slots__ = ("_items",)

    def __init__(self, items: Mapping[str, float] | tuple[tuple[str, float], ...]):
        self._items = dict(items)

    def __getitem__(self, key: str) -> float:
        return self._items[key]

    def __iter__(self):
        return iter(self._items)

    def __len__(self) -> int:
        return len(self._items)

    def __repr__(self) -> str:
        return repr(self._items)

    def __reduce__(self):
        return (_Composition, (tuple(self._items.items()),))


def _site(composition: Mapping) -> _Site:
    if not isinstance(composition, Mapping) or not composition:
        raise ValueError("Expected a non-empty site occupancy mapping.")
    amounts = {}
    candidates = []
    for species, value in composition.items():
        if isinstance(value, bool) or not isinstance(value, Real) or not 0 < value <= 1 + 1e-6:
            raise ValueError("Site occupancies must be finite positive numbers at most 1.")
        name = str(species)
        symbol = species if isinstance(species, str) else species.symbol
        amounts[name] = float(value)
        candidates.append((-float(value), symbol, name))
    total = math.fsum(amounts.values())
    if total > 1 + 1e-6:
        raise ValueError("Total site occupancy exceeds 1.")
    _, symbol, name = min(candidates)
    return _Site(symbol, name, _Composition(amounts), total)


def _ase_sites(source, symbols):
    info = getattr(source, "info", None) or {}
    if "occupancy" not in info:
        return None
    from pymatgen.core import Element

    occupancy = info["occupancy"]
    if not isinstance(occupancy, Mapping):
        raise ValueError("Expected an ASE occupancy mapping.")
    # Symmetry expansion can repeat a kind, and CIF readers can retain unused kinds.
    arrays = getattr(source, "arrays", {})
    if "spacegroup_kinds" in arrays:
        kinds = _array(
            arrays["spacegroup_kinds"], (len(symbols),), "spacegroup_kinds", integer=True
        )
    else:
        kinds = range(len(symbols))
    by_kind = {}
    for key, composition in occupancy.items():
        if isinstance(key, str) and key.isdecimal():
            key = int(key)
        if isinstance(key, bool) or not isinstance(key, Integral) or key < 0 or key in by_kind:
            raise ValueError("Invalid or duplicate ASE occupancy kind.")
        if "spacegroup_kinds" not in arrays and key >= len(symbols):
            raise ValueError("ASE occupancy site index out of bounds.")
        if not isinstance(composition, Mapping) or any(
            not isinstance(s, str) or not Element.is_valid_symbol(s) for s in composition
        ):
            raise ValueError("Expected ASE occupancy keyed by element symbol.")
        by_kind[key] = _site(composition)
    sites = []
    for symbol, kind in zip(symbols, kinds, strict=True):
        site = by_kind.get(kind)
        if site is None or symbol not in site.composition:
            raise ValueError(f"Inconsistent ASE occupancy for {symbol} at kind {kind}.")
        sites.append(site)
    return sites


@dataclass(frozen=True)
class StructureSnapshot:
    positions: np.ndarray
    elements: tuple[str, ...]
    species: tuple[str, ...]
    occupancies: np.ndarray
    compositions: tuple[Mapping[str, float], ...]
    cell: np.ndarray | None
    pbc: tuple[bool, bool, bool]
    source_index: np.ndarray

    @classmethod
    def create(cls, positions, elements, cell, pbc, wrap=False, *, sites=None):
        positions = _array(positions, (len(positions), 3), "positions")
        if sites is None:
            symbols = tuple(elements) if elements is not None else ("",) * len(positions)
            if len(symbols) != len(positions) or not all(isinstance(x, str) for x in symbols):
                raise ValueError("Expected one element symbol per position.")
            ordered = {s: _Site(s, s, _Composition({s: 1.0}), 1.0) for s in set(symbols)}
            sites = [ordered[s] for s in symbols]
        if len(sites) != len(positions):
            raise ValueError("Expected one site per position.")
        flags = np.asarray(pbc)
        if flags.shape != (3,) or flags.dtype.kind != "b":
            raise ValueError("pbc must be three booleans.")
        if cell is not None:
            cell = _frozen(_array(cell, (3, 3), "cell"))
        if flags.any():
            if cell is None or np.linalg.matrix_rank(cell[flags]) != flags.sum():
                raise ValueError("Periodic axes require independent cell vectors.")
            if wrap:
                fractional = positions @ np.linalg.pinv(cell)
                positions = positions - np.floor(fractional[:, flags] + 1e-12) @ cell[flags]
        return cls(
            _frozen(positions),
            tuple(s.element for s in sites),
            tuple(s.species for s in sites),
            _frozen(np.array([s.occupancy for s in sites], dtype=np.float64)),
            tuple(s.composition for s in sites),
            cell,
            tuple(flags.tolist()),
            _frozen(np.arange(len(positions), dtype=np.int64)),
        )

    @classmethod
    def read(cls, source, wrap):
        if all(
            callable(getattr(source, name, None))
            for name in ("get_positions", "get_chemical_symbols", "get_cell", "get_pbc")
        ):
            symbols = source.get_chemical_symbols()
            return cls.create(
                source.get_positions(),
                symbols,
                source.get_cell(),
                source.get_pbc(),
                wrap,
                sites=_ase_sites(source, symbols),
            )
        from pymatgen.core import Molecule, Structure

        if isinstance(source, (str, Path)):
            from .structures.readers import read_structure

            if Path(source).suffix.lower() in {".xyz", ".mol", ".sdf", ".pdb"}:
                source = Molecule.from_file(source)
            else:
                source = read_structure(source)
        if not isinstance(source, (Structure, Molecule)):
            raise TypeError("Expected a structure path, pymatgen Structure/Molecule or ASE Atoms.")
        cell, pbc = (
            (source.lattice.matrix, source.pbc)
            if isinstance(source, Structure)
            else (None, (False,) * 3)
        )
        return cls.create(
            source.cart_coords,
            None,
            cell,
            pbc,
            wrap,
            sites=[_site(s.species) for s in source],
        )

    def tiles(self, repeat):
        counts = _array(repeat, (3,), "repeat", integer=True)
        if (counts < 1).any() or (counts[~np.array(self.pbc)] != 1).any():
            raise ValueError("repeat must be positive and 1 on non-periodic axes.")
        if math.prod(counts.tolist()) * max(len(self.positions), 1) > 100_000:
            raise ValueError("Display repetition exceeds 100000 atoms.")
        return np.array(list(product(*(range(n) for n in counts))), dtype=np.int64)

    def bonds(self, tiles, algorithm):
        """Return unique undirected pairs of displayed atom indices."""
        if algorithm is None:
            return []
        if np.any(self.occupancies != 1.0) or any(len(c) != 1 for c in self.compositions):
            raise ValueError(
                "Automatic bonding is undefined for disordered sites. "
                "Use bonding=None to display all sites, or supply an ordered structure."
            )
        if algorithm == "auto" and not any(self.pbc):
            return []
        from pymatgen.core import Lattice, Structure

        from .structures.neighbors import base_neighbor_records_by_site
        from .structures.schema import default_bond_algorithm_for_atom_count
        from .structures.warning_policy import suppress_third_party_structure_warnings

        n = len(self.positions)
        if algorithm == "auto":
            algorithm = (
                default_bond_algorithm_for_atom_count(n) if all(self.pbc) else "minimum-distance"
            )
        if not all(self.pbc) and algorithm == "crystal-nn":
            warnings.warn(
                "CrystalNN requires 3D periodicity. Using minimum-distance bonding.", stacklevel=3
            )
            algorithm = "minimum-distance"
        cell = self.cell
        if cell is None or np.linalg.matrix_rank(cell) < 3:
            # Complete missing vacuum directions for the neighbor search only.
            flags = np.array(self.pbc)
            cell = np.zeros((3, 3)) if cell is None else cell.copy()
            cell[~flags] = np.linalg.svd(cell[flags])[2][sum(flags) :] * 10
        structure = Structure(
            Lattice(cell, pbc=self.pbc),
            self.species,
            self.positions,
            coords_are_cartesian=True,
            to_unit_cell=False,
        )
        with suppress_third_party_structure_warnings():
            records = base_neighbor_records_by_site(structure=structure, bond_algorithm=algorithm)
        offsets = {tuple(tile): k * n for k, tile in enumerate(tiles)}
        shape = (tiles[-1] + 1).tolist()
        pairs = set()
        for i, neighbors in enumerate(records):
            for neighbor in neighbors:
                # Only expand translations with both endpoints inside the displayed box.
                dx, dy, dz = neighbor.image
                ranges = [
                    range(max(0, -d), size - max(0, d))
                    for size, d in zip(shape, neighbor.image, strict=True)
                ]
                if not all(ranges):
                    continue
                for x, y, z in product(*ranges):
                    a = offsets[x, y, z] + i
                    b = offsets[x + dx, y + dy, z + dz] + neighbor.site_index
                    if a != b:
                        pairs.add((min(a, b), max(a, b)))
                        if len(pairs) > MAX_CYLINDERS:
                            raise ValueError(
                                f"Repeated bonds exceed the {MAX_CYLINDERS:,} cylinder budget."
                            )
        return sorted(pairs)
