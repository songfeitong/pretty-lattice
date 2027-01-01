import inspect
import subprocess
import sys
from collections.abc import Mapping
from pathlib import Path

import numpy as np
import pytest
from numpy.testing import assert_allclose, assert_array_equal
from pymatgen.core import Lattice, Molecule, Structure

import pretty_lattice as pl
from pretty_lattice import render_client, render_engine
from pretty_lattice.palettes import element_color, element_radius, load_palette, load_radii
from pretty_lattice.render_protocol import RenderedFigure, RenderMeta, RenderResult
from pretty_lattice.server.render_session import RenderSession, SessionState
from pretty_lattice.structures import neighbors
from pretty_lattice.structures.preview_limits import PreviewLimitExceeded

CIF = Path(__file__).parent / "fixtures/structures/SrTiO3.cif"
CELL = np.array([[3.0, 0, 0], [-1.0, 4, 0], [0.5, 0, 5]])
XYZ = np.array([[0.0, 0.5, 0.1], [1.0, 2.0, 0.5]])


class Atoms:
    def __init__(self, xyz, symbols, cell, pbc):
        self.xyz, self.symbols, self.cell, self.pbc = xyz, symbols, cell, pbc

    def get_positions(self):
        return self.xyz

    def get_chemical_symbols(self):
        return self.symbols

    def get_cell(self):
        return self.cell

    def get_pbc(self):
        return np.array(self.pbc)


def test_light_imports():
    subprocess.run(
        [
            sys.executable,
            "-c",
            """
import sys
import pretty_lattice as pl
assert not hasattr(pl,"Structure")
assert not {"pydantic","numpy","scipy","pymatgen","PIL"} & sys.modules.keys()
pl.Scene()
assert not {"scipy","pymatgen","PIL","ase","fastapi"} & sys.modules.keys()
""",
        ],
        check=True,
    )


def test_shared_styles():
    for name, size, oxygen in [
        ("vesta", 97, "#ff0300"),
        ("vesta-soft", 97, "#e15949"),
        ("jmol", 111, "#ff0d0d"),
        ("jmol-soft", 111, "#e15a4b"),
    ]:
        assert len(load_palette(name)) == size and element_color("O", name) == oxygen
    assert len(load_radii()) == 97 and element_radius("H", "vdw") == 1.2
    assert element_color("Og", fallback_color="#abcdef") == "#abcdef"
    assert element_radius("Og", fallback_radius=1) == 1
    for function in (element_color, element_radius):
        with pytest.raises(KeyError, match="Og"):
            function("Og")
    with pytest.raises(ValueError):
        load_palette("missing")
    with pytest.raises(ValueError):
        element_radius("Au", "missing")
    with pytest.raises(TypeError):
        load_palette()["Au"] = "#ffffff"


def test_cluster_copies_and_views():
    positions = XYZ.copy()
    symbols = ["Au", "Au"]
    fake = Atoms(positions, symbols, np.zeros((3, 3)), [False] * 3)
    cluster = pl.Scene.from_structure(fake)
    mol = pl.Scene.from_structure(Molecule(symbols, positions))
    scene = pl.Scene.from_arrays(positions, symbols, radii=[0.5, 0.6], opacity=0.8, edges=[[0, 1]])
    positions[:] = 0
    symbols[0] = "Ag"
    for s in (scene, cluster, mol):
        assert_array_equal(s.atoms.positions, XYZ)
        assert list(s.atoms.elements) == ["Au", "Au"]
        assert s.atoms.positions.dtype == np.float64
        assert not any(s.pbc)
        assert s.compile().spheres[0].color == element_color("Au")
        with pytest.raises(ValueError):
            s.edges(0, 1, image=[0, 1, 0])
    assert len(cluster.bonds) == len(mol.bonds) == 0
    assert mol.cell is None
    assert_array_equal(scene.atoms.radii, [0.5, 0.6])
    scene.bonds.where(element="Au").style(color="#123456", radius=0.2, opacity=0.3)
    bond = scene.compile().cylinders[0]
    assert bond.startColor == bond.endColor == "#123456"
    assert bond.opacity == 0.3 and bond.radius == 0.2
    scene.bonds.hide()
    assert not scene.compile().cylinders
    scene.bonds.where(mask=[True]).show()
    assert scene.compile().cylinders == [bond]
    scene.atoms.where(mask=[True, False]).hide()
    assert len(scene.compile().spheres) == 1 and not scene.compile().cylinders


@pytest.mark.parametrize("vacuum", [0.0, 10.0])
def test_partial_pbc(vacuum):
    atoms = Atoms(
        [[0, 0, 0.1], [0, 0, 9.9]], ["C", "C"], np.diag([2.0, 2.0, vacuum]), [True, True, False]
    )
    scene = pl.Scene.from_structure(atoms, repeat=(2, 2, 1), bonding="minimum-distance")
    assert len(scene.atoms) == 8 and len(scene.bonds) == 8
    for bond in scene.compile().cylinders:
        assert bond.start[2] == bond.end[2]
        assert np.linalg.norm(np.subtract(bond.start, bond.end)) == pytest.approx(2)
    with pytest.raises(ValueError, match="non-periodic"):
        scene.edges(0, 1, [0, 0, 1])
    with pytest.raises(ValueError, match="non-periodic"):
        pl.Scene.from_structure(atoms, repeat=(1, 1, 2))
    with pytest.raises(ValueError):
        scene.cell[0, 0] = 9


