from importlib import resources
from pathlib import Path


def resolve_static_root(
    static_root: Path | None = None,
    *,
    trusted_dev_fallback: bool = True,
) -> Path | None:
    candidates: list[Path] = []
    if static_root is not None:
        candidates.append(static_root)

    candidates.append(Path(str(resources.files("pretty_lattice") / "web_static")))
    if trusted_dev_fallback:
        candidates.extend(_dev_static_candidates())

    for candidate in candidates:
        if (candidate / "index.html").is_file() and (candidate / "assets").is_dir():
            return candidate

    return None


def _dev_static_candidates() -> list[Path]:
    # Only trust web/dist inside the source checkout containing this package;
    # never walk Path.cwd() or arbitrary ancestor directories.
    current_file = Path(__file__).resolve()
    if len(current_file.parents) <= 3:
        return []
    repo_root = current_file.parents[3]
    if current_file.parents[2].name != "src" or not (repo_root / "pyproject.toml").is_file():
        return []
    return [repo_root / "web" / "dist"]
