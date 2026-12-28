"""Shared wire types and bounds for CLI and Chromium results."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, PositiveInt

from pretty_lattice.figure_spec import parse_figure_spec

Backend = Literal["auto", "gpu", "software"]
PROTOCOL_VERSION = 1
MAX_RENDER_BYTES = 64 * 1024 * 1024
MAX_RENDER_META_BYTES = 4 * 1024 * 1024

OUTPUT_TYPES = {
    "png": ("image/png", b"\x89PNG\r\n\x1a\n"),
    "jpg": ("image/jpeg", b"\xff\xd8\xff"),
    "pdf": ("application/pdf", b"%PDF-"),
    "zip": ("application/zip", b"PK\x03\x04"),
}


class _RenderMessage(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid", frozen=True, allow_inf_nan=False)


class RenderError(_RenderMessage):
    stage: Literal["init", "fetch", "resolve", "prepare", "render", "upload"]
    message: str = Field(min_length=1)
    code: str | None = None


class RenderWarning(_RenderMessage):
    code: str
    path: str
    message: str


class RenderMeta(_RenderMessage):
    fileName: str = Field(min_length=1)
    mimeType: str
    width: PositiveInt | None
    height: PositiveInt | None
    warnings: tuple[RenderWarning, ...]
    webglRenderer: str | None
    resolvedSpec: dict[str, Any] | None = None


@dataclass(frozen=True)
class RenderResult:
    data: bytes
    meta: RenderMeta

    @classmethod
    def validate(
        cls,
        data: bytes,
        mime_type: str,
        raw_meta: bytes | RenderMeta,
        output_format: str,
        include_resolved_spec: bool,
    ) -> RenderResult:
        meta = (
            raw_meta
            if isinstance(raw_meta, RenderMeta)
            else RenderMeta.model_validate_json(raw_meta)
        )
        expected, magic = OUTPUT_TYPES[output_format]
        if mime_type != expected or meta.mimeType != expected or not data.startswith(magic):
            raise ValueError(f"Expected {expected} content type and file signature.")
        for dimension in (meta.width, meta.height):
            if (dimension is None) != (output_format == "zip"):
                raise ValueError("Invalid dimensions for render output.")
        if include_resolved_spec and meta.resolvedSpec is None:
            raise ValueError("Missing resolvedSpec.")
        if meta.resolvedSpec is not None:
            if "version" not in meta.resolvedSpec:
                raise ValueError("Missing resolvedSpec.version.")
            parse_figure_spec(meta.resolvedSpec)
        return cls(data, meta)


@dataclass(frozen=True)
class RenderedFigure:
    result: RenderResult
    backend: Backend
    output_format: str
    scene_warnings: list[dict]


# Length-prefixed JSON keeps large specs out of HTTP headers and the binary
# structure/result out of base64. Both directions use the same framing.
FRAME_HEADER = 4
MAX_ENVELOPE_BYTES = 2 * MAX_RENDER_META_BYTES


def pack(metadata: bytes, data: bytes) -> bytes:
    if len(metadata) > MAX_ENVELOPE_BYTES:
        raise ValueError("Render metadata too large.")
    return len(metadata).to_bytes(FRAME_HEADER) + metadata + data


def unpack(body: bytes) -> tuple[bytes, bytes]:
    size = int.from_bytes(body[:FRAME_HEADER])
    offset = FRAME_HEADER + size
    if not 0 < size <= MAX_ENVELOPE_BYTES or offset >= len(body):
        raise ValueError("Invalid render message length.")
    return body[FRAME_HEADER:offset], body[offset:]


class WorkerMeta(RenderMeta):
    backend: Literal["gpu", "software"]
    sceneWarnings: list[dict[str, Any]]


class WorkerRequest(_RenderMessage):
    filename: str = Field(min_length=1, max_length=255, pattern=r"^[^/\\:\x00]+$")
    spec: dict[str, Any]
    strict: bool
    zip_output: bool
    fit: bool
    include_resolved_spec: bool
    timeout: float = Field(gt=0)

    def validate_input(self) -> None:
        if self.filename in (".", ".."):
            raise ValueError("Expected a structure basename.")
        camera = self.spec.get("camera")
        if isinstance(camera, dict) and "state" in camera and "roll" in camera:
            # A roll override on an exact state travels separately to the TS resolver.
            parse_figure_spec({"camera": {"roll": camera["roll"]}})
            camera = {key: value for key, value in camera.items() if key != "roll"}
            parse_figure_spec({**self.spec, "camera": camera})
        else:
            parse_figure_spec(self.spec)