def test_unwrapped_ring_and_disorder():
    frac = np.array([[0.8, 0, 0.5], [1.1, 0.15, 0.5], [1.3, 0, 0.5], [0.9, -0.2, 0.5]])
    ring = Structure(CELL, ["Si", "O", "Si", "O"], frac)
    scene = pl.Scene.from_structure(ring, bonding=None)
    assert_allclose(scene.atoms.positions, frac @ CELL)
    wrapped = pl.Scene.from_structure(ring, bonding=None, wrap=True)
    assert_allclose(wrapped.atoms.positions, (frac % 1) @ CELL, atol=1e-12)
    with pytest.raises(ValueError, match="disordered"):
        pl.Scene.from_structure(Structure(CELL, [{"Si": 0.4, "C": 0.6}], [[0, 0, 0]]))


def test_ase_occupancy():
    atoms = Atoms(XYZ, ["C", "Si"], CELL, [True] * 3)
    atoms.info = {"occupancy": {"0": {"C": 1.0}, "1": {"Si": 1.0}}}
    assert len(pl.Scene.from_structure(atoms, bonding=None).atoms) == 2
    for site in ({"C": 0.6, "O": 0.4}, {"C": 0.6}):
        atoms.info["occupancy"]["0"] = site
        scene = pl.Scene.from_structure(atoms, bonding=None)
        assert scene.atoms.compositions[0] == site
        assert scene.atoms.occupancies[0] == sum(site.values())
        with pytest.raises(ValueError, match="disordered"):
            pl.Scene.from_structure(atoms)


def test_disordered_site_metadata_repetition_selection_and_oxidation():
    source = Structure(
        CELL,
        [{"Fe3+": 0.4, "Fe2+": 0.4}, {"Na+": 0.5, "K+": 0.5}, "O2-"],
        [[0, 0, 0], [0.5, 0.5, 0.5], [0.25, 0.25, 0.25]],
    )
    scene = pl.Scene.from_structure(source, repeat=(2, 1, 1), bonding=None)
    source.replace(0, "Li")
    atoms = scene.atoms
    assert_array_equal(atoms.elements, ["Fe", "K", "O"] * 2)
    assert_array_equal(atoms.species, ["Fe2+", "K+", "O2-"] * 2)
    assert_array_equal(atoms.occupancies, [0.8, 1.0, 1.0] * 2)
    assert atoms.occupancies.dtype == np.float64
    assert len(scene.bonds) == 0 and len(scene.compile().spheres) == 6
    assert scene.compile().spheres[1].color == element_color("K")
    selected = atoms.where(element="Fe")
    assert_array_equal(selected.source_indices, [0, 0])
    assert_array_equal(selected.species, ["Fe2+", "Fe2+"])
    assert_array_equal(selected.occupancies, [0.8, 0.8])
    a, b = selected.compositions
    assert a is b and isinstance(a, Mapping)
    assert a == {"Fe3+": 0.4, "Fe2+": 0.4}
    with pytest.raises(TypeError):
        a["Fe2+"] = 1
    for data in (atoms.occupancies, atoms.species, selected.occupancies):
        with pytest.raises(ValueError):
            data[0] = data[1]
        with pytest.raises(ValueError):
            data.flags.writeable = True


@pytest.mark.parametrize("algorithm", ["auto", "minimum-distance", "cut-off-dict", "crystal-nn"])
def test_disordered_molecule_and_structure_require_explicit_no_bonding(algorithm):
    sites = [{"C": 0.2, "O": 0.6}, {"Si": 0.7}]
    for source in (
        Molecule(sites, XYZ, charge_spin_check=False),
        Structure(CELL, sites, XYZ),
    ):
        scene = pl.Scene.from_structure(source, bonding=None)
        assert_array_equal(scene.atoms.elements, ["O", "Si"])
        assert_array_equal(scene.atoms.occupancies, [0.8, 0.7])
        assert len(scene.bonds) == 0
        with pytest.raises(ValueError, match="disordered sites.*bonding=None"):
            pl.Scene.from_structure(source, bonding=algorithm)


def test_ordered_occupancy_metadata():
    for scene in (
        pl.Scene.from_arrays(XYZ, ["C", "Si"]),
        pl.Scene.from_structure(Molecule(["C", "Si"], XYZ)),
        pl.Scene.from_structure(Atoms(XYZ, ["C", "Si"], CELL, [False] * 3)),
    ):
        assert_array_equal(scene.atoms.species, ["C", "Si"])
        assert_array_equal(scene.atoms.occupancies, [1, 1])
        assert scene.atoms.compositions == ({"C": 1.0}, {"Si": 1.0})
    assert_array_equal(pl.Scene.from_arrays(XYZ).atoms.occupancies, [1, 1])


def test_empty_pymatgen_occupancy():
    source = Structure(CELL, [{}], XYZ[:1])
    with pytest.raises(ValueError, match="occupancy"):
        pl.Scene.from_structure(source, bonding=None)


def test_ase_occupancy_roundoff_is_not_normalized():
    atoms = Atoms(XYZ[:1], ["C"], CELL, [False] * 3)
    values = {"C": 0.7, "O": 0.3000005}
    atoms.info = {"occupancy": {0: values}}
    view = pl.Scene.from_structure(atoms, bonding=None).atoms
    assert view.compositions == (values,)
    assert view.occupancies[0] == sum(values.values()) > 1


