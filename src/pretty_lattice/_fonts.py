"""Single-face label fonts, identified by the digest of their immutable bytes."""

from __future__ import annotations

import hashlib
from collections.abc import Mapping
from pathlib import Path
from typing import Annotated

from pydantic import Field

MAX_FONTS = 16
MAX_FONT_BYTES = 32 * 1024 * 1024
MAX_TOTAL_FONT_BYTES = 32 * 1024 * 1024
FONT_PATTERN = r"^[0-9a-f]{64}$"
FontId = Annotated[str, Field(pattern=FONT_PATTERN)]


def font_digest(data: bytes) -> str:
    if not isinstance(data, bytes) or not data:
        raise ValueError("Expected non-empty font bytes.")
    if len(data) > MAX_FONT_BYTES:
        raise ValueError("Font exceeds 32 MiB.")
    if data.startswith(b"ttcf"):
        raise ValueError(
            "Font collections (.ttc/.otc) are unsupported. "
            "Export the desired face as a standalone .ttf or .otf file."
        )
    if not data.startswith((b"\x00\x01\x00\x00", b"OTTO", b"true")):
        raise ValueError("Invalid font header. Expected a standalone .ttf or .otf file.")
    return hashlib.sha256(data).hexdigest()


def check_font_budget(assets: Mapping[str, bytes]) -> None:
    if len(assets) > MAX_FONTS:
        raise ValueError("A document can reference at most 16 custom fonts.")
    if sum(map(len, assets.values())) > MAX_TOTAL_FONT_BYTES:
        raise ValueError("Total custom font size exceeds 32 MiB.")


def read_font(path: str | Path) -> tuple[str, bytes]:
    path = Path(path)
    try:
        with path.open("rb") as stream:
            data = stream.read(MAX_FONT_BYTES + 1)
    except IsADirectoryError as exc:
        raise ValueError(f"Expected a font file, got a directory: {path}") from exc
    return font_digest(data), data
