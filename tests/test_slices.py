import sys

import numpy as np
import pytest

import pretty_lattice as pl
from pretty_lattice._slices import _PALETTES


def pixels(scene):
    doc = scene.compile()
    plane = doc.slices[-1]
    return np.frombuffer(doc.buffer_assets[plane.sha256], "u1").reshape(
        plane.height, plane.width, 4
    )


@pytest.mark.parametrize(
    "cell", [np.eye(3), np.array([[1, 0, 0], [-0.5, np.sqrt(0.75), 0], [0, 0, 1.3]])]
)
@pytest.mark.parametrize("hkl", [(0, 0, 1), (1, 1, 0), (1, 1, 1)])
def test_miller_grid_aspect_location_and_mask(cell, hkl):
    scene = pl.Scene()
    vol = pl.Volume.from_array(np.indices((10, 11, 12))[0], cell=cell, origin=[1, 2, 3])
    p = scene.slice(vol, hkl=hkl)
    assert 128 <= p.width <= 1024 and 128 <= p.height <= 1024
    assert abs(np.dot(p.u, p.v)) < 1e-12
    assert np.linalg.norm(p.u) / p.width == pytest.approx(np.linalg.norm(p.v) / p.height, abs=1e-14)
    rows, cols = np.indices((p.height, p.width))
    xyz = (
        p.origin
        + ((cols + 0.5) / p.width)[..., None] * p.u
        + ((rows + 0.5) / p.height)[..., None] * p.v
    )
    frac = (xyz - vol.origin) @ np.linalg.inv(cell)
    np.testing.assert_allclose(frac @ hkl, sum(hkl) * 0.5, atol=1e-12)
    inside = ((frac >= -1e-12) & (frac <= 1 + 1e-12)).all(axis=-1)
    rgba = pixels(scene)
    np.testing.assert_array_equal(rgba[:, :, 3], inside * 255)
    if hkl == (1, 1, 1):
        assert (~inside).any() and (rgba[~inside, :3] > 0).any(axis=-1).all()
    assert p.vmin == pytest.approx(vol.sample(xyz[inside]).min())
    assert p.vmax == pytest.approx(vol.sample(xyz[inside]).max())


def gray(x):
    return np.stack([x, x, x], axis=-1)


@pytest.mark.parametrize("hkl", [(1, 1, 0), (1, 1, 1), (1, 2, 3)])
def test_parallel_miller_sections_keep_their_axes(hkl):
    v = pl.Volume.from_array(np.ones((4, 4, 4)), cell=np.eye(3))
    axes = []
    for t in (0.1, 0.32, 0.5, 0.71, 0.9):
        p = pl.Scene().slice(v, hkl=hkl, through=(t, t, t), resolution=40)
        axes.append(np.array([p.u, p.v]) / np.linalg.norm([p.u, p.v], axis=1)[:, None])
    for basis in axes[1:]:
        np.testing.assert_allclose(basis, axes[0], atol=1e-12)


def test_box_extent_preserves_miller_plane_grid_and_physical_mask():
    cell = np.array([[3, 0, 0], [-1, 2, 0], [0.6, 0.3, 4]])
    field = pl.Volume.from_array(np.indices((8, 8, 8))[0] / 8, cell=cell, origin=[2, 3, -5])
    bounds = np.array([[-0.5, 1.5], [0, 1], [0, 0.5]])
    hkl = (1, -1, 2)
    grids, counts = [], []
    for t in (-0.3, 0.5, 1.3):
        scene = pl.Scene()
        p = scene.slice(
            field,
            hkl=hkl,
            through=(t, 0.5, 0.25),
            bounds=bounds,
            extent="box",
            resolution=72,
            limits=(0, 1),
            cmap=gray,
        )
        rows, cols = np.indices((p.height, p.width))
        grid = (
            p.origin
            + ((cols + 0.5) / p.width)[..., None] * p.u
            + ((rows + 0.5) / p.height)[..., None] * p.v
        )
        frac = (grid - field.origin) @ np.linalg.inv(cell)
        np.testing.assert_allclose(frac @ hkl, t, atol=1e-12)
        inside = ((frac >= bounds[:, 0] - 1e-12) & (frac <= bounds[:, 1] + 1e-12)).all(-1)
        rgba = pixels(scene)
        np.testing.assert_array_equal(rgba[:, :, 3], inside * 255)
        np.testing.assert_array_equal(rgba[inside, 0], np.rint(field.sample(grid[inside]) * 255))
        grids.append(grid)
        counts.append(inside.sum())
    assert 0 < counts[0] < counts[1] and 0 < counts[2] < counts[1]
    reciprocal = np.linalg.solve(cell, hkl)
    for i, delta in [(0, -0.8), (2, 0.8)]:
        shift = delta * reciprocal / (reciprocal @ reciprocal)
        np.testing.assert_allclose(grids[i], grids[1] + shift, atol=1e-12)


