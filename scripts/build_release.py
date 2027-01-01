from __future__ import annotations

import argparse
import posixpath
import shutil
import subprocess
import sys
import tarfile
import tempfile
import zipfile
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import urlsplit

PROJECT_ROOT = Path(__file__).resolve().parents[1]
WEB_ROOT = PROJECT_ROOT / "web"
WEB_DIST = WEB_ROOT / "dist"
STATIC_ROOT = PROJECT_ROOT / "src" / "pretty_lattice" / "web_static"
DEFAULT_DIST_DIR = PROJECT_ROOT / "dist"


def main() -> None:
    args = parse_args()
    dist_dir = args.dist_dir.resolve()

    require_command("bun")
    require_command("uv")

    if not args.skip_bun_install:
        run(["bun", "install", "--frozen-lockfile"], cwd=WEB_ROOT)

    run(["bun", "run", "build"], cwd=WEB_ROOT)
    published_artifacts: list[Path] = []
    try:
        copy_web_dist()

        with tempfile.TemporaryDirectory(prefix="pretty-lattice-build-") as staging_dir_name:
            staging_dir = Path(staging_dir_name)
            run(["uv", "build", "--out-dir", str(staging_dir)], cwd=PROJECT_ROOT)
            wheel_path = newest_wheel(staging_dir)
            sdist_path = newest_sdist(staging_dir)
            verify_wheel_static_assets(wheel_path)
            verify_sdist_static_assets(sdist_path)
            published_artifacts = publish_release_artifacts(staging_dir, dist_dir)
    finally:
        if not args.keep_web_static:
            clean_web_static()

    print()
    print(f"Built release artifacts in {dist_dir}:")
    for artifact in sorted(published_artifacts, key=lambda path: path.name):
        print(f"  {artifact.name}")


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description=(
            "Build the Pretty Lattice frontend, bundle it into the Python package, "
            "and create verified release artifacts."
        )
    )
    parser.add_argument(
        "--dist-dir",
        type=Path,
        default=DEFAULT_DIST_DIR,
        help="Directory for Python release artifacts. Defaults to ./dist.",
    )
    parser.add_argument(
        "--skip-bun-install",
        action="store_true",
        help="Skip `bun install --frozen-lockfile` before building the frontend.",
    )
    parser.add_argument(
        "--keep-web-static",
        action="store_true",
        help="Keep generated files in src/pretty_lattice/web_static after a successful build.",
    )
    return parser.parse_args()


def require_command(name: str) -> None:
    if shutil.which(name) is None:
        raise SystemExit(f"Required command not found on PATH: {name}")


def run(command: list[str], cwd: Path) -> None:
    print(f"$ {' '.join(command)}", flush=True)
    subprocess.run(command, cwd=cwd, check=True)


def copy_web_dist() -> None:
    index_file = WEB_DIST / "index.html"
    render_file = WEB_DIST / "render.html"
    assets_dir = WEB_DIST / "assets"
    if not index_file.is_file() or not render_file.is_file() or not assets_dir.is_dir():
        raise SystemExit(
            "Frontend build did not produce web/dist/index.html, "
            "web/dist/render.html, and web/dist/assets/."
        )

    if STATIC_ROOT.exists():
        shutil.rmtree(STATIC_ROOT)
    STATIC_ROOT.mkdir(parents=True)

    for item in WEB_DIST.iterdir():
        target = STATIC_ROOT / item.name
        if item.is_dir():
            shutil.copytree(item, target)
        else:
            shutil.copy2(item, target)

    print(
        f"Copied {WEB_DIST.relative_to(PROJECT_ROOT)} to {STATIC_ROOT.relative_to(PROJECT_ROOT)}",
        flush=True,
    )


def clean_web_static() -> None:
    if STATIC_ROOT.exists():
        shutil.rmtree(STATIC_ROOT)
    STATIC_ROOT.mkdir(parents=True, exist_ok=True)
    print(f"Cleaned generated files from {STATIC_ROOT.relative_to(PROJECT_ROOT)}", flush=True)