def test_ase_symmetry_kinds_and_mixed_keys():
    atoms = Atoms([*XYZ, [0, 0, 0]], ["Si", "O", "Si"], CELL, [True] * 3)
    atoms.info = {"occupancy": {"7": {"Si": 0.5, "C": 0.5}, 3: {"O": 0.6}}}
    atoms.arrays = {"spacegroup_kinds": np.array([7, 3, 7])}
    scene = pl.Scene.from_structure(atoms, bonding=None, repeat=(1, 2, 1))
    atoms.info["occupancy"]["7"]["C"] = 0
    assert_array_equal(scene.atoms.species, ["C", "O", "C"] * 2)
    assert_array_equal(scene.atoms.occupancies, [1.0, 0.6, 1.0] * 2)
    selected = scene.atoms.where(mask=[True, False, True])
    assert selected.compositions == ({"Si": 0.5, "C": 0.5},) * 4
    assert all(site is selected.compositions[0] for site in selected.compositions)


@pytest.mark.parametrize(
    "occupancy",
    [
        None,
        [],
        {},
        {"1": {"C": 1}},
        {0: {"C": 1}, 1: {"C": 1}},
        {"0": None},
        {"0": {}},
        {"0": {"Xx": 1}},
        {"0": {"Si": 1}},
        {0: {"C": 1}, "0": {"C": 1}},
        {"bad": {"C": 1}},
        {"0": {"C": 0.6, "O": 0.400002}},
        *[{"0": {"C": v}} for v in (0, -1, np.nan, np.inf, True, "1", None)],
    ],
)
def test_invalid_ase_occupancy(occupancy):
    atoms = Atoms(XYZ[:1], ["C"], CELL, [False] * 3)
    atoms.info = {"occupancy": occupancy}
    with pytest.raises(ValueError, match="occupanc"):
        pl.Scene.from_structure(atoms, bonding=None)


@pytest.mark.parametrize("kinds", [[5], [0, 0], [0.0], [-1], [False]])
def test_invalid_ase_kinds_never_fall_back_to_index(kinds):
    atoms = Atoms(XYZ[:1], ["C"], CELL, [False] * 3)
    atoms.arrays = {"spacegroup_kinds": kinds}
    atoms.info = {"occupancy": {"0": {"C": 1.0}}}
    with pytest.raises(ValueError, match="occupancy|spacegroup_kinds"):
        pl.Scene.from_structure(atoms, bonding=None)


def test_crystal_nn_preserves_oxidation_states_and_element_styles():
    salt = Structure(Lattice.cubic(4), ["Na+", "Cl-"], [[0, 0, 0], [0.5, 0.5, 0.5]])
    unit = pl.Scene.from_structure(salt, bonding="crystal-nn")
    assert_array_equal(unit.bonds.pairs, [[0, 1]])
    scene = pl.Scene.from_structure(salt, repeat=(2, 2, 2), bonding="crystal-nn")
    sodium = scene.atoms.where(element="Na")
    assert len(sodium) == 8 and all(sodium.colors == element_color("Na"))
    center = np.flatnonzero((scene.atoms.positions == [4, 4, 4]).all(axis=1)).item()
    assert np.count_nonzero(scene.bonds.pairs == center) == 8
    assert len(scene.bonds) == 27


def test_dense_slab_rejected_before_neighbor_analysis(monkeypatch):
    atoms = Atoms([[0, 0, 0]], ["C"], np.diag([0.01, 0.01, 10]), [True, True, False])
    monkeypatch.setattr(neighbors, "neighbor_records_for_site", lambda **kw: pytest.fail())
    with pytest.raises(PreviewLimitExceeded, match="neighbor search"):
        pl.Scene.from_structure(atoms)


def test_repeated_bonds_count_unique_display_pairs(monkeypatch):
    from pretty_lattice import _structure

    lattice = Structure(Lattice.cubic(4), ["C"], [[0, 0, 0]])
    monkeypatch.setattr(_structure, "MAX_CYLINDERS", 4)
    scene = pl.Scene.from_structure(lattice, repeat=(2, 2, 1), bonding="minimum-distance")
    assert len(scene.bonds) == 4
    with pytest.raises(ValueError, match="cylinder budget"):
        pl.Scene.from_structure(lattice, repeat=(2, 2, 2), bonding="minimum-distance")


@pytest.mark.parametrize(
    "algorithm", ["auto", "cut-off-dict", "minimum-distance", "crystal-nn", None]
)
def test_repeat_provenance_and_styles(algorithm):
    scene = pl.Scene.from_structure(CIF, repeat=(2, 2, 1), bonding=algorithm)
    atoms = scene.atoms
    assert len(atoms) == 20
    assert bool(len(scene.bonds)) == (algorithm is not None)
    assert_array_equal(atoms.source_indices, np.tile(np.arange(5), 4))
    assert len(np.unique(atoms.images, axis=0)) == 4
    assert_allclose(
        atoms.positions, atoms.positions[atoms.source_indices] + atoms.images @ scene.cell
    )
    scalars = np.linspace(0.2, 0.8, 5)
    rgba = np.column_stack((scalars, np.ones(5), np.zeros(5), scalars))
    atoms.style(radius=scalars, color=rgba, opacity=0.5)
    assert_allclose(atoms.radii, scalars[atoms.source_indices])
    assert_allclose(atoms.opacity, scalars[atoms.source_indices] * 0.5)
    assert atoms.colors[0] == "#33ff00"
    selected = atoms.where(element="O", mask=atoms.images[:, 0] == 1)
    assert len(selected) == 6
    selected.set(color="#000000", radius=0.7, opacity=1)
    assert sum(s.color == "#000000" for s in scene.compile().spheres) == 6
    with pytest.raises(ValueError):
        atoms.style(radius=[1, 2])
    with pytest.raises(ValueError):
        atoms.style(color=np.full((20, 4), 1.1))