@pytest.mark.parametrize("extent", ["box", "tight"])
def test_translating_open_grid_preserves_boundary_planes(extent):
    cell = np.array([[3, 0, 0], [-1, 1.917, 0], [0.6, 0.3, 4.123]])
    values = np.ones((256, 32, 32))

    def scan(origin):
        volume = pl.Volume.from_array(values, cell=cell, origin=origin, pbc=False)
        for x in (0, 0.5, 255 / 256):
            scene = pl.Scene()
            p = scene.slice(
                volume,
                hkl=(1, 0, 0),
                through=(x, 0.5, 0.5),
                extent=extent,
                limits=(0, 1),
                resolution=80,
            )
            np.testing.assert_allclose(
                (p.origin - volume.origin) @ np.linalg.inv(cell) @ [1, 0, 0], x, atol=1e-8
            )
            rgba = pixels(scene)
            assert np.count_nonzero(rgba[..., 3]) > 2400
            yield rgba

    reference = list(scan([0, 0, 0]))
    for d in (300, 1e6):
        for actual, expected in zip(scan([d, -d, d]), reference, strict=True):
            np.testing.assert_array_equal(actual, expected)


def test_last_plane_of_fine_open_grid_is_not_rounded_outside():
    shape = (1216, 5, 8)
    volume = pl.Volume.from_array(np.ones(shape), cell=np.eye(3), pbc=(False, True, True))
    scene = pl.Scene()
    scene.slice(volume, hkl=(1, 0, 0), through=(1215 / 1216, 0, 0), resolution=16)
    assert (pixels(scene)[..., 3] == 255).all()


def test_explicit_texel_centers_bottom_up_and_nan_mask():
    i, j, k = np.indices((4, 5, 2))
    vol = pl.Volume.from_array(i + 10 * j, spacing=[1, 1, 1], pbc=False)
    scene = pl.Scene()
    summary = scene.slice(
        vol,
        origin=(0, 0, 0),
        u=(4, 0, 0),
        v=(0, 4, 0),
        limits=(0, 50),
        resolution=(4, 2),
        filter="nearest",
        cmap=gray,
    )
    rgba = pixels(scene)
    assert (summary.width, summary.height) == (4, 2)
    expected = np.array([[10.5, 11.5, 12.5], [30.5, 31.5, 32.5]])
    np.testing.assert_array_equal(rgba[:, :3, 0], np.rint(expected / 50 * 255))
    assert (rgba[:, 3, 3] == 0).all() and (rgba[:, :3, 3] == 255).all()
    assert scene.compile().slices[0].filter == "nearest"


@pytest.mark.parametrize("palette", list(_PALETTES))
def test_numpy_fallback_limits(palette, monkeypatch):
    monkeypatch.setitem(sys.modules, "matplotlib", None)
    scene = pl.Scene()
    values = np.indices((4, 4, 4))[0] - 1
    v = pl.Volume.from_array(values, cell=np.eye(3))
    summary = scene.slice(v, hkl=(0, 0, 1), cmap=palette, resolution=32)
    if palette in ("RdBu_r", "coolwarm"):
        assert summary.vmin == -summary.vmax
    else:
        assert summary.vmin != -summary.vmax
    assert (pixels(scene)[:, :, 3] == 255).all()
    elf = pl.Volume.from_array(values, cell=np.eye(3), quantity="elf")
    p = scene.slice(elf, hkl=(1, 1, 1), resolution=32, cmap=palette)
    assert (p.vmin, p.vmax) == (0, 1)


@pytest.mark.parametrize(
    "options",
    [
        {},
        dict(hkl=(0, 0, 0)),
        dict(hkl=(1, 1, 1), u=(1, 0, 0)),
        dict(hkl=(0, 0, 1), through=(0, 0, 2)),
        dict(hkl=(1, 1, 1), through=(2, 2, 2), extent="box"),
        dict(hkl=(1, 1, 0), extent="screen"),
        dict(origin=(0, 0, 0), u=(1, 0, 0), v=(0, 1, 0), extent="box"),
        dict(origin=[0] * 3, u=[1, 0, 0], v=[1, 0, 0]),
        dict(hkl=(1, 0, 0), limits=(2, 1)),
        dict(hkl=(1, 0, 0), resolution=0),
        dict(hkl=(1, 0, 0), resolution=(4096, 4096)),
    ],
)
def test_invalid_slices(options):
    v = pl.Volume.from_array(np.ones((3, 3, 3)), cell=np.eye(3))
    with pytest.raises(ValueError):
        pl.Scene().slice(v, **options)


