from __future__ import annotations

import hmac
import json
import re
from email.parser import BytesParser, HeaderParser
from email.policy import default as default_email_policy
from typing import TYPE_CHECKING
from urllib.parse import unquote

from fastapi import APIRouter, Header, HTTPException, Query, Request
from fastapi.responses import JSONResponse, Response

from pretty_lattice._buffers import ASSET_PATTERN
from pretty_lattice.render_protocol import MAX_RENDER_BYTES, MAX_RENDER_META_BYTES
from pretty_lattice.server.launch_session import LaunchSession, verify_launch_token
from pretty_lattice.server.prewarm import LaunchPreviewHTTPError, run_launch_session_preview
from pretty_lattice.server.render_job import RenderError, RenderJob, RenderResult
from pretty_lattice.structures.preview_limits import (
    MAX_STRUCTURE_UPLOAD_BYTES,
    STRUCTURE_FILE_TOO_LARGE_MESSAGE,
)
from pretty_lattice.structures.schema import (
    CustomBondRecalculationError,
    InvalidBondCutoffOverridesError,
    UnsupportedBondAlgorithmError,
    normalize_bond_algorithm,
    parse_bond_cutoff_overrides,
)

if TYPE_CHECKING:
    from pretty_lattice.server.render_session import RenderSession

# Allowance for multipart framing and structured JSON cutoff overrides beyond the file payload.
MAX_MULTIPART_OVERHEAD_BYTES = 1 * 1024 * 1024
_UNIQUE_MULTIPART_FIELDS = frozenset({"file", "filename", "bondCutoffOverrides", "metadata"})

router = APIRouter()
launch_session_router = APIRouter()
render_router = APIRouter(prefix="/render-job")
worker_router = APIRouter(prefix="/render-worker")
_MAX_PART_HEADERS = 8192

_NO_STORE_HEADERS = {"Cache-Control": "no-store"}


def _require_launch_session(
    request: Request,
    launch_token: str | None,
) -> LaunchSession:
    session = getattr(request.app.state, "launch_session", None)
    if not isinstance(session, LaunchSession):
        raise HTTPException(status_code=404, detail="Not Found")
    if not verify_launch_token(session, launch_token):
        raise HTTPException(
            status_code=403,
            detail={"message": "Invalid or missing launch token."},
            headers=_NO_STORE_HEADERS,
        )
    return session


@launch_session_router.get("/launch-session")
async def get_launch_session(
    request: Request,
    launch_token: str | None = Header(
        default=None,
        alias="x-pretty-lattice-launch-token",
    ),
) -> JSONResponse:
    session = _require_launch_session(request, launch_token)
    return JSONResponse(
        content={
            "fileName": session.file_name,
            "sourceSha256": session.source_sha256,
            "spec": session.spec_dict,
            "strict": session.strict,
        },
        headers={**_NO_STORE_HEADERS, "X-Pretty-Lattice-Launch-Preview": "1"},
    )


@launch_session_router.get("/launch-session/file")
async def get_launch_session_file(
    request: Request,
    launch_token: str | None = Header(
        default=None,
        alias="x-pretty-lattice-launch-token",
    ),
) -> Response:
    session = _require_launch_session(request, launch_token)
    return Response(
        content=session.payload,
        media_type="application/octet-stream",
        headers=_NO_STORE_HEADERS,
    )


@launch_session_router.get("/launch-session/preview")
async def get_launch_session_preview(
    request: Request,
    launch_token: str | None = Header(
        default=None,
        alias="x-pretty-lattice-launch-token",
    ),
) -> JSONResponse:
    session = _require_launch_session(request, launch_token)
    try:
        prewarm = getattr(request.app.state, "launch_preview_prewarm", None)
        if prewarm is not None:
            try:
                hit, scene = await prewarm.consume()
            finally:
                if (
                    prewarm.consumed
                    and getattr(request.app.state, "launch_preview_prewarm", None) is prewarm
                ):
                    request.app.state.launch_preview_prewarm = None
        else:
            hit, scene = False, None

        if not hit:
            scene = await run_launch_session_preview(
                session,
                cache=getattr(request.app.state, "structure_cache", None),
                limiter=getattr(request.app.state, "preview_limiter", None),
            )
    except LaunchPreviewHTTPError as exc:
        raise HTTPException(
            status_code=exc.status_code,
            detail=exc.detail,
            headers=_NO_STORE_HEADERS,
        ) from exc
    return JSONResponse(content=scene, headers=_NO_STORE_HEADERS)