def newest_wheel(dist_dir: Path) -> Path:
    wheels = sorted(dist_dir.glob("*.whl"), key=lambda path: path.stat().st_mtime)
    if not wheels:
        raise SystemExit(f"No wheel found in {dist_dir}")
    return wheels[-1]


def newest_sdist(dist_dir: Path) -> Path:
    sdists = sorted(dist_dir.glob("*.tar.gz"), key=lambda path: path.stat().st_mtime)
    if not sdists:
        raise SystemExit(f"No source distribution found in {dist_dir}")
    return sdists[-1]


def publish_release_artifacts(staging_dir: Path, dist_dir: Path) -> list[Path]:
    artifacts = sorted(
        (
            artifact
            for artifact in staging_dir.iterdir()
            if artifact.is_file() and artifact.suffix in {".whl", ".gz"}
        ),
        key=lambda path: path.name,
    )
    if not artifacts:
        raise SystemExit(f"No release artifacts found in {staging_dir}")

    dist_dir.mkdir(parents=True, exist_ok=True)
    published: list[Path] = []
    for artifact in artifacts:
        destination = dist_dir / artifact.name
        shutil.copy2(artifact, destination)
        published.append(destination)
    return published


WHEEL_SCENE_CONTRACT = "pretty_lattice/structures/scene_contract.json"
SDIST_SCENE_CONTRACT_SUFFIX = "/src/pretty_lattice/structures/scene_contract.json"
REQUIRED_PACKAGE_DATA_FILES = (
    "data/element-radii.json",
    "data/colormaps/catalog.json",
    "data/colormaps/presets/vesta-soft.json",
    "data/colormaps/presets/vesta.json",
    "data/colormaps/presets/jmol-soft.json",
    "data/colormaps/presets/jmol.json",
)