def test_constant_slice_auto_limits_do_not_amplify_float_jitter():
    v = pl.Volume.from_array(np.indices((10, 10, 10)).sum(0), cell=np.eye(3), pbc=False)
    s = pl.Scene()
    summary = s.slice(v, hkl=(1, 1, 1))
    assert summary.vmin == summary.vmax
    doc = s.compile()
    rgba = np.frombuffer(doc.buffer_assets[doc.slices[0].sha256], np.uint8).reshape(
        summary.height, summary.width, 4
    )
    visible = rgba[..., 3] > 0
    assert visible.any()
    assert len(np.unique(rgba[visible, :3], axis=0)) == 1

    const = pl.Volume.from_array(np.full((6, 6, 6), 0.85), cell=np.eye(3), pbc=True)
    s2 = pl.Scene()
    summary2 = s2.slice(const, hkl=(1, 1, 0))
    assert summary2.vmin == summary2.vmax
    doc2 = s2.compile()
    rgba2 = np.frombuffer(doc2.buffer_assets[doc2.slices[0].sha256], np.uint8).reshape(
        summary2.height, summary2.width, 4
    )
    assert len(np.unique(rgba2[rgba2[..., 3] > 0, :3], axis=0)) == 1


def test_nonperiodic_slice_dilates_valid_rgb_into_transparent_border():
    v = pl.Volume.from_array(np.ones((4, 4, 4)), spacing=(1, 1, 1), pbc=False)
    s = pl.Scene()
    summary = s.slice(
        v,
        origin=(0.0, 0.0, 1.0),
        u=(6.0, 0.0, 0.0),
        v=(0.0, 2.0, 0.0),
        cmap="gray",
        limits=(0.0, 1.0),
        resolution=(4, 2),
        filter="linear",
    )
    doc = s.compile()
    rgba = np.frombuffer(doc.buffer_assets[doc.slices[0].sha256], np.uint8).reshape(
        summary.height, summary.width, 4
    )
    assert (rgba[..., 3] == 255).any() and (rgba[..., 3] == 0).any()
    # Every transparent texel inherits pure white [255, 255, 255] instead of midpoint gray.
    assert (rgba[..., :3] == 255).all()