def test_edge_inputs_are_copied():
    pairs = np.array([[0, 1]], dtype=np.int64)
    shift = np.array([[1, 0, 0]], dtype=np.int64)
    scene = pl.Scene.from_arrays(XYZ, cell=CELL, pbc=(True,) * 3, edges=pairs)
    edges = scene.edges(pairs[:, 0], pairs[:, 1], shift)
    pairs[:] = 999
    shift[:] = 999
    assert_array_equal(edges.src, [0])
    assert_array_equal(edges.dst, [1])
    assert_array_equal(edges.image, [[1, 0, 0]])
    scene.cylinders.between(edges)
    bond, explicit = scene.compile().cylinders
    assert_allclose(bond.start, XYZ[0])
    assert_allclose(bond.end, XYZ[1])
    assert_allclose(explicit.end, XYZ[1] + CELL[0])


@pytest.mark.parametrize("opacity, start", [(0, 0), (0.0001, 0), (0.00011, 0.4)])
def test_clearance_matches_visible_opacity(opacity, start):
    scene = pl.Scene.from_arrays([[0, 0, 0], [2, 0, 0]], opacity=[opacity, 0])
    scene.arrows.between(scene.edges(0, 1), clearance="atoms")
    arrow = scene.compile().arrows[0]
    assert arrow.start == [start, 0, 0] and arrow.end == [2, 0, 0]


def test_int8_colors():
    scene = pl.Scene.from_arrays(XYZ, colors=np.array([1, 0, 0], dtype=np.int8))
    assert list(scene.atoms.colors) == ["#ff0000", "#ff0000"]
    scene.atoms.set(color=np.array([[0, 1, 0, 0], [0, 0, 1, 1]], dtype=np.int8))
    assert list(scene.atoms.colors) == ["#00ff00", "#0000ff"]
    assert_array_equal(scene.atoms.opacity, [0, 1])


def test_directed_periodic_edges():
    scene = pl.Scene.from_arrays(XYZ, cell=CELL, pbc=(True, True, True), radii=[0.2, 0.4])
    src, dst = np.array([1, 0, 0, 0]), np.array([0, 0, 1, 1])
    shift = np.array([[-1, 0, 0], [0, 1, 0], [1, 0, 0], [1, 0, 0]])
    edges = scene.edges(src, dst, shift)
    assert_array_equal(edges.source_edge_index, np.arange(4))
    assert_allclose(edges.starts, XYZ[src])
    assert_allclose(edges.ends, XYZ[dst] + shift @ CELL)
    assert_allclose((edges.ends - edges.starts)[0], -(edges.ends - edges.starts)[2])
    weights = [0.08, 0.03, 0.05, 0.04]
    scene.arrows.between(edges, radius=weights, clearance="atoms", head_radius=0.2, head_length=0.4)
    scene.cylinders.between(edges, radius=weights, start_color="#000000", end_color="#ffffff")
    doc = scene.compile()
    assert [a.shaftRadius for a in doc.arrows] == weights
    assert [c.radius for c in doc.cylinders] == weights
    for i, a in enumerate(doc.arrows):
        assert np.linalg.norm(a.start - edges.starts[i]) == pytest.approx(scene.atoms.radii[src[i]])
        assert np.linalg.norm(a.end - edges.ends[i]) == pytest.approx(scene.atoms.radii[dst[i]])
        assert_allclose(doc.cylinders[i].end, edges.ends[i])
    for primitive in (scene.arrows, scene.cylinders):
        with pytest.raises(ValueError):
            primitive.between(edges, radius=[0.05, 0.1])
        with pytest.raises(ValueError):
            primitive.between(edges, color=["#000000"])
        with pytest.raises(ValueError):
            primitive.between(edges, clearance=10)
    with pytest.raises(ValueError, match="self-loop"):
        scene.edges(0, 0)
    with pytest.raises(ValueError):
        scene.edges(-1, 0)
    with pytest.raises(ValueError):
        scene.edges(0, 1, [0.1, 0, 0])


def test_repeated_edge_provenance():
    scene = pl.Scene.from_structure(
        Structure(CELL, ["Au", "Ag"], XYZ, coords_are_cartesian=True),
        repeat=(2, 1, 1),
        bonding=None,
    )
    edges = scene.edges([1, 0], [0, 1], [[0, 1, 0], [1, 0, 0]])
    assert_array_equal(edges.source_edge_index, [0, 1, 0, 1])
    assert_allclose(edges.starts[2:], XYZ[::-1] + CELL[0])
    assert_allclose(edges.ends[2:], XYZ + CELL[0] + CELL[[1, 0]])
    scene.arrows.between(edges, radius=[0.1, 0.2])
    assert [a.shaftRadius for a in scene.compile().arrows] == [0.1, 0.2, 0.1, 0.2]