@router.get("/health")
async def health() -> dict[str, str]:
    return {"status": "ok"}


@router.post("/structure-preview")
async def create_structure_preview(
    request: Request,
    bond_algorithm: str | None = Query(default=None, alias="bondAlgorithm"),
    include_connectivity: bool | None = Query(default=None, alias="includeConnectivity"),
    bond_cutoff_overrides: str | None = Header(
        default=None,
        alias="x-pretty-lattice-bond-cutoff-overrides",
    ),
) -> dict[str, object]:
    try:
        normalized_bond_algorithm = normalize_bond_algorithm(bond_algorithm)
    except UnsupportedBondAlgorithmError as exc:
        raise HTTPException(status_code=400, detail={"message": str(exc)}) from exc

    payload, filename, raw_cutoff_overrides = await _extract_upload(
        request,
        header_cutoff_overrides=bond_cutoff_overrides,
    )
    try:
        normalized_cutoff_overrides = parse_bond_cutoff_overrides(raw_cutoff_overrides)
    except InvalidBondCutoffOverridesError as exc:
        raise HTTPException(status_code=400, detail={"message": str(exc)}) from exc

    prewarm = getattr(request.app.state, "launch_preview_prewarm", None)
    if prewarm is not None:
        prewarm.discard_if_idle()
        if prewarm.consumed:
            request.app.state.launch_preview_prewarm = None

    StructureReadError, PreviewLimitExceeded, create_preview = _structure_preview_dependencies()
    cache = getattr(request.app.state, "structure_cache", None)
    limiter = getattr(request.app.state, "preview_limiter", None)
    try:
        return await create_preview(
            payload,
            filename=filename,
            bond_algorithm=normalized_bond_algorithm,
            bond_cutoff_overrides=normalized_cutoff_overrides,
            include_connectivity=include_connectivity,
            cache=cache,
            limiter=limiter,
        )
    except StructureReadError as exc:
        raise HTTPException(status_code=400, detail={"message": str(exc)}) from exc
    except InvalidBondCutoffOverridesError as exc:
        raise HTTPException(status_code=400, detail={"message": str(exc)}) from exc
    except CustomBondRecalculationError as exc:
        raise HTTPException(
            status_code=422,
            detail={"code": "bond-recalculation-failed", "message": str(exc)},
        ) from exc
    except PreviewLimitExceeded as exc:
        raise HTTPException(
            status_code=413,
            detail={"code": exc.code, "message": str(exc)},
        ) from exc


def _malformed_multipart() -> HTTPException:
    return HTTPException(
        status_code=400,
        detail={"message": "Malformed multipart structure upload."},
    )


def _upload_too_large(message: str) -> HTTPException:
    return HTTPException(status_code=413, detail={"code": "upload-too-large", "message": message})


async def _extract_upload(
    request: Request,
    *,
    header_cutoff_overrides: str | None,
) -> tuple[bytes, str, str | None]:
    content_type = request.headers.get("content-type", "")
    if content_type.lower().startswith("multipart/form-data"):
        return await _extract_multipart_upload(
            request,
            content_type=content_type,
            header_cutoff_overrides=header_cutoff_overrides,
        )

    payload = await _read_bounded_body(request, max_bytes=MAX_STRUCTURE_UPLOAD_BYTES)
    return payload, _uploaded_filename(request), header_cutoff_overrides


