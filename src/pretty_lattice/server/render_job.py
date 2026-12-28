from __future__ import annotations

import json
import secrets
from concurrent.futures import Future, InvalidStateError
from dataclasses import dataclass, field
from threading import Event

from pretty_lattice.render_protocol import OUTPUT_TYPES as OUTPUT_TYPES
from pretty_lattice.render_protocol import RenderError as RenderError
from pretty_lattice.render_protocol import RenderMeta as RenderMeta
from pretty_lattice.render_protocol import RenderResult
from pretty_lattice.render_protocol import RenderWarning as RenderWarning
from pretty_lattice.server.render_cache import SceneSnapshot


@dataclass(frozen=True)
class RenderJob:
    """Immutable wire snapshot with one atomic completion shared by HTTP and CLI threads."""

    payload: bytes = field(repr=False)
    output_format: str
    include_resolved_spec: bool
    cancelled: Event | None = field(default=None, repr=False)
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
        cancelled: Event | None = None,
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
            cancelled=cancelled,
        )

    def validate_result(self, data: bytes, mime_type: str, raw_meta: bytes) -> RenderResult:
        return RenderResult.validate(
            data, mime_type, raw_meta, self.output_format, self.include_resolved_spec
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