def test_slice_auto_limits_scale_by_source_field_and_handle_extremes():
    # Zero-crossing constant slice in a large-amplitude field collapses cleanly to monochrome.
    large = pl.Volume.from_array(
        (np.indices((10, 10, 10)).sum(0) - 15) * 1000.0, cell=np.eye(3), pbc=False
    )
    s_zero = pl.Scene()
    sum_zero = s_zero.slice(large, hkl=(1, 1, 1))
    assert sum_zero.vmin == sum_zero.vmax
    rgba_zero = np.frombuffer(
        s_zero.compile().buffer_assets[s_zero.compile().slices[0].sha256], np.uint8
    ).reshape(sum_zero.height, sum_zero.width, 4)
    assert len(np.unique(rgba_zero[rgba_zero[..., 3] > 0, :3], axis=0)) == 1

    # Genuine tiny-amplitude gradient (1e-14) preserves full colormap contrast.
    tiny = pl.Volume.from_array(np.indices((6, 6, 6))[0] * 1e-14, cell=np.eye(3), pbc=False)
    s_tiny = pl.Scene()
    sum_tiny = s_tiny.slice(tiny, hkl=(0, 0, 1), through=(0.5, 0.5, 0.5))
    assert sum_tiny.vmax > sum_tiny.vmin
    rgba_tiny = np.frombuffer(
        s_tiny.compile().buffer_assets[s_tiny.compile().slices[0].sha256], np.uint8
    ).reshape(sum_tiny.height, sum_tiny.width, 4)
    assert len(np.unique(rgba_tiny[rgba_tiny[..., 3] > 0, :3], axis=0)) > 10

    # Extreme finite values (±1e308) neither overflow interpolation nor auto-limits.
    extreme = np.full((2, 2, 2), 1e308)
    extreme[1] = -1e308
    v_ext = pl.Volume.from_array(extreme, spacing=(1.0, 1.0, 1.0), pbc=False)
    np.testing.assert_allclose(
        v_ext.sample([[0.0, 0.0, 0.0], [0.5, 0.0, 0.0], [1.0, 0.0, 0.0]]),
        [1e308, 0.0, -1e308],
    )
    v_const_ext = pl.Volume.from_array(np.full((3, 3, 3), 1e308), cell=np.eye(3), pbc=True)
    s_ext = pl.Scene()
    sum_ext = s_ext.slice(v_const_ext, hkl=(0, 0, 1))
    assert np.isfinite(sum_ext.vmin) and sum_ext.vmin == sum_ext.vmax == 1e308

    # Subnormal floats preserve exact multi-axis interpolation and colormap scaling.
    d = np.nextafter(0.0, 1.0)
    sub = np.broadcast_to(np.array([0.0, d, 2 * d, 3 * d, 4 * d])[:, None, None], (5, 2, 2))
    v_sub = pl.Volume.from_array(sub, spacing=(1.0, 1.0, 1.0), pbc=False)
    assert v_sub.sample([[1.0, 0.0, 0.0]])[0] == d
    assert v_sub.sample([[2.0, 0.0, 0.0]])[0] == 2 * d
    ix, iy, iz = np.indices((2, 2, 2))
    for grid in ((ix + iy + 2 * iz) * d, (4 - ix - iy - 2 * iz) * d):
        vg = pl.Volume.from_array(grid, spacing=(1.0, 1.0, 1.0), pbc=False)
        assert vg.sample([[0.5, 0.5, 0.5]])[0] == 2 * d
    sub_pair = np.full((2, 2, 2), d)
    sub_pair[1] = 5 * d
    v_pair = pl.Volume.from_array(sub_pair, spacing=(1.0, 1.0, 1.0), pbc=False)
    assert v_pair.sample([[0.5, 0.0, 0.0]])[0] == 3 * d
    # Inactive normal/extreme corners (weight == 0) must not degrade active subnormal edges.
    for axis in range(3):
        mixed = np.full((2, 2, 2), 1e308)
        idx = [0, 0, 0]
        idx[axis] = slice(None)
        mixed[tuple(idx)] = [d, 5 * d]
        pt = [0.0, 0.0, 0.0]
        pt[axis] = 0.5
        v_mixed = pl.Volume.from_array(mixed, spacing=(1.0, 1.0, 1.0), pbc=False)
        assert v_mixed.sample([pt])[0] == 3 * d
    # Tiny weights (d * 0.5 * 0.5) must not drop active large-magnitude corners.
    step = np.zeros((2, 2, 2))
    step[1] = 1e308
    v_step = pl.Volume.from_array(step, spacing=(1.0, 1.0, 1.0), pbc=False)
    s0, s1 = v_step.sample([[d, 0.0, 0.0], [d, 0.5, 0.5]])
    assert s0 > 0.0 and s0 == s1
    sub_unit = np.full((2, 2, 2), 0.0)
    sub_unit[1] = d
    v_unit = pl.Volume.from_array(sub_unit, spacing=(1.0, 1.0, 1.0), pbc=False)
    s_unit = pl.Scene()
    sum_unit = s_unit.slice(
        v_unit,
        origin=(-0.5, 0.0, 0.0),
        u=(2.0, 0.0, 0.0),
        v=(0.0, 1.0, 0.0),
        cmap="gray",
        resolution=(2, 1),
        filter="nearest",
    )
    assert sum_unit.vmin == 0.0 and sum_unit.vmax == d
    rgba_unit = np.frombuffer(
        s_unit.compile().buffer_assets[s_unit.compile().slices[0].sha256], np.uint8
    ).reshape(sum_unit.height, sum_unit.width, 4)
    assert rgba_unit[0, :, 0].tolist() == [0, 255]
    s_sub = pl.Scene()
    sum_sub = s_sub.slice(
        v_sub,
        origin=(-0.5, 0.0, 0.0),
        u=(5.0, 0.0, 0.0),
        v=(0.0, 1.0, 0.0),
        cmap="gray",
        limits=(0.0, 4 * d),
        resolution=(5, 1),
        filter="nearest",
    )
    rgba_sub = np.frombuffer(
        s_sub.compile().buffer_assets[s_sub.compile().slices[0].sha256], np.uint8
    ).reshape(sum_sub.height, sum_sub.width, 4)
    assert rgba_sub[0, :, 0].tolist() == [0, 64, 128, 192, 255]