async def _extract_multipart_upload(
    request: Request,
    *,
    content_type: str,
    header_cutoff_overrides: str | None,
) -> tuple[bytes, str, str | None]:
    raw_body = await _read_bounded_body(
        request,
        max_bytes=MAX_STRUCTURE_UPLOAD_BYTES + MAX_MULTIPART_OVERHEAD_BYTES,
    )
    if "\r" in content_type or "\n" in content_type:
        raise _malformed_multipart()
    try:
        header_prefix = (
            f"Content-Type: {content_type}\r\nMIME-Version: 1.0\r\n\r\n".encode("latin-1")
        )
    except UnicodeEncodeError as exc:
        raise _malformed_multipart() from exc

    message = BytesParser(policy=default_email_policy).parsebytes(header_prefix + raw_body)
    if not message.is_multipart() or _has_email_defects(message):
        raise _malformed_multipart()

    file_payload: bytes | None = None
    part_filename: str | None = None
    explicit_filename: str | None = None
    form_cutoff_overrides: str | None = None
    metadata_raw: str | None = None
    seen_fields: set[str] = set()

    for part in message.iter_parts():
        if _has_email_defects(part):
            raise _malformed_multipart()
        field_name = part.get_param("name", header="content-disposition")
        if isinstance(field_name, str) and field_name in _UNIQUE_MULTIPART_FIELDS:
            if field_name in seen_fields:
                raise HTTPException(
                    status_code=400,
                    detail={
                        "message": f"Multipart upload contains duplicate '{field_name}' parts."
                    },
                )
            seen_fields.add(field_name)
        raw_part = part.get_payload(decode=True)
        if _has_email_defects(part):
            raise _malformed_multipart()
        part_bytes = raw_part if isinstance(raw_part, bytes) else b""
        if field_name == "file":
            file_payload = part_bytes
            part_filename = part.get_filename()
        elif field_name == "filename":
            explicit_filename = _decode_utf8_field(part_bytes, field_name="filename")
        elif field_name == "bondCutoffOverrides":
            form_cutoff_overrides = _decode_utf8_field(
                part_bytes, field_name="bondCutoffOverrides"
            )
        elif field_name == "metadata":
            metadata_raw = _decode_utf8_field(part_bytes, field_name="metadata")

    if file_payload is None:
        raise HTTPException(
            status_code=400,
            detail={"message": "Multipart upload is missing the 'file' part."},
        )
    if len(file_payload) > MAX_STRUCTURE_UPLOAD_BYTES:
        raise _upload_too_large(STRUCTURE_FILE_TOO_LARGE_MESSAGE)

    metadata_filename: str | None = None
    metadata_overrides: str | None = None
    if metadata_raw:
        try:
            metadata = json.loads(metadata_raw)
        except (json.JSONDecodeError, ValueError) as exc:
            raise HTTPException(
                status_code=400,
                detail={"message": "Upload metadata must be a JSON object."},
            ) from exc
        if not isinstance(metadata, dict):
            raise HTTPException(
                status_code=400,
                detail={"message": "Upload metadata must be a JSON object."},
            )
        if isinstance(metadata.get("filename"), str) and metadata["filename"].strip():
            metadata_filename = metadata["filename"]
        if "bondCutoffOverrides" in metadata and metadata["bondCutoffOverrides"] is not None:
            raw_override_value = metadata["bondCutoffOverrides"]
            try:
                metadata_overrides = (
                    raw_override_value
                    if isinstance(raw_override_value, str)
                    else json.dumps(raw_override_value)
                )
            except (TypeError, ValueError) as exc:
                raise HTTPException(
                    status_code=400,
                    detail={"message": "Upload metadata bondCutoffOverrides is invalid."},
                ) from exc

    filename = (
        explicit_filename
        or metadata_filename
        or part_filename
        or _uploaded_filename(request)
    )
    overrides = (
        form_cutoff_overrides
        if form_cutoff_overrides is not None
        else (
            metadata_overrides
            if metadata_overrides is not None
            else header_cutoff_overrides
        )
    )
    return file_payload, filename, overrides


def _has_email_defects(message_obj: object) -> bool:
    if getattr(message_obj, "defects", None):
        return True
    values_fn = getattr(message_obj, "values", None)
    if callable(values_fn):
        for header in values_fn():
            if getattr(header, "defects", None):
                return True
    return False


def _decode_utf8_field(raw: bytes, *, field_name: str) -> str:
    try:
        return raw.decode("utf-8")
    except UnicodeDecodeError as exc:
        raise HTTPException(
            status_code=400,
            detail={"message": f"Multipart field '{field_name}' must be valid UTF-8."},
        ) from exc


async def _read_bounded_body(
    request: Request, *, max_bytes: int, message: str = STRUCTURE_FILE_TOO_LARGE_MESSAGE
) -> bytes:
    content_length = request.headers.get("content-length")
    if content_length is not None:
        try:
            upload_size = int(content_length)
        except ValueError:
            upload_size = None
        if upload_size is not None and upload_size > max_bytes:
            raise _upload_too_large(message)

    payload = bytearray()
    async for chunk in request.stream():
        if len(payload) + len(chunk) > max_bytes:
            raise _upload_too_large(message)
        payload.extend(chunk)
    return bytes(payload)


