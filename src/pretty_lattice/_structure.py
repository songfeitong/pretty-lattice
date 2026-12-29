"""Copied source coordinates, display images, and automatic connectivity."""

from __future__ import annotations

import math
import warnings
from collections.abc import Mapping
from dataclasses import dataclass
from itertools import product
from pathlib import Path

import numpy as np

from .geometry import _array
from .render_document import MAX_CYLINDERS


def _frozen(a):
    return np.frombuffer(a.tobytes(), dtype=a.dtype).reshape(a.shape)


@dataclass(frozen=True)
class StructureSnapshot:
    positions: np.ndarray
    elements: tuple[str, ...]
    species: tuple[str, ...]
    cell: np.ndarray | None
    pbc: tuple[bool, bool, bool]
    source_index: np.ndarray

    @classmethod
    def create(cls, positions, elements, cell, pbc, wrap=False, *, species=None):
        positions = _array(positions, (len(positions), 3), "positions")
        symbols = tuple(elements) if elements is not None else ("",) * len(positions)
        if len(symbols) != len(positions) or not all(isinstance(x, str) for x in symbols):
            raise ValueError("Expected one element symbol per position.")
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
            symbols,
            symbols if species is None else tuple(species),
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
            occupancy = (getattr(source, "info", None) or {}).get("occupancy", {})
            if not isinstance(occupancy, Mapping) or any(
                not isinstance(site, Mapping) or len(site) != 1 or next(iter(site.values())) != 1
                for site in occupancy.values()
            ):
                raise ValueError("Resolve disordered site occupancies before building the scene.")
            return cls.create(
                source.get_positions(),
                source.get_chemical_symbols(),
                source.get_cell(),
                source.get_pbc(),
                wrap,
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
        if not source.is_ordered:
            raise ValueError("Resolve disordered site occupancies before building the scene.")
        cell, pbc = (
            (source.lattice.matrix, source.pbc)
            if isinstance(source, Structure)
            else (None, (False,) * 3)
        )
        return cls.create(
            source.cart_coords,
            [s.specie.symbol for s in source],
            cell,
            pbc,
            wrap,
            species=tuple(str(s.specie) for s in source),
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
        if algorithm is None or (algorithm == "auto" and not any(self.pbc)):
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