def test_explicit_primitive_signatures():
    scene = pl.Scene()
    arrow = {"radius", "head_radius", "head_length", "color", "opacity", "shading"}
    cylinder = {"radius", "color", "start_color", "end_color", "opacity", "shading", "clearance"}
    for method, keywords in [
        (scene.arrows, arrow),
        (scene.arrows.between, arrow | {"clearance"}),
        (scene.cylinders, cylinder),
        (scene.cylinders.between, cylinder),
        (scene.lines, {"width_px", "color", "opacity", "dash"}),
        (
            scene.labels,
            {"font", "offset_px", "font_size_px", "color", "opacity", "align", "valign"},
        ),
        (scene.spheres, {"color", "opacity", "radius", "shading"}),
        (scene.mesh, {"color", "opacity", "edges", "shading"}),
        (scene.polygon, {"color", "opacity", "edges", "shading"}),
    ]:
        params = inspect.signature(method).parameters
        assert all(p.kind != p.VAR_KEYWORD for p in params.values())
        for name in keywords:
            assert params[name].kind == inspect.Parameter.KEYWORD_ONLY
            assert params[name].annotation is not inspect.Parameter.empty
        if "shading" in keywords:
            assert params["shading"].default == "lit"
    assert inspect.signature(scene.arrows.between).parameters["clearance"].default == "atoms"
    assert inspect.signature(scene.cylinders.between).parameters["clearance"].default == 0.0
    assert inspect.signature(scene.labels).parameters["valign"].default == "baseline"


def test_shading_and_centered_labels():
    scene = pl.Scene.from_arrays([[0, 0, 0], [2, 0, 0]], ["Si", "O"], edges=[[0, 1]])
    scene.atoms.where(element="Si").style(shading="unlit").set(radius=0.5)
    scene.bonds.set(shading="unlit").style(opacity=0.5)
    assert list(scene.atoms.shading) == ["unlit", "lit"]
    edges = scene.edges(0, 1)
    scene.cylinders.between(edges, shading="unlit")
    scene.arrows.between(edges, shading="unlit")
    scene.spheres(XYZ, shading=["unlit", "lit"])
    scene.cylinders(XYZ, XYZ + 1, shading="unlit", clearance=0.1)
    scene.arrows(XYZ, XYZ + 1, shading="unlit")
    scene.mesh(np.eye(3), [[0, 1, 2]], shading="unlit")
    scene.polygon(np.eye(3), shading="unlit")
    scene.labels(
        scene.atoms.positions,
        scene.atoms.elements,
        align="center",
        valign=["middle", "bottom"],
    )
    doc = scene.compile()
    assert [s.shading for s in doc.spheres] == ["unlit", "lit"] * 2
    assert all(p.shading == "unlit" for p in [*doc.cylinders, *doc.arrows, *doc.meshes])
    assert doc.arrows[0].start == [0.5, 0, 0] and doc.arrows[0].end == [1.6, 0, 0]
    assert doc.cylinders[1].start == [0, 0, 0]
    assert np.linalg.norm(doc.cylinders[2].start - XYZ[0]) == pytest.approx(0.1)
    assert [label.valign for label in doc.labels] == ["middle", "bottom"]
    assert doc.labels[0].align == "center" and doc.labels[0].offsetPx == [0, 0]
    with pytest.raises(ValueError, match="shading"):
        scene.atoms.set(radius=2, shading="unlit-invalid")
    assert scene.atoms.radii[0] == 0.5
    with pytest.raises(ValueError, match="valign"):
        scene.labels(XYZ, "A", valign="center")


@pytest.mark.parametrize(
    "alias,expected",
    [
        ("white", "#ffffff"),
        ("black", "#000000"),
        ("transparent", "transparent"),
        ("#AbCDEF", "#abcdef"),
    ],
)
def test_background_aliases(alias, expected):
    scene = pl.Scene()
    scene.background = alias
    assert scene.background == scene.compile().background == expected
    assert scene.compile(background="black").background == "#000000"
    assert scene.background == expected
    with pytest.raises(ValueError, match=r"transparent.*white.*black.*#RRGGBB"):
        scene.render(background="blue")
    with pytest.raises(ValueError, match="background"):
        scene.background = "#fff"