def _uploaded_filename(request: Request) -> str:
    encoded_name = request.headers.get("x-pretty-lattice-filename")
    if encoded_name:
        return unquote(encoded_name)
    return "uploaded structure"


def _structure_preview_dependencies():
    from pretty_lattice.server.preview_service import create_structure_preview
    from pretty_lattice.structures.preview_limits import PreviewLimitExceeded
    from pretty_lattice.structures.readers import StructureReadError

    return StructureReadError, PreviewLimitExceeded, create_structure_preview


def _require_worker(request: Request) -> RenderSession:
    session: RenderSession = request.app.state.render_session
    token = request.headers.get("x-pretty-lattice-session-token", "")
    if not hmac.compare_digest(token.encode(), session.token.encode()):
        raise HTTPException(403, "Invalid or missing session token.", headers=_NO_STORE_HEADERS)
    return session


@worker_router.get("/next-job")
def next_render_job(request: Request) -> Response:
    session = _require_worker(request)
    job = session.next_job()
    if job is None:
        if session.closing:
            return JSONResponse({"shutdown": True}, status_code=410, headers=_NO_STORE_HEADERS)
        return Response(status_code=204, headers=_NO_STORE_HEADERS)
    # Embed the immutable JSON snapshot without parsing and re-encoding a large scene.
    envelope = b"".join((b'{"jobToken":"', job.token.encode(), b'","job":', job.payload, b"}"))
    return Response(envelope, media_type="application/json", headers=_NO_STORE_HEADERS)


def _require_worker_job(request: Request, job_token: str) -> RenderJob:
    session = _require_worker(request)
    _check_render_token(request, job_token)
    if session.closing:
        raise HTTPException(410, "Render session closed.", headers=_NO_STORE_HEADERS)
    job = session.active_job()
    if job is None or job.token != job_token or job.done():
        raise HTTPException(409, "Render job is not active.", headers=_NO_STORE_HEADERS)
    return job


def _check_render_token(request: Request, expected: str) -> None:
    token = request.headers.get("x-pretty-lattice-render-token", "")
    if not hmac.compare_digest(token.encode(), expected.encode()):
        raise HTTPException(403, "Invalid or missing render token.", headers=_NO_STORE_HEADERS)


def _require_render_job(request: Request) -> RenderJob:
    job: RenderJob = request.app.state.render_job
    _check_render_token(request, job.token)
    if job.done():
        raise HTTPException(409, "Render job already closed.", headers=_NO_STORE_HEADERS)
    return job


def _submit(job: RenderJob, outcome: RenderResult | RenderError) -> Response:
    if not job.submit(outcome):
        raise HTTPException(409, "Render job already closed.", headers=_NO_STORE_HEADERS)
    return Response(status_code=204, headers=_NO_STORE_HEADERS)


@render_router.get("")
async def get_render_job(request: Request) -> Response:
    job = _require_render_job(request)
    return Response(job.payload, media_type="application/json", headers=_NO_STORE_HEADERS)


def _asset_response(assets, sha256: str) -> Response:
    if not re.fullmatch(ASSET_PATTERN, sha256) or sha256 not in assets:
        raise HTTPException(404, "Asset not found.", headers=_NO_STORE_HEADERS)
    return Response(
        assets[sha256], media_type="application/octet-stream", headers=_NO_STORE_HEADERS
    )


@render_router.get("/fonts/{sha256}")
async def get_render_font(request: Request, sha256: str) -> Response:
    return _asset_response(_require_render_job(request).font_assets, sha256)


@worker_router.get("/jobs/{job_token}/fonts/{sha256}")
async def get_worker_font(request: Request, job_token: str, sha256: str) -> Response:
    return _asset_response(_require_worker_job(request, job_token).font_assets, sha256)


@render_router.get("/buffers/{sha256}")
async def get_render_buffer(request: Request, sha256: str) -> Response:
    return _asset_response(_require_render_job(request).buffer_assets, sha256)


@worker_router.get("/jobs/{job_token}/buffers/{sha256}")
async def get_worker_buffer(request: Request, job_token: str, sha256: str) -> Response:
    return _asset_response(_require_worker_job(request, job_token).buffer_assets, sha256)


