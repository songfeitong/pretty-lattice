from __future__ import annotations

import json
import secrets
from collections.abc import Mapping
from concurrent.futures import Future, InvalidStateError
from dataclasses import dataclass, field
from threading import Event
from types import MappingProxyType
from typing import Literal

from pretty_lattice.render_document import LegendDocument, RenderDocument
from pretty_lattice.render_protocol import OUTPUT_TYPES as OUTPUT_TYPES
from pretty_lattice.render_protocol import RenderError as RenderError
from pretty_lattice.render_protocol import RenderMeta as RenderMeta
from pretty_lattice.render_protocol import RenderResult, _encode_document, _encode_legend
from pretty_lattice.render_protocol import RenderWarning as RenderWarning
from pretty_lattice.server.render_cache import SceneSnapshot


@dataclass(frozen=True)
class RenderJob:
    """Immutable wire snapshot with one atomic completion shared by HTTP and CLI threads."""

    payload: bytes = field(repr=False)
    output_format: str
    include_resolved_spec: bool
    cancelled: Event | None = field(default=None, repr=False)
    kind: Literal["crystal", "document", "legend"] = "crystal"
    expected_width: int | None = None
    expected_height: int | None = None
    allow_expanded_frame: bool = False
    buffer_assets: Mapping[str, bytes] = field(
        default_factory=lambda: MappingProxyType({}), repr=False
    )
    font_assets: Mapping[str, bytes] = field(
        default_factory=lambda: MappingProxyType({}), repr=False
    )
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
        include_resolved_spec: bool = False,
        cancelled: Event | None = None,
    ) -> RenderJob:
        payload = {
            "kind": "crystal",
            "fileName": file_name,
            "sourceSha256": source_sha256,
            "scene": scene,
            "spec": spec,
            "strict": strict,
            "outputKind": "zip" if zip_output else "single",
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
            cancelled=cancelled,
        )

    @classmethod
    def from_document(
        cls,
        *,
        file_name: str,
        document_bytes: bytes,
        output_format: Literal["png", "pdf"],
        cancelled: Event | None = None,
    ) -> RenderJob:
        job = cls.document(document_bytes, file_name=file_name, cancelled=cancelled)
        if job.output_format != output_format:
            raise ValueError("Document export format does not match output format.")
        return job

    @classmethod
    def document(
        cls,
        document: bytes | RenderDocument,
        *,
        file_name: str,
        cancelled: Event | None = None,
        raw_document: bytes | None = None,
    ) -> RenderJob:
        raw, document = _encode_document(document, raw=raw_document)
        header = json.dumps({"kind": "document", "fileName": file_name}, separators=(",", ":"))
        return cls(
            payload=b"".join((header[:-1].encode(), b',"document":', raw, b"}")),
            output_format=document.export.format,
            include_resolved_spec=False,
            cancelled=cancelled,
            kind="document",
            expected_width=document.frame.widthPx,
            expected_height=document.frame.heightPx,
            allow_expanded_frame=document.legend is not None,
            buffer_assets=MappingProxyType(dict(document.buffer_assets)),
            font_assets=MappingProxyType(dict(document.font_assets)),
        )

    @classmethod
    def legend(
        cls,
        document: bytes | LegendDocument,
        *,
        file_name: str,
        cancelled: Event | None = None,
        raw_document: bytes | None = None,
    ) -> RenderJob:
        raw, document = _encode_legend(document, raw=raw_document)
        header = json.dumps({"kind": "legend", "fileName": file_name}, separators=(",", ":"))
        return cls(
            payload=b"".join((header[:-1].encode(), b',"document":', raw, b"}")),
            output_format=document.export.format,
            include_resolved_spec=False,
            cancelled=cancelled,
            kind="legend",
            font_assets=MappingProxyType(dict(document.font_assets)),
        )

    def validate_result(self, data: bytes, mime_type: str, raw_meta: bytes) -> RenderResult:
        return RenderResult.validate(
            data,
            mime_type,
            raw_meta,
            self.output_format,
            self.include_resolved_spec,
            kind=self.kind,
            expected_width=self.expected_width,
            expected_height=self.expected_height,
            allow_expanded_frame=self.allow_expanded_frame,
        )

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