def test_raw_geometry():
    scene = pl.Scene()
    scene.spheres(XYZ, radius=[0.1, 0.2], color=[[1, 0, 0, 0.7], [0, 1, 0, 0.8]], opacity=0.5)
    scene.cylinders(XYZ, XYZ + 1, start_color="#FF0000", end_color="#0000FF")
    scene.arrows(XYZ, XYZ + 1)
    scene.mesh(np.eye(3), [[0, 1, 2]], edges={"width_px": 2})
    scene.polygon([[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]], color="#FFFFFF")
    scene.lines(XYZ, XYZ + 1, dash=(2, 3))
    scene.labels(XYZ, ["A", "Å"], offset_px=[[1, 1], [-2, 0]], font_size_px=[12, 14])
    scene.add_unit_cell(cell=CELL)
    scene.fog = (0.25, 0.5)
    scene.lighting_scale = 2
    frame = pl.Frame.fixed(640, 400, pixels_per_angstrom=40)
    d = scene.compile(format="pdf", frame=frame, background="transparent")
    assert d.frame == frame and d.export.format == "pdf" and d.background == "transparent"
    assert d.fog.amount == 0.5 and d.lighting.intensityScale == 2
    assert d.spheres[1].color == "#00ff00" and d.spheres[1].opacity == 0.4
    assert d.cylinders[0].endColor == "#0000ff" and len(d.arrows) == 2
    assert d.meshes[0].edges.widthPx == 2 and len(d.meshes[1].triangles) == 2
    assert len(d.lines) == 14 and d.lines[1].dash.gap == 3
    assert d.labels[1].offsetPx == [-2, 0] and d.labels[1].text == "Å"
    assert scene.compile().background == "#ffffff"
    with pytest.raises(ValueError, match="planar"):
        scene.polygon([[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 1]])
    with pytest.raises(ValueError):
        scene.polygon([[0, 0, 0], [1, 0, 0], [2, 0, 0]])
    with pytest.raises(ValueError):
        scene.arrows(XYZ, XYZ + 1, head_length=5)
    assert len(scene.compile().arrows) == 2


def test_compile_isolates_nested_vectors():
    scene = pl.Scene()
    scene.spheres(XYZ)
    scene.cylinders(XYZ, XYZ + 1)
    scene.arrows(XYZ, XYZ + 1)
    scene.lines(XYZ, XYZ + 1)
    scene.labels(XYZ, ["a", "b"])
    scene.mesh(np.eye(3), [[0, 1, 2]])
    doc = scene.compile()
    original = doc.model_dump()
    doc.spheres[0].center[0] = float("nan")
    doc.cylinders[0].end[1] = 999
    doc.arrows[0].start.clear()
    doc.lines[0].end.clear()
    doc.labels[0].offsetPx.clear()
    doc.meshes[0].vertices[0][0] = 999
    doc.meshes[0].triangles.clear()
    doc.camera.target[2] = 999
    assert scene.compile().model_dump() == original


def test_scene_deepcopy_and_pickle_for_ordered_and_disordered_structures():
    import copy
    import pickle

    ordered = Structure(Lattice.cubic(4.0), ["Li", "O"], [[0, 0, 0], [0.5, 0.5, 0.5]])
    disordered = Structure(
        Lattice.cubic(4.0),
        [{"Li": 0.56}, {"Fe": 0.5, "Mn": 0.5}],
        [[0, 0, 0], [0.5, 0.5, 0.5]],
    )
    for st, bonding in [(ordered, "auto"), (disordered, None)]:
        scene = pl.Scene.from_structure(st, repeat=(2, 1, 1), bonding=bonding)
        for clone in (copy.deepcopy(scene), pickle.loads(pickle.dumps(scene))):
            assert clone.compile().model_dump() == scene.compile().model_dump()
            assert_allclose(clone.atoms.occupancies, scene.atoms.occupancies)
            assert clone.atoms.compositions == scene.atoms.compositions
            with pytest.raises(TypeError):
                clone.atoms.compositions[0]["Li"] = 1.0
            # Periodic images of the same source site share the read-only proxy.
            assert clone.atoms.compositions[0] is clone.atoms.compositions[2]


def test_camera_matrix_and_invalid_directions():
    matrix = np.eye(3)[[1, 2, 0]]
    for r, convention in [(matrix, "world_to_camera"), (matrix.T, "camera_to_world")]:
        c = pl.Camera.from_matrix(r, convention=convention, target=[1, 2, 3])
        assert_allclose(c.outward, matrix[2])
        assert_allclose(c.up, matrix[1])
        assert c.target == [1, 2, 3]
    for r in [np.eye(2), np.diag([1, 1, -1]), matrix * 2, [[1, 1, 0], [0, 1, 0], [0, 0, 1]]]:
        with pytest.raises(ValueError):
            pl.Camera.from_matrix(r)
    with pytest.raises(ValueError):
        pl.Camera.cartesian([0, 0, 1])
    with pytest.raises(ValueError):
        pl.Camera.crystal(CELL, view=[1, 0, 0], plane=[1, 0, 0])
    with pytest.raises(ValueError):
        pl.Camera.crystal(CELL, view=[1, 0, 0], up=[1, 0, 0])
    scene = pl.Scene()
    scene.camera = pl.Camera.crystal(view=[1, 0, 0])
    with pytest.raises(ValueError):
        scene.compile()


@pytest.mark.parametrize("lattice", [Lattice.monoclinic(3, 4, 6, 105), Lattice.hexagonal(3, 6)])
def test_direct_reciprocal_roll(lattice):
    cell = lattice.matrix
    scene = pl.Scene.from_arrays(XYZ, cell=cell)
    scene.camera = pl.Camera.crystal(view=[1, 0, 0])
    a = cell[0] / np.linalg.norm(cell[0])
    assert_allclose(scene.compile().camera.outward, a, atol=1e-12)
    reciprocal = pl.Camera.crystal(cell, plane=[1, 0, 0], up=[0, 0, 1])
    normal = np.linalg.inv(cell).T[0]
    normal /= np.linalg.norm(normal)
    assert_allclose(reciprocal.outward, normal, atol=1e-12)
    assert not np.allclose(normal, a)
    assert_allclose(reciprocal.up, cell[2] / np.linalg.norm(cell[2]), atol=1e-12)
    rolled = pl.Camera.crystal(cell, plane=[1, 0, 0], up=[0, 0, 1], roll_degrees=90)
    assert_allclose(rolled.up, np.cross(normal, reciprocal.up), atol=1e-12)
    assert_allclose(pl.Camera.crystal(np.eye(3), view=[0, 0, 1]).up, [0, 1, 0])


