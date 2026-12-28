from __future__ import annotations

import argparse
import importlib.util
import io
import tarfile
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


def test_verify_sdist_static_assets_validates_required_entries(tmp_path: Path) -> None:
    build_release = _load_build_release_module()
    valid_sdist = tmp_path / "pretty_lattice-0.2.0.tar.gz"
    _write_tar_gz(
        valid_sdist,
        {
            "pretty_lattice-0.2.0/pyproject.toml": b"[project]\nname='pretty-lattice'\n",
            "pretty_lattice-0.2.0/src/pretty_lattice/web_static/index.html": b"<html/>",
            "pretty_lattice-0.2.0/src/pretty_lattice/web_static/assets/index.js": b"console.log(1)",
        },
    )
    build_release.verify_sdist_static_assets(valid_sdist)

    incomplete_sdist = tmp_path / "incomplete.tar.gz"
    _write_tar_gz(
        incomplete_sdist,
        {
            "pretty_lattice-0.2.0/pyproject.toml": b"[project]\nname='pretty-lattice'\n",
        },
    )
    with pytest.raises(SystemExit, match="Source distribution is missing required files"):
        build_release.verify_sdist_static_assets(incomplete_sdist)


def _write_tar_gz(path: Path, entries: dict[str, bytes]) -> None:
    with tarfile.open(path, "w:gz") as archive:
        for name, data in entries.items():
            info = tarfile.TarInfo(name=name)
            info.size = len(data)
            archive.addfile(info, io.BytesIO(data))
