"""Shared wire types and bounds for CLI and Chromium results."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Annotated, Any, Literal, Self

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    PositiveInt,
    TypeAdapter,
    field_validator,
    model_validator,
)

from pretty_lattice._buffers import MAX_BUFFER_BYTES, MAX_BUFFERS, MAX_TOTAL_BUFFER_BYTES, AssetId
from pretty_lattice._fonts import MAX_FONT_BYTES, MAX_FONTS, MAX_TOTAL_FONT_BYTES, FontId
from pretty_lattice.figure_spec import FigureSpec, dump_figure_spec
from pretty_lattice.render_document import LegendDocument, ProjectionMetadata, RenderDocument

Backend = Literal["auto", "gpu", "software"]
PROTOCOL_VERSION = 6
MAX_DOCUMENT_PAYLOAD_BYTES = 64 * 1024 * 1024
MAX_DOCUMENT_BYTES = 16 * 1024 * 1024
MAX_QUEUED_DOCUMENT_BYTES = 64 * 1024 * 1024
MAX_RENDER_BYTES = 64 * 1024 * 1024
MAX_RENDER_META_BYTES = 4 * 1024 * 1024
MAX_RENDER_DIMENSION = 8192

OUTPUT_TYPES = {
    "png": ("image/png", b"\x89PNG\r\n\x1a\n"),
    "jpg": ("image/jpeg", b"\xff\xd8\xff"),
    "pdf": ("application/pdf", b"%PDF-"),
    "zip": ("application/zip", b"PK\x03\x04"),
}


def _encode_document(
    document: RenderDocument | bytes, *, raw: bytes | None = None
) -> tuple[bytes, RenderDocument]:
    if isinstance(document, bytes):
        raw = document
    elif raw is None:
        raw = document.model_dump_json().encode()
    if len(raw) > MAX_DOCUMENT_BYTES:
        raise ValueError("Document exceeds 16 MiB.")
    if isinstance(document, bytes):
        document = RenderDocument.model_validate_json(raw)
    document.validate_font_assets()
    document.validate_buffer_assets()
    total = len(raw) + sum(map(len, document.font_assets.values()))
    if total + sum(map(len, document.buffer_assets.values())) > MAX_DOCUMENT_PAYLOAD_BYTES:
        raise ValueError("Document payload exceeds 64 MiB.")
    return raw, document


def _encode_legend(
    document: LegendDocument | bytes, *, raw: bytes | None = None
) -> tuple[bytes, LegendDocument]:
    if isinstance(document, bytes):
        if len(document) > MAX_DOCUMENT_BYTES:
            raise ValueError("Legend document exceeds 16 MiB.")
        document = LegendDocument.model_validate_json(document)
        raw = document.model_dump_json().encode()
    elif raw is None:
        raw = document.model_dump_json().encode()
    if len(raw) > MAX_DOCUMENT_BYTES:
        raise ValueError("Legend document exceeds 16 MiB.")
    document.validate_font_assets()
    total = len(raw) + sum(map(len, document.font_assets.values()))
    if total > MAX_DOCUMENT_PAYLOAD_BYTES:
        raise ValueError("Legend payload exceeds 64 MiB.")
    return raw, document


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
    kind: Literal["crystal", "document", "legend"] = "crystal"
    projection: ProjectionMetadata | None = None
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
        *,
        kind: Literal["crystal", "document", "legend"] = "crystal",
        expected_width: int | None = None,
        expected_height: int | None = None,
        allow_expanded_frame: bool = False,
    ) -> RenderResult:
        meta = (
            raw_meta
            if isinstance(raw_meta, RenderMeta)
            else RenderMeta.model_validate_json(raw_meta)
        )
        if meta.kind != kind:
            raise ValueError("Unexpected render result kind.")
        if kind == "document":
            if output_format not in ("png", "pdf") or meta.resolvedSpec is not None:
                raise ValueError("Invalid document result.")
            projection = meta.projection
            if projection is None:
                raise ValueError("Missing document projection.")
            size = (expected_width, expected_height)
            if allow_expanded_frame:
                if (
                    meta.width is None
                    or meta.height is None
                    or expected_width is None
                    or expected_height is None
                    or meta.width < expected_width
                    or meta.height < expected_height
                    or meta.width > MAX_RENDER_DIMENSION
                    or meta.height > MAX_RENDER_DIMENSION
                    or (meta.width, meta.height) != (projection.widthPx, projection.heightPx)
                ):
                    raise ValueError("Expanded document dimensions do not match frame.")
            elif size != (meta.width, meta.height) or size != (
                projection.widthPx,
                projection.heightPx,
            ):
                raise ValueError("Document dimensions do not match frame.")
        elif kind == "legend":
            if (
                output_format not in ("png", "pdf")
                or meta.resolvedSpec is not None
                or meta.projection is not None
                or meta.width is None
                or meta.height is None
                or meta.width > MAX_RENDER_DIMENSION
                or meta.height > MAX_RENDER_DIMENSION
            ):
                raise ValueError("Invalid legend result.")
        expected, magic = OUTPUT_TYPES[output_format]
        if mime_type != expected or meta.mimeType != expected or not data.startswith(magic):
            raise ValueError(f"Expected {expected} content type and file signature.")
        for dimension in (meta.width, meta.height):
            if (dimension is None) != (output_format == "zip"):
                raise ValueError("Invalid dimensions for render output.")
        if include_resolved_spec and meta.resolvedSpec is None:
            raise ValueError("Missing resolvedSpec.")
        if meta.resolvedSpec is not None:
            resolved = FigureSpec.model_validate(meta.resolvedSpec)
            meta = meta.model_copy(update={"resolvedSpec": dump_figure_spec(resolved)})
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


def pack(metadata: bytes, data: bytes, *assets: bytes) -> bytes:
    if len(metadata) > MAX_ENVELOPE_BYTES:
        raise ValueError("Render metadata too large.")
    return b"".join((len(metadata).to_bytes(FRAME_HEADER), metadata, data, *assets))


def unpack(body: bytes) -> tuple[bytes, bytes]:
    size = int.from_bytes(body[:FRAME_HEADER])
    offset = FRAME_HEADER + size
    if not 0 < size <= MAX_ENVELOPE_BYTES or offset >= len(body):
        raise ValueError("Invalid render message length.")
    return body[FRAME_HEADER:offset], body[offset:]


class WorkerMeta(RenderMeta):
    backend: Literal["gpu", "software"]
    sceneWarnings: list[dict[str, Any]]


class _WorkerRequest(_RenderMessage):
    filename: str = Field(min_length=1, max_length=255, pattern=r"^[^/\\:\x00]+$")
    timeout: float = Field(gt=0)

    @field_validator("filename")
    @classmethod
    def _basename(cls, value: str) -> str:
        if value in (".", ".."):
            raise ValueError("Expected a basename.")
        return value


class CrystalWorkerRequest(_WorkerRequest):
    kind: Literal["crystal"]
    spec: dict[str, Any]
    strict: bool
    zip_output: bool
    include_resolved_spec: bool

    @field_validator("spec")
    @classmethod
    def _spec(cls, value: dict) -> dict:
        FigureSpec.model_validate(value)
        return value


class FontEntry(_RenderMessage):
    sha256: FontId
    size: PositiveInt = Field(le=MAX_FONT_BYTES)


class BufferEntry(_RenderMessage):
    sha256: AssetId
    size: PositiveInt = Field(le=MAX_BUFFER_BYTES)


class DocumentWorkerRequest(_WorkerRequest):
    kind: Literal["document"]
    documentSize: PositiveInt = Field(le=MAX_DOCUMENT_BYTES)
    fonts: list[FontEntry] = Field(max_length=MAX_FONTS)
    buffers: list[BufferEntry] = Field(default_factory=list, max_length=MAX_BUFFERS)

    @model_validator(mode="after")
    def _check_manifest(self) -> Self:
        if len({font.sha256 for font in self.fonts}) != len(self.fonts):
            raise ValueError("Duplicate font in manifest.")
        if sum(font.size for font in self.fonts) > MAX_TOTAL_FONT_BYTES:
            raise ValueError("Total custom font size exceeds 32 MiB.")
        if len({entry.sha256 for entry in self.buffers}) != len(self.buffers):
            raise ValueError("Duplicate buffer in manifest.")
        if sum(entry.size for entry in self.buffers) > MAX_TOTAL_BUFFER_BYTES:
            raise ValueError("Total buffer size exceeds 32 MiB.")
        if self.payload_size > MAX_DOCUMENT_PAYLOAD_BYTES:
            raise ValueError("Document payload exceeds 64 MiB.")
        return self

    @property
    def payload_size(self) -> int:
        return self.documentSize + sum(entry.size for entry in (*self.fonts, *self.buffers))

    def decode_raw(self, payload: bytes) -> tuple[bytes, RenderDocument]:
        if len(payload) != self.payload_size:
            raise ValueError("Payload length does not match the document and asset manifest.")
        offset = self.documentSize
        raw = payload[:offset]
        document = RenderDocument.model_validate_json(raw)
        assets = {}
        for font in self.fonts:
            assets[font.sha256] = payload[offset : offset + font.size]
            offset += font.size
        buffers = {}
        for entry in self.buffers:
            buffers[entry.sha256] = payload[offset : offset + entry.size]
            offset += entry.size
        return raw, document.with_font_assets(assets).with_buffer_assets(buffers)

    def decode(self, payload: bytes) -> RenderDocument:
        return self.decode_raw(payload)[1]


class LegendWorkerRequest(_WorkerRequest):
    kind: Literal["legend"]
    documentSize: PositiveInt = Field(le=MAX_DOCUMENT_BYTES)
    fonts: list[FontEntry] = Field(default_factory=list, max_length=MAX_FONTS)

    @model_validator(mode="after")
    def _check_manifest(self) -> Self:
        if len({font.sha256 for font in self.fonts}) != len(self.fonts):
            raise ValueError("Duplicate font in manifest.")
        if sum(font.size for font in self.fonts) > MAX_TOTAL_FONT_BYTES:
            raise ValueError("Total custom font size exceeds 32 MiB.")
        if self.payload_size > MAX_DOCUMENT_PAYLOAD_BYTES:
            raise ValueError("Legend payload exceeds 64 MiB.")
        return self

    @property
    def payload_size(self) -> int:
        return self.documentSize + sum(entry.size for entry in self.fonts)

    def decode_raw(self, payload: bytes) -> tuple[bytes, LegendDocument]:
        if len(payload) != self.payload_size:
            raise ValueError("Payload length does not match the legend and font manifest.")
        offset = self.documentSize
        raw = payload[:offset]
        document = LegendDocument.model_validate_json(raw)
        assets = {}
        for font in self.fonts:
            assets[font.sha256] = payload[offset : offset + font.size]
            offset += font.size
        return raw, document.with_font_assets(assets)

    def decode(self, payload: bytes) -> LegendDocument:
        return self.decode_raw(payload)[1]


WorkerRequest = Annotated[
    CrystalWorkerRequest | DocumentWorkerRequest | LegendWorkerRequest,
    Field(discriminator="kind"),
]
WORKER_REQUEST = TypeAdapter(WorkerRequest)