class _AssetReferenceParser(HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self.asset_paths: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        for attr_name, value in attrs:
            if attr_name not in {"src", "href"} or not value:
                continue
            normalized = _normalize_local_asset_reference(value)
            if normalized is not None and normalized not in self.asset_paths:
                self.asset_paths.append(normalized)


def _normalize_local_asset_reference(value: str) -> str | None:
    stripped = value.strip()
    if not stripped or stripped.startswith("#"):
        return None
    parsed = urlsplit(stripped)
    if parsed.scheme or parsed.netloc:
        return None
    path = parsed.path
    if not path or path.endswith("/"):
        return None
    normalized = posixpath.normpath(path.lstrip("/"))
    if normalized in {"", "."} or normalized == ".." or normalized.startswith("../"):
        return None
    return normalized


def _extract_local_asset_references(index_html: str) -> list[str]:
    parser = _AssetReferenceParser()
    parser.feed(index_html)
    return parser.asset_paths


def verify_wheel_static_assets(wheel_path: Path) -> None:
    with zipfile.ZipFile(wheel_path) as wheel:
        names = set(wheel.namelist())
        index_name = "pretty_lattice/web_static/index.html"
        has_assets = any(name.startswith("pretty_lattice/web_static/assets/") for name in names)
        has_symbol_font = any(
            name.startswith("pretty_lattice/web_static/assets/PrettyLatticeSymbols-Regular")
            and name.endswith(".ttf")
            for name in names
        )
        missing: list[str] = []
        if WHEEL_SCENE_CONTRACT not in names:
            missing.append(WHEEL_SCENE_CONTRACT)
        for rel in REQUIRED_PACKAGE_DATA_FILES:
            expected = f"pretty_lattice/{rel}"
            if expected not in names:
                missing.append(expected)
        if index_name not in names:
            missing.append(index_name)
        if not has_assets:
            missing.append("pretty_lattice/web_static/assets/")
        if not has_symbol_font:
            missing.append("pretty_lattice/web_static/assets/PrettyLatticeSymbols-Regular*.ttf")
        if index_name in names:
            index_html = wheel.read(index_name).decode("utf-8")
            for asset_rel in _extract_local_asset_references(index_html):
                expected = f"pretty_lattice/web_static/{asset_rel}"
                if expected not in names:
                    missing.append(expected)
        render_name = "pretty_lattice/web_static/render.html"
        if render_name not in names:
            missing.append(render_name)
        else:
            render_html = wheel.read(render_name).decode("utf-8")
            for asset_rel in _extract_local_asset_references(render_html):
                expected = f"pretty_lattice/web_static/{asset_rel}"
                if expected not in names:
                    missing.append(expected)

    if missing:
        lines = "\n".join(f"  - {name}" for name in missing)
        raise SystemExit(f"Wheel is missing bundled frontend files:\n{lines}")

    print(f"Verified bundled frontend assets in {wheel_path.name}", flush=True)


def verify_sdist_static_assets(sdist_path: Path) -> None:
    with tarfile.open(sdist_path, "r:gz") as archive:
        members_by_name = {
            member.name: member for member in archive.getmembers() if member.isfile()
        }
        names = set(members_by_name)
        has_pyproject = any(name.endswith("/pyproject.toml") for name in names)
        has_scene_contract = any(name.endswith(SDIST_SCENE_CONTRACT_SUFFIX) for name in names)
        index_entries = sorted(
            name for name in names if name.endswith("/src/pretty_lattice/web_static/index.html")
        )
        has_assets = any("/src/pretty_lattice/web_static/assets/" in name for name in names)
        has_symbol_font = any(
            "/src/pretty_lattice/web_static/assets/PrettyLatticeSymbols-Regular" in name
            and name.endswith(".ttf")
            for name in names
        )
        missing: list[str] = []
        if not has_pyproject:
            missing.append("pyproject.toml")
        if not has_scene_contract:
            missing.append("src/pretty_lattice/structures/scene_contract.json")
        for rel in REQUIRED_PACKAGE_DATA_FILES:
            suffix = f"/src/pretty_lattice/{rel}"
            if not any(name.endswith(suffix) for name in names):
                missing.append(f"src/pretty_lattice/{rel}")
        if not index_entries:
            missing.append("src/pretty_lattice/web_static/index.html")
        if not has_assets:
            missing.append("src/pretty_lattice/web_static/assets/")
        if not has_symbol_font:
            missing.append("src/pretty_lattice/web_static/assets/PrettyLatticeSymbols-Regular*.ttf")
        if index_entries:
            index_entry = index_entries[0]
            extracted = archive.extractfile(members_by_name[index_entry])
            if extracted is not None:
                index_html = extracted.read().decode("utf-8")
                static_prefix = index_entry.removesuffix("index.html")
                for asset_rel in _extract_local_asset_references(index_html):
                    expected = f"{static_prefix}{asset_rel}"
                    if expected not in names:
                        missing.append(f"src/pretty_lattice/web_static/{asset_rel}")
                render_entry = f"{static_prefix}render.html"
                if render_entry not in members_by_name:
                    missing.append("src/pretty_lattice/web_static/render.html")
                else:
                    extracted_render = archive.extractfile(members_by_name[render_entry])
                    if extracted_render is not None:
                        render_html = extracted_render.read().decode("utf-8")
                        for asset_rel in _extract_local_asset_references(render_html):
                            expected = f"{static_prefix}{asset_rel}"
                            if expected not in names:
                                missing.append(f"src/pretty_lattice/web_static/{asset_rel}")

    if missing:
        lines = "\n".join(f"  - {name}" for name in missing)
        raise SystemExit(f"Source distribution is missing required files:\n{lines}")

    print(f"Verified bundled frontend assets in {sdist_path.name}", flush=True)


if __name__ == "__main__":
    try:
        main()
    except subprocess.CalledProcessError as exc:
        sys.exit(exc.returncode)
