from __future__ import annotations

import hashlib
import hmac
import secrets
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from pretty_lattice.figure_spec import dump_figure_spec, load_figure_spec
from pretty_lattice.structures.contract import MAX_STRUCTURE_UPLOAD_BYTES


class LaunchSessionError(ValueError):
    """Raised when a GUI launch session cannot be prepared from local inputs."""


@dataclass(frozen=True)
class LaunchSession:
    token: str
    file_name: str
    payload: bytes
    source_sha256: str
    spec_dict: dict[str, Any] | None
    strict: bool = False


def create_launch_session(
    structure_path: str | Path,
    *,
    spec_path: str | Path | None = None,
    strict: bool = False,
    token: str | None = None,
) -> LaunchSession:
    """Validate structure & optional FigureSpec upfront and build an immutable LaunchSession."""
    path = Path(structure_path)
    payload = read_structure_payload(path)

    spec_dict: dict[str, Any] | None = None
    if spec_path is not None:
        spec = load_figure_spec(spec_path)
        spec_dict = dump_figure_spec(spec)

    source_sha256 = hashlib.sha256(payload).hexdigest()
    session_token = token if token is not None else secrets.token_urlsafe(24)
    return LaunchSession(
        token=session_token,
        file_name=path.name,
        payload=payload,
        source_sha256=source_sha256,
        spec_dict=spec_dict,
        strict=strict,
    )


def verify_launch_token(session: LaunchSession, provided_token: str | None) -> bool:
    if not provided_token:
        return False
    return hmac.compare_digest(provided_token, session.token)


def read_structure_payload(path: Path) -> bytes:
    if not path.exists():
        raise LaunchSessionError(f"Structure file not found: {path}")
    if not path.is_file():
        raise LaunchSessionError(f"Structure path is not a file: {path}")

    try:
        with path.open("rb") as stream:
            payload = stream.read(MAX_STRUCTURE_UPLOAD_BYTES + 1)
    except OSError as exc:
        raise LaunchSessionError(f"Could not read structure file {path}: {exc}") from exc

    if not payload:
        raise LaunchSessionError(f"Structure file is empty: {path}")
    if len(payload) > MAX_STRUCTURE_UPLOAD_BYTES:
        raise LaunchSessionError(
            f"Structure file {path.name} exceeds the "
            f"{MAX_STRUCTURE_UPLOAD_BYTES} byte preview limit."
        )
    return payload