def test_geometry():
    e = np.array(pl.geometry.frame_from_edges(CELL[0], CELL[1]))
    assert_allclose(e @ e.T, np.eye(3))
    assert np.linalg.det(e) == pytest.approx(1)
    with pytest.raises(ValueError):
        pl.geometry.frame_from_edges([1, 1, 0], [2, 2, 0])
    ids = [0, 1, 0]
    shifts = [[1, 0, 0], [0, -1, 0], [-1, 2, 0]]
    points, net = pl.geometry.unwrap_path(XYZ, CELL, ids, shifts)
    assert_array_equal(net, [0, 1, 0])
    assert_allclose(points, [XYZ[0], XYZ[1] + CELL[0], XYZ[0] + CELL[0] - CELL[1]])
    assert_allclose(
        points, pl.geometry.image_positions(XYZ, CELL, ids, [[0, 0, 0], [1, 0, 0], [1, -1, 0]])
    )
    _, net = pl.geometry.unwrap_path(XYZ, CELL, ids, [[1, 0, 0], [-1, 0, 0]])
    assert_array_equal(net, [0, 0, 0])


def test_projection_math(projection):
    projection.update(
        widthPx=301,
        heightPx=201,
        target=[1, 2, 3],
        centerOffsetAngstrom=[0.5, -1],
        right=[0, 1, 0],
        up=[0, 0, 1],
        outward=[1, 0, 0],
    )
    result = pl.RenderResult(b"", "png", 301, 201, pl.RenderProjection(**projection))
    points = [[1, 2, 3], [9, 4, 5]]
    assert_allclose(result.project(points), [[145, 90], [165, 70]])
    assert_allclose(result.project(points[1], convention="canvas"), [165.5, 70.5])
    assert result.project(points[0]).shape == (2,)
    with pytest.raises(ValueError):
        result.project(points, convention="other")


def test_sdk_render_paths_and_session(monkeypatch, projection, tmp_path):
    calls = []

    def render(document, **options):
        calls.append((document, options))
        meta = RenderMeta(
            kind="document",
            fileName="out.png",
            mimeType="image/png",
            width=250,
            height=200,
            projection=projection,
            warnings=(),
            webglRenderer="test",
        )
        return RenderedFigure(RenderResult(b"rendered", meta), "gpu", document.export.format, [])

    monkeypatch.setattr(render_client, "render_document", render)
    scene = pl.Scene.from_arrays(XYZ)
    output = tmp_path / "image.pdf"
    result = scene.render(
        output, size=(250, 200), pixels_per_angstrom=10, background="black", no_daemon=True
    )
    assert calls[0][0].background == "#000000"
    assert scene.background == "#ffffff"
    assert result.path == output and output.read_bytes() == result.data == b"rendered"
    assert result.backend == "gpu" and result.webgl_renderer == "test" and result.elapsed_ms >= 0
    assert calls[0][0].frame.pixelsPerAngstrom == 10 and calls[0][1]["no_daemon"]
    assert result.format == "pdf"
    with pytest.raises(ValueError, match="PNG"):
        _ = result.image
    with pytest.raises(ValueError):
        scene.render(output, format="png")
    with pytest.raises(ValueError):
        scene.render(frame=pl.Frame.fit(250, 200), size=(250, 200))
    other = tmp_path / "other.pdf"
    other.write_bytes(b"old")
    result.save(other)
    assert other.read_bytes() == b"rendered" and result.path == other
    sessions = []

    def local(self, doc):
        sessions.append(self)
        return render(doc)

    monkeypatch.setattr(RenderSession, "render_document", local)
    with pl.Session() as session:
        for _ in range(2):
            frame = pl.Frame.fit(250, 200)
            assert session.render(scene, frame=frame).projection.widthPx == 250
    assert sessions[0] is sessions[1] and sessions[0].state == SessionState.STOPPED


@pytest.mark.parametrize("backend", ["auto", "software"])
def test_sdk_surfaces_fallback_alongside_browser_warnings(monkeypatch, projection, backend):
    from pretty_lattice.render_protocol import RenderError, RenderWarning

    attempts = []

    def attempt(job, browser, selected, deadline, verbose):
        attempts.append(selected)
        if selected == "gpu":
            return RenderError(
                stage="render", code="webgl2-context-creation-failed", message="GPU failed"
            )
        meta = RenderMeta(
            kind="document",
            fileName="out.png",
            mimeType="image/png",
            width=250,
            height=200,
            projection=projection,
            warnings=(RenderWarning(code="missing-glyph", path="/labels/0/text", message="x"),),
            webglRenderer="SwiftShader",
        )
        return RenderResult(b"image", meta)

    monkeypatch.setattr(render_engine, "_attempt", attempt)
    result = pl.Scene().render(
        size=(250, 200), browser=Path(sys.executable), backend=backend, no_daemon=True
    )
    assert result.backend == "software"
    assert attempts == (["gpu", "software"] if backend == "auto" else ["software"])
    codes = [w.code for w in result.warnings]
    if backend == "auto":
        assert codes == ["missing-glyph", "webgl2-gpu-fallback-to-software"]
    else:
        assert codes == ["missing-glyph"]


