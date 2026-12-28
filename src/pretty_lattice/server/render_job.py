from __future__ import annotations

import json
import secrets
from concurrent.futures import Future, InvalidStateError
from dataclasses import dataclass, field
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, PositiveInt

from pretty_lattice.figure_spec import parse_figure_spec
from pretty_lattice.server.render_cache import SceneSnapshot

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


@dataclass(frozen=True)
class RenderJob:
    """Immutable wire snapshot with one atomic completion shared by HTTP and CLI threads."""

    payload: bytes = field(repr=False)
    output_format: str
    include_resolved_spec: bool
    token: str = field(default_factory=lambda: secrets.token_urlsafe(32), init=False, repr=False)
    _completion: Future[RenderResult | RenderError] = field(
        default_factory=Future, init=False, repr=False
    )

    @classmethod
    def create(
        cls,
        *,
        file_name: str,
        source_sha256: str,
        scene: dict | SceneSnapshot,
        spec: dict,
        strict: bool = False,
        zip_output: bool = False,
        fit_to_aspect: bool = False,
        include_resolved_spec: bool = False,
    ) -> RenderJob:
        payload = {
            "fileName": file_name,
            "sourceSha256": source_sha256,
            "scene": scene,
            "spec": spec,
            "strict": strict,
            "outputKind": "zip" if zip_output else "single",
            "fitToAspect": fit_to_aspect,
            "includeResolvedSpec": include_resolved_spec,
        }
        if isinstance(scene, SceneSnapshot):
            # Keep cache hits in wire form, even for multi-megabyte scenes.
            del payload["scene"]
            metadata = json.dumps(payload, allow_nan=False, separators=(",", ":")).encode()
            encoded = b"".join((metadata[:-1], b',"scene":', scene.payload, b"}"))
        else:
            encoded = json.dumps(payload, allow_nan=False, separators=(",", ":")).encode()
        return cls(
            payload=encoded,
            output_format="zip" if zip_output else spec.get("export", {}).get("format", "png"),
            include_resolved_spec=include_resolved_spec,
        )

    def validate_result(self, data: bytes, mime_type: str, raw_meta: bytes) -> RenderResult:
        meta = RenderMeta.model_validate_json(raw_meta)
        expected, magic = OUTPUT_TYPES[self.output_format]
        if mime_type != expected or meta.mimeType != expected or not data.startswith(magic):
            raise ValueError(f"Expected {expected} content type and file signature.")
        for dimension in (meta.width, meta.height):
            if (dimension is None) != (self.output_format == "zip"):
                raise ValueError("Invalid dimensions for render output.")
        if self.include_resolved_spec and meta.resolvedSpec is None:
            raise ValueError("Missing resolvedSpec.")
        if meta.resolvedSpec is not None:
            if "version" not in meta.resolvedSpec:
                raise ValueError("Missing resolvedSpec.version.")
            parse_figure_spec(meta.resolvedSpec)
        return RenderResult(data, meta)

    def done(self) -> bool:
        return self._completion.done()

    def submit(self, outcome: RenderResult | RenderError) -> bool:
        try:
            self._completion.set_result(outcome)
        except InvalidStateError:
            return False
        return True

    def cancel(self) -> None:
        self._completion.cancel()

    def wait(self, timeout: float) -> RenderResult | RenderError:
        return self._completion.result(timeout=timeout)