@render_router.post("/error")
async def post_render_error(request: Request) -> Response:
    return await _receive_error(request, _require_render_job(request))


@worker_router.post("/jobs/{job_token}/error")
async def post_worker_error(request: Request, job_token: str) -> Response:
    return await _receive_error(request, _require_worker_job(request, job_token))


async def _receive_error(request: Request, job: RenderJob) -> Response:
    if (
        request.headers.get("content-type", "").partition(";")[0].strip().lower()
        != "application/json"
    ):
        raise HTTPException(400, "Expected application/json.")
    body = await _read_bounded_body(request, max_bytes=65536, message="Render error too large.")
    try:
        error = RenderError.model_validate_json(body)
    except ValueError as exc:
        raise HTTPException(400, "Invalid render error.") from exc
    return _submit(job, error)


@render_router.post("/result")
async def post_render_result(request: Request) -> Response:
    return await _receive_result(request, _require_render_job(request))


@worker_router.post("/jobs/{job_token}/result")
async def post_worker_result(request: Request, job_token: str) -> Response:
    return await _receive_result(request, _require_worker_job(request, job_token))


async def _receive_result(request: Request, job: RenderJob) -> Response:
    content_type = request.headers.get("content-type", "")
    body = await _read_bounded_body(
        request,
        max_bytes=MAX_RENDER_BYTES + MAX_RENDER_META_BYTES + 3 * _MAX_PART_HEADERS,
        message="Render upload too large.",
    )
    try:
        data, mime_type, meta = _render_parts(content_type, body)
        result = job.validate_result(data, mime_type, meta)
    except ValueError as exc:
        raise HTTPException(400, f"Invalid render result: {exc}") from exc
    return _submit(job, result)


def _render_parts(content_type: str, body: bytes) -> tuple[bytes, str, bytes]:
    # Parse headers only. Email payload decoding can transform binary data and
    # allocate an unbounded number of nested MIME messages or individual lines.
    if "\r" in content_type or "\n" in content_type:
        raise ValueError("Invalid Content-Type.")
    parser = HeaderParser(policy=default_email_policy)
    header = parser.parsestr(f"Content-Type: {content_type}\r\n\r\n")
    boundary = header.get_boundary() or ""
    if (
        header.get_content_type() != "multipart/form-data"
        or _has_email_defects(header)
        or not re.fullmatch(r"[a-zA-Z0-9'()+_,./:=?-]{1,70}", boundary)
    ):
        raise ValueError("Expected multipart/form-data with a valid boundary.")
    marker = b"--" + boundary.encode("ascii")
    if not body.startswith(marker + b"\r\n"):
        raise ValueError("Missing opening boundary.")
    parts: dict[str, bytes] = {}
    mime_type = ""
    offset = len(marker)
    for _ in range(2):
        if not body.startswith(b"\r\n", offset):
            raise ValueError("Missing multipart field.")
        offset += 2
        start = body.find(b"\r\n\r\n", offset, offset + _MAX_PART_HEADERS)
        if start < 0:
            raise ValueError("Missing part headers.")
        part = parser.parsestr(body[offset : start + 4].decode("utf-8"))
        name = part.get_param("name", header="content-disposition")
        if (
            _has_email_defects(part)
            or part.get_content_disposition() != "form-data"
            or len(part.get_all("content-disposition", [])) != 1
            or len(part.get_all("content-type", [])) > 1
            or "content-transfer-encoding" in part
            or name not in ("file", "meta")
            or name in parts
        ):
            raise ValueError("Expected exactly one file and one meta field.")
        start += 4
        end = body.find(b"\r\n" + marker, start)
        if end < 0:
            raise ValueError("Missing closing boundary.")
        if name == "file":
            mime_type = part.get_content_type()
        limit = MAX_RENDER_BYTES if name == "file" else MAX_RENDER_META_BYTES
        if end - start > limit:
            raise HTTPException(413, f"Render {name} too large.")
        parts[name] = body[start:end]
        offset = end + 2 + len(marker)
    if body[offset:] not in (b"--", b"--\r\n"):
        raise ValueError("Invalid closing boundary or extra fields.")
    return parts["file"], mime_type, parts["meta"]