def test_one_shot_uses_real_job(monkeypatch, projection):
    def run(job, *args):
        meta = RenderMeta(
            kind="document",
            fileName="out.png",
            mimeType="image/png",
            width=250,
            height=200,
            projection=projection,
            warnings=(),
            webglRenderer=None,
        )
        png = b"\x89PNG\r\n\x1a\n"
        return job.validate_result(png, "image/png", meta.model_dump_json().encode()), "software"

    monkeypatch.setattr(render_engine, "run_browser", run)
    scene = pl.Scene()
    result = scene.render(size=(250, 200), browser=Path(sys.executable), no_daemon=True)
    assert result.backend == "software" and result.path is None and result.width == 250


def test_empty_batches_and_singleton_path():
    scene = pl.Scene.from_arrays([], elements=[], radii=[], colors=[])
    scene.arrows.between(scene.edges([], [], []), clearance="atoms")
    scene.spheres([], color=[])
    doc = scene.compile()
    assert not doc.spheres and not doc.arrows
    points, net = pl.geometry.unwrap_path(XYZ, CELL, [1], [])
    assert_allclose(points, XYZ[1:2])
    assert_array_equal(net, [0, 0, 0])


def test_polygon_rejects_self_intersections():
    with pytest.raises(ValueError, match="convex"):
        pl.Scene().polygon([[0, 0, 0], [2, 3, 0], [4, 0, 0], [0, 2, 0], [4, 2, 0]])


def test_matplotlib_colors():
    mpl = pytest.importorskip("matplotlib")
    rgba = mpl.colormaps["viridis"](np.array([0.0, 1.0]))
    scene = pl.Scene.from_arrays(XYZ, colors=rgba)
    assert list(scene.atoms.colors) == ["#440154", "#fde725"]
    assert_allclose(scene.atoms.opacity, rgba[:, 3])


def test_optional_pillow(projection, monkeypatch):
    from io import BytesIO

    image = pytest.importorskip("PIL.Image")
    data = BytesIO()
    image.new("RGB", (250, 200), "red").save(data, format="PNG")
    result = pl.RenderResult(data.getvalue(), "png", 250, 200, pl.RenderProjection(**projection))
    assert result.image.getpixel((1, 1)) == (255, 0, 0)
    monkeypatch.setitem(sys.modules, "PIL", None)
    with pytest.raises(ImportError, match="Pillow"):
        _ = result.image


def test_per_object_material_overrides_and_inheritance():
    import copy
    import pickle

    scene = pl.Scene.from_arrays(
        XYZ, ["Au", "O"], cell=CELL, pbc=(True, True, True), edges=[[0, 1]]
    )
    assert scene.atoms.material == (None, None)
    assert scene.bonds.material == (None,)

    scene.atoms.where(element="Au").set(material="metallic")
    scene.bonds.set(material="classic-matte")
    assert scene.atoms.material == ("metallic", None)
    assert scene.bonds.material == ("classic-matte",)

    edges = scene.edges([0, 1], [1, 0], image=[[0, 0, 0], [1, 0, 0]])
    scene.spheres([[1, 1, 1], [2, 1, 1]], material=["glossy", None])
    scene.cylinders.between(edges, material=["2-5d", None])
    scene.arrows.between(edges, material="glossy")
    scene.mesh([[0, 0, 0], [1, 0, 0], [0, 1, 0]], [[0, 1, 2]], material="metallic")
    scene.polygon([[0, 0, 1], [1, 0, 1], [0, 1, 1]], material="2d")

    doc = scene.compile()
    assert [s.material for s in doc.spheres] == ["metallic", None, "glossy", None]
    assert [c.material for c in doc.cylinders] == ["classic-matte", "2-5d", None]
    assert [a.material for a in doc.arrows] == ["glossy", "glossy"]
    assert [m.material for m in doc.meshes] == ["metallic", "2d"]

    # Inherited items omit "material" in JSON; overridden items serialize it explicitly.
    dumped = doc.model_dump()
    assert dumped["spheres"][0]["material"] == "metallic"
    assert "material" not in dumped["spheres"][1]
    assert "material" not in dumped["cylinders"][2]

    # Explicit material=None clears override back to inheriting scene.material.
    scene.atoms.set(material=None)
    scene.bonds.set(material=None)
    assert scene.atoms.material == (None, None)
    assert scene.bonds.material == (None,)

    # Pickle and deepcopy preserve per-object material overrides.
    scene.atoms.where(element="Au").set(material="glossy")
    for clone in (copy.deepcopy(scene), pickle.loads(pickle.dumps(scene))):
        assert clone.compile().model_dump() == scene.compile().model_dump()

    for invalid in ["plastic", 3, True, {"type": "glossy"}]:
        with pytest.raises(ValueError, match="material"):
            scene.atoms.set(material=invalid)
    with pytest.raises(ValueError, match="material"):
        scene.mesh([[0, 0, 0], [1, 0, 0], [0, 1, 0]], [[0, 1, 2]], material="glass")
