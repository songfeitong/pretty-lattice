from __future__ import annotations

import json
from email.parser import BytesParser
from email.policy import default as default_email_policy
from urllib.parse import unquote

from fastapi import APIRouter, Header, HTTPException, Query, Request
from fastapi.responses import JSONResponse, Response

from pretty_lattice.server.launch_session import LaunchSession, verify_launch_token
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

# Allowance for multipart framing and structured JSON cutoff overrides beyond the file payload.
MAX_MULTIPART_OVERHEAD_BYTES = 1 * 1024 * 1024
_UNIQUE_MULTIPART_FIELDS = frozenset({"file", "filename", "bondCutoffOverrides", "metadata"})

router = APIRouter()
launch_session_router = APIRouter()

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
        headers=_NO_STORE_HEADERS,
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
        raise HTTPException(
            status_code=400,
            detail={"message": "Malformed multipart structure upload."},
        )
    try:
        header_prefix = (
            f"Content-Type: {content_type}\r\nMIME-Version: 1.0\r\n\r\n".encode("latin-1")
        )
    except UnicodeEncodeError as exc:
        raise HTTPException(
            status_code=400,
            detail={"message": "Malformed multipart structure upload."},
        ) from exc

    message = BytesParser(policy=default_email_policy).parsebytes(header_prefix + raw_body)
    if not message.is_multipart() or _has_email_defects(message):
        raise HTTPException(
            status_code=400,
            detail={"message": "Malformed multipart structure upload."},
        )

    file_payload: bytes | None = None
    part_filename: str | None = None
    explicit_filename: str | None = None
    form_cutoff_overrides: str | None = None
    metadata_raw: str | None = None
    seen_fields: set[str] = set()

    for part in message.iter_parts():
        if _has_email_defects(part):
            raise HTTPException(
                status_code=400,
                detail={"message": "Malformed multipart structure upload."},
            )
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
            raise HTTPException(
                status_code=400,
                detail={"message": "Malformed multipart structure upload."},
            )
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
        raise HTTPException(
            status_code=413,
            detail={
                "code": "upload-too-large",
                "message": STRUCTURE_FILE_TOO_LARGE_MESSAGE,
            },
        )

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


async def _read_bounded_body(request: Request, *, max_bytes: int) -> bytes:
    content_length = request.headers.get("content-length")
    if content_length is not None:
        try:
            upload_size = int(content_length)
        except ValueError:
            upload_size = None
        if upload_size is not None and upload_size > max_bytes:
            raise HTTPException(
                status_code=413,
                detail={
                    "code": "upload-too-large",
                    "message": STRUCTURE_FILE_TOO_LARGE_MESSAGE,
                },
            )

    payload = bytearray()
    async for chunk in request.stream():
        if len(payload) + len(chunk) > max_bytes:
            raise HTTPException(
                status_code=413,
                detail={
                    "code": "upload-too-large",
                    "message": STRUCTURE_FILE_TOO_LARGE_MESSAGE,
                },
            )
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
