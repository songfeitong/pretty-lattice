from __future__ import annotations

import argparse
import importlib.util
import io
import tarfile
import zipfile
from pathlib import Path

import pytest


def _load_build_release_module():
    script_path = Path(__file__).parents[1] / "scripts" / "build_release.py"
    spec = importlib.util.spec_from_file_location("build_release", script_path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_publish_release_artifacts_preserves_unrelated_destination_files(tmp_path: Path) -> None:
    build_release = _load_build_release_module()
    staging_dir = tmp_path / "staging"
    dist_dir = tmp_path / "shared-output"
    staging_dir.mkdir()
    dist_dir.mkdir()
    wheel = staging_dir / "pretty_lattice-0.2.0-py3-none-any.whl"
    source_distribution = staging_dir / "pretty_lattice-0.2.0.tar.gz"
    sentinel = dist_dir / "do-not-delete.txt"
    wheel.write_bytes(b"wheel")
    source_distribution.write_bytes(b"sdist")
    sentinel.write_text("keep me")

    published = build_release.publish_release_artifacts(staging_dir, dist_dir)

    assert {path.name for path in published} == {wheel.name, source_distribution.name}
    assert (dist_dir / wheel.name).read_bytes() == b"wheel"
    assert (dist_dir / source_distribution.name).read_bytes() == b"sdist"
    assert sentinel.read_text() == "keep me"


def test_main_cleans_web_static_in_finally_when_build_fails(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    build_release = _load_build_release_module()
    cleaned: list[str] = []

    monkeypatch.setattr(
        build_release,
        "parse_args",
        lambda: argparse.Namespace(
            dist_dir=tmp_path / "dist",
            skip_bun_install=True,
            keep_web_static=False,
        ),
    )
    monkeypatch.setattr(build_release, "require_command", lambda _name: None)
    monkeypatch.setattr(build_release, "copy_web_dist", lambda: None)
    monkeypatch.setattr(build_release, "clean_web_static", lambda: cleaned.append("cleaned"))

    def fake_run(command: list[str], cwd: Path) -> None:
        if command[:2] == ["uv", "build"]:
            raise RuntimeError("uv build failed")

    monkeypatch.setattr(build_release, "run", fake_run)

    with pytest.raises(RuntimeError, match="uv build failed"):
        build_release.main()

    assert cleaned == ["cleaned"]


def test_verify_wheel_static_assets_checks_contract_and_html_referenced_bundles(
    tmp_path: Path,
) -> None:
    build_release = _load_build_release_module()
    index_html = (
        b'<!doctype html><html><head>'
        b'<link rel="stylesheet" href="/assets/app.css">'
        b'<script type="module" src="./assets/index.js"></script>'
        b"</head></html>"
    )
    render_html = (
        b'<!doctype html><html><head>'
        b'<script type="module" src="/assets/render.js"></script>'
        b"</head></html>"
    )
    data_entries = {
        f"pretty_lattice/{rel}": b"{}" for rel in build_release.REQUIRED_PACKAGE_DATA_FILES
    }
    valid_wheel = tmp_path / "pretty_lattice-0.2.0-py3-none-any.whl"
    _write_zip(
        valid_wheel,
        {
            "pretty_lattice/structures/scene_contract.json": b'{"version": 2}',
            **data_entries,
            "pretty_lattice/web_static/index.html": index_html,
            "pretty_lattice/web_static/render.html": render_html,
            "pretty_lattice/web_static/assets/index.js": b"console.log(1)",
            "pretty_lattice/web_static/assets/render.js": b"console.log(2)",
            "pretty_lattice/web_static/assets/app.css": b"body{}",
            "pretty_lattice/web_static/assets/PrettyLatticeSymbols-Regular-abc.ttf": b"ttf",
        },
    )
    build_release.verify_wheel_static_assets(valid_wheel)

    missing_render_wheel = tmp_path / "missing-render.whl"
    _write_zip(
        missing_render_wheel,
        {
            "pretty_lattice/structures/scene_contract.json": b'{"version": 2}',
            **data_entries,
            "pretty_lattice/web_static/index.html": index_html,
            "pretty_lattice/web_static/assets/index.js": b"console.log(1)",
            "pretty_lattice/web_static/assets/app.css": b"body{}",
            "pretty_lattice/web_static/assets/PrettyLatticeSymbols-Regular-abc.ttf": b"ttf",
        },
    )
    with pytest.raises(SystemExit, match="pretty_lattice/web_static/render.html"):
        build_release.verify_wheel_static_assets(missing_render_wheel)

    missing_symbol_font_wheel = tmp_path / "missing-symbol-font.whl"
    _write_zip(
        missing_symbol_font_wheel,
        {
            "pretty_lattice/structures/scene_contract.json": b'{"version": 2}',
            **data_entries,
            "pretty_lattice/web_static/index.html": index_html,
            "pretty_lattice/web_static/assets/index.js": b"console.log(1)",
            "pretty_lattice/web_static/assets/app.css": b"body{}",
        },
    )
    with pytest.raises(SystemExit, match="PrettyLatticeSymbols-Regular"):
        build_release.verify_wheel_static_assets(missing_symbol_font_wheel)

    missing_data_wheel = tmp_path / "missing-data.whl"
    _write_zip(
        missing_data_wheel,
        {
            "pretty_lattice/structures/scene_contract.json": b'{"version": 2}',
            "pretty_lattice/web_static/index.html": index_html,
            "pretty_lattice/web_static/assets/index.js": b"console.log(1)",
            "pretty_lattice/web_static/assets/app.css": b"body{}",
        },
    )
    with pytest.raises(SystemExit, match="pretty_lattice/data/element-radii.json"):
        build_release.verify_wheel_static_assets(missing_data_wheel)

    missing_contract = tmp_path / "missing-contract.whl"
    _write_zip(
        missing_contract,
        {
            "pretty_lattice/web_static/index.html": index_html,
            "pretty_lattice/web_static/assets/index.js": b"console.log(1)",
            "pretty_lattice/web_static/assets/app.css": b"body{}",
        },
    )
    with pytest.raises(SystemExit, match="scene_contract.json"):
        build_release.verify_wheel_static_assets(missing_contract)

    missing_js_bundle = tmp_path / "missing-js.whl"
    _write_zip(
        missing_js_bundle,
        {
            "pretty_lattice/structures/scene_contract.json": b'{"version": 2}',
            "pretty_lattice/web_static/index.html": index_html,
            "pretty_lattice/web_static/assets/app.css": b"body{}",
        },
    )
    with pytest.raises(SystemExit, match="pretty_lattice/web_static/assets/index.js"):
        build_release.verify_wheel_static_assets(missing_js_bundle)


def test_verify_sdist_static_assets_validates_required_entries(tmp_path: Path) -> None:
    build_release = _load_build_release_module()
    index_html = (
        b'<!doctype html><html><head>'
        b'<link rel="stylesheet" href="/assets/app.css">'
        b'<script type="module" src="/assets/index.js"></script>'
        b"</head></html>"
    )
    render_html = (
        b'<!doctype html><html><head>'
        b'<script type="module" src="/assets/render.js"></script>'
        b"</head></html>"
    )
    sdist_data_entries = {
        f"pretty_lattice-0.2.0/src/pretty_lattice/{rel}": b"{}"
        for rel in build_release.REQUIRED_PACKAGE_DATA_FILES
    }
    valid_sdist = tmp_path / "pretty_lattice-0.2.0.tar.gz"
    _write_tar_gz(
        valid_sdist,
        {
            "pretty_lattice-0.2.0/pyproject.toml": b"[project]\nname='pretty-lattice'\n",
            "pretty_lattice-0.2.0/src/pretty_lattice/structures/scene_contract.json": (
                b'{"version": 2}'
            ),
            **sdist_data_entries,
            "pretty_lattice-0.2.0/src/pretty_lattice/web_static/index.html": index_html,
            "pretty_lattice-0.2.0/src/pretty_lattice/web_static/render.html": render_html,
            "pretty_lattice-0.2.0/src/pretty_lattice/web_static/assets/index.js": b"console.log(1)",
            "pretty_lattice-0.2.0/src/pretty_lattice/web_static/assets/render.js": (
                b"console.log(2)"
            ),
            "pretty_lattice-0.2.0/src/pretty_lattice/web_static/assets/app.css": b"body{}",
            (
                "pretty_lattice-0.2.0/src/pretty_lattice/web_static/assets/"
                "PrettyLatticeSymbols-Regular-abc.ttf"
            ): b"ttf",
        },
    )
    build_release.verify_sdist_static_assets(valid_sdist)

    missing_render_sdist = tmp_path / "missing-render.tar.gz"
    _write_tar_gz(
        missing_render_sdist,
        {
            "pretty_lattice-0.2.0/pyproject.toml": b"[project]\nname='pretty-lattice'\n",
            "pretty_lattice-0.2.0/src/pretty_lattice/structures/scene_contract.json": (
                b'{"version": 2}'
            ),
            **sdist_data_entries,
            "pretty_lattice-0.2.0/src/pretty_lattice/web_static/index.html": index_html,
            "pretty_lattice-0.2.0/src/pretty_lattice/web_static/assets/index.js": b"console.log(1)",
            "pretty_lattice-0.2.0/src/pretty_lattice/web_static/assets/app.css": b"body{}",
            (
                "pretty_lattice-0.2.0/src/pretty_lattice/web_static/assets/"
                "PrettyLatticeSymbols-Regular-abc.ttf"
            ): b"ttf",
        },
    )
    with pytest.raises(SystemExit, match="src/pretty_lattice/web_static/render.html"):
        build_release.verify_sdist_static_assets(missing_render_sdist)

    missing_contract_sdist = tmp_path / "missing-contract.tar.gz"
    _write_tar_gz(
        missing_contract_sdist,
        {
            "pretty_lattice-0.2.0/pyproject.toml": b"[project]\nname='pretty-lattice'\n",
            "pretty_lattice-0.2.0/src/pretty_lattice/web_static/index.html": index_html,
            "pretty_lattice-0.2.0/src/pretty_lattice/web_static/assets/index.js": b"console.log(1)",
            "pretty_lattice-0.2.0/src/pretty_lattice/web_static/assets/app.css": b"body{}",
        },
    )
    with pytest.raises(SystemExit, match="scene_contract.json"):
        build_release.verify_sdist_static_assets(missing_contract_sdist)

    missing_js_sdist = tmp_path / "missing-js.tar.gz"
    _write_tar_gz(
        missing_js_sdist,
        {
            "pretty_lattice-0.2.0/pyproject.toml": b"[project]\nname='pretty-lattice'\n",
            "pretty_lattice-0.2.0/src/pretty_lattice/structures/scene_contract.json": (
                b'{"version": 2}'
            ),
            "pretty_lattice-0.2.0/src/pretty_lattice/web_static/index.html": index_html,
            "pretty_lattice-0.2.0/src/pretty_lattice/web_static/assets/app.css": b"body{}",
        },
    )
    with pytest.raises(SystemExit, match="src/pretty_lattice/web_static/assets/index.js"):
        build_release.verify_sdist_static_assets(missing_js_sdist)

    missing_root_asset_wheel = tmp_path / "missing-root-asset.whl"
    _write_zip(
        missing_root_asset_wheel,
        {
            "pretty_lattice/structures/scene_contract.json": b"{}",
            "pretty_lattice/web_static/index.html": (
                b'<!doctype html><link rel="icon" href="/favicon.svg">'
                b'<script src="./entry.js"></script>'
                b'<script src="/assets/index.js"></script>'
            ),
            "pretty_lattice/web_static/assets/index.js": b"console.log('ok');",
        },
    )
    with pytest.raises(SystemExit, match="pretty_lattice/web_static/favicon.svg"):
        build_release.verify_wheel_static_assets(missing_root_asset_wheel)

    incomplete_sdist = tmp_path / "incomplete.tar.gz"
    _write_tar_gz(
        incomplete_sdist,
        {
            "pretty_lattice-0.2.0/pyproject.toml": b"[project]\nname='pretty-lattice'\n",
        },
    )
    with pytest.raises(SystemExit, match="Source distribution is missing required files"):
        build_release.verify_sdist_static_assets(incomplete_sdist)


def _write_zip(path: Path, entries: dict[str, bytes]) -> None:
    with zipfile.ZipFile(path, "w") as archive:
        for name, data in entries.items():
            archive.writestr(name, data)


def _write_tar_gz(path: Path, entries: dict[str, bytes]) -> None:
    with tarfile.open(path, "w:gz") as archive:
        for name, data in entries.items():
            info = tarfile.TarInfo(name=name)
            info.size = len(data)
            archive.addfile(info, io.BytesIO(data))
