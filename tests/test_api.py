from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

import pytest
from httpx import ASGITransport, AsyncClient
from pymatgen.core import Lattice, Structure

import pretty_lattice.server.app as app_module
import pretty_lattice.server.prewarm as prewarm_module
import pretty_lattice.server.static as static_module
import pretty_lattice.structures.connectivity as connectivity_module
from pretty_lattice import __version__
from pretty_lattice.server.app import create_app, resolve_static_root
from pretty_lattice.server.launch_session import create_launch_session

FIXTURE_DIR = Path(__file__).parent / "fixtures" / "structures"


def _preview_client() -> AsyncClient:
    return AsyncClient(transport=ASGITransport(app=create_app()), base_url="http://testserver")


@pytest.mark.anyio
async def test_health_endpoint() -> None:
    app = create_app()
    assert app.version == __version__
    assert app.state.structure_cache is not create_app().state.structure_cache

    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://testserver"
    ) as client:
        response = await client.get("/api/health")

        assert response.status_code == 200
        assert response.json() == {"status": "ok"}


def test_routes_import_defers_structure_preview_stack() -> None:
    result = subprocess.run(
        [
            sys.executable,
            "-c",
            (
                "import sys; "
                "import pretty_lattice.server.routes; "
                "import pretty_lattice.server.app; "
                "print('pretty_lattice.structures.readers' in sys.modules); "
                "print('pretty_lattice.structures.scene_builder' in sys.modules)"
            ),
        ],
        check=True,
        capture_output=True,
        text=True,
    )

    assert result.stdout.splitlines() == ["False", "False"]


def test_structure_prewarm_imports_preview_modules(monkeypatch) -> None:
    imported_modules: list[str] = []

    def import_module(module_name: str) -> object:
        imported_modules.append(module_name)
        return object()

    monkeypatch.setattr(prewarm_module.importlib, "import_module", import_module)

    prewarm_module.prewarm_structure_preview_dependencies()

    assert imported_modules == list(prewarm_module.STRUCTURE_PREWARM_MODULES)


def test_structure_prewarm_reports_import_failure(monkeypatch, caplog) -> None:
    def fail_to_prewarm() -> None:
        raise RuntimeError("backend import failed")

    monkeypatch.setattr(
        prewarm_module,
        "prewarm_structure_preview_dependencies",
        fail_to_prewarm,
    )

    prewarm_module._prewarm_structure_preview_dependencies()

    assert "Could not prepare the structure-processing backend" in caplog.text
    assert "backend import failed" in caplog.text


@pytest.mark.anyio
async def test_app_lifespan_starts_structure_prewarm(monkeypatch, tmp_path) -> None:
    calls: list[str] = []

    def start_structure_preview_prewarm() -> None:
        calls.append("prewarm")

    monkeypatch.setattr(
        app_module,
        "start_structure_preview_prewarm",
        start_structure_preview_prewarm,
    )
    app = create_app(static_root=tmp_path, dev_static_fallback=False)

    async with app.router.lifespan_context(app):
        pass

    assert calls == ["prewarm"]


@pytest.mark.anyio
async def test_structure_preview_upload_endpoint_returns_scene() -> None:
    payload = (FIXTURE_DIR / "SrTiO3.cif").read_bytes()

    async with _preview_client() as client:
        response = await client.post(
            "/api/structure-preview",
            content=payload,
            headers={"x-pretty-lattice-filename": "SrTiO3.cif"},
        )
        result = response.json()

        assert response.status_code == 200
        assert result["cell"]["vectors"] == [
            [3.91270131, 0.0, 0.0],
            [0.0, 3.91270131, 0.0],
            [0.0, 0.0, 3.91270131],
        ]
        canonical_atoms = [atom for atom in result["atoms"] if not atom["isPeriodicImage"]]
        periodic_image_atoms = [atom for atom in result["atoms"] if atom["isPeriodicImage"]]
        assert [atom["element"] for atom in canonical_atoms] == ["Sr", "Ti", "O", "O", "O"]
        assert canonical_atoms[0]["siteId"] == "Sr-0"
        assert canonical_atoms[0]["siteIndex"] == 0
        assert canonical_atoms[0]["fractionalPosition"] == [0.0, 0.0, 0.0]
        assert canonical_atoms[0]["imageOffset"] == [0, 0, 0]
        assert canonical_atoms[0]["imageReasons"] == []
        assert canonical_atoms[0]["visibilityDependencies"] == []
        assert len(periodic_image_atoms) > 10
        assert len([atom for atom in result["atoms"] if "boundary" in atom["imageReasons"]]) == 10
        assert len([atom for atom in result["atoms"] if "bonded" in atom["imageReasons"]]) > 0
        assert "Sr-0" in {atom["siteId"] for atom in periodic_image_atoms}
        assert result["bonds"]
        assert result["polyhedra"]
        assert "warnings" not in result
        assert result["summary"] == {
            "formula": "SrTiO3",
            "atomCount": 5,
            "cell": {
                "a": "3.91",
                "b": "3.91",
                "c": "3.91",
                "alpha": "90.0",
                "beta": "90.0",
                "gamma": "90.0",
            },
            "parameters": {
                "a": pytest.approx(3.91270131),
                "b": pytest.approx(3.91270131),
                "c": pytest.approx(3.91270131),
                "alpha": pytest.approx(90.0),
                "beta": pytest.approx(90.0),
                "gamma": pytest.approx(90.0),
                "volume": pytest.approx(3.91270131**3),
            },
            "elementCounts": {"Sr": 1, "Ti": 1, "O": 3},
            "symmetry": {
                "available": True,
                "spaceGroup": "Pm-3m",
                "spaceGroupNumber": 221,
                "pointGroup": "m-3m",
                "pointGroupSchoenflies": "Oh",
                "crystalSystem": "cubic",
                "latticeSystem": "cubic",
            },
        }
        assert "view" not in result


@pytest.mark.anyio
async def test_structure_preview_upload_endpoint_gzips_large_json_response() -> None:
    payload = (FIXTURE_DIR / "SrTiO3.cif").read_bytes()

    async with _preview_client() as client:
        response = await client.post(
            "/api/structure-preview",
            content=payload,
            headers={
                "accept-encoding": "gzip",
                "x-pretty-lattice-filename": "SrTiO3.cif",
            },
        )

    assert response.status_code == 200
    assert response.headers["content-encoding"] == "gzip"
    assert "Accept-Encoding" in response.headers["vary"]
    assert response.json()["summary"]["formula"] == "SrTiO3"


@pytest.mark.anyio
async def test_gzip_middleware_skips_precompressed_static_assets(tmp_path: Path) -> None:
    assets_dir = tmp_path / "assets"
    assets_dir.mkdir()
    (tmp_path / "index.html").write_text("<!doctype html><title>Pretty Lattice</title>")
    (assets_dir / "font.woff2").write_bytes(b"wOF2" + b"A" * 8192)
    (assets_dir / "bundle.js").write_text("console.log('" + ("x" * 8192) + "');")

    async with AsyncClient(
        transport=ASGITransport(app=create_app(static_root=tmp_path, dev_static_fallback=False)),
        base_url="http://testserver",
    ) as client:
        font_response = await client.get(
            "/assets/font.woff2", headers={"accept-encoding": "gzip"}
        )
        js_response = await client.get(
            "/assets/bundle.js", headers={"accept-encoding": "gzip"}
        )

    assert font_response.status_code == 200
    assert "content-encoding" not in font_response.headers
    assert js_response.status_code == 200
    assert js_response.headers.get("content-encoding") == "gzip"


@pytest.mark.anyio
async def test_structure_preview_upload_endpoint_accepts_supported_bond_algorithm() -> None:
    payload = (FIXTURE_DIR / "SrTiO3.cif").read_bytes()

    async with _preview_client() as client:
        response = await client.post(
            "/api/structure-preview?bondAlgorithm=minimum-distance",
            content=payload,
            headers={"x-pretty-lattice-filename": "SrTiO3.cif"},
        )

    assert response.status_code == 200
    assert response.json()["bonds"]
    assert "polyhedra" in response.json()


@pytest.mark.anyio
async def test_structure_preview_upload_endpoint_accepts_cutoff_dict_bond_algorithm() -> None:
    payload = (FIXTURE_DIR / "SrTiO3.cif").read_bytes()

    async with _preview_client() as client:
        response = await client.post(
            "/api/structure-preview?bondAlgorithm=cut-off-dict",
            content=payload,
            headers={"x-pretty-lattice-filename": "SrTiO3.cif"},
        )

    assert response.status_code == 200
    assert response.json()["bonds"]
    assert "polyhedra" in response.json()


@pytest.mark.anyio
async def test_structure_preview_upload_endpoint_applies_sparse_family_cutoffs() -> None:
    payload = (FIXTURE_DIR / "SrTiO3.cif").read_bytes()

    async with _preview_client() as client:
        response = await client.post(
            "/api/structure-preview?bondAlgorithm=crystal-nn",
            content=payload,
            headers={
                "x-pretty-lattice-filename": "SrTiO3.cif",
                "x-pretty-lattice-bond-cutoff-overrides": '{"Sr|O":{"min":0,"max":2}}',
            },
        )

    assert response.status_code == 200
    result = response.json()
    assert not any(bond["familyKey"] == "Sr|O" for bond in result["bonds"])
    assert result["bondFamilies"][0]["key"] == "Sr|O"
    assert result["bondFamilies"][0]["minLength"] is None


@pytest.mark.anyio
async def test_structure_preview_upload_endpoint_accepts_multipart_cutoff_overrides() -> None:
    payload = (FIXTURE_DIR / "SrTiO3.cif").read_bytes()
    # Pad JSON with whitespace beyond 16 KiB to verify multipart bypasses HTTP header limits.
    overrides_json = '{"Sr|O":{"min":0,"max":2}}' + (" " * 20_000)

    async with _preview_client() as client:
        response = await client.post(
            "/api/structure-preview?bondAlgorithm=crystal-nn",
            files={"file": ("SrTiO3.cif", payload, "chemical/x-cif")},
            data={
                "filename": "SrTiO3.cif",
                "bondCutoffOverrides": overrides_json,
            },
        )

    assert response.status_code == 200
    result = response.json()
    assert not any(bond["familyKey"] == "Sr|O" for bond in result["bonds"])
    assert result["bondFamilies"][0]["key"] == "Sr|O"
    assert result["bondFamilies"][0]["minLength"] is None


@pytest.mark.anyio
async def test_structure_preview_upload_endpoint_accepts_multipart_metadata_field() -> None:
    payload = (FIXTURE_DIR / "SrTiO3.cif").read_bytes()

    async with _preview_client() as client:
        response = await client.post(
            "/api/structure-preview?bondAlgorithm=crystal-nn",
            files={"file": ("uploaded", payload, "application/octet-stream")},
            data={
                "metadata": json.dumps(
                    {
                        "filename": "SrTiO3.cif",
                        "bondCutoffOverrides": {"Sr|O": {"min": 0, "max": 2}},
                    }
                ),
            },
        )

    assert response.status_code == 200
    assert not any(bond["familyKey"] == "Sr|O" for bond in response.json()["bonds"])


@pytest.mark.anyio
async def test_structure_preview_multipart_rejects_missing_file_and_oversized_file() -> None:
    async with _preview_client() as client:
        missing_file = await client.post(
            "/api/structure-preview",
            files={"other": ("note.txt", b"hello", "text/plain")},
        )
        oversized_file = await client.post(
            "/api/structure-preview",
            files={"file": ("big.cif", b"x" * (4 * 1024 * 1024 + 1), "chemical/x-cif")},
        )

    assert missing_file.status_code == 400
    assert "missing the 'file' part" in missing_file.json()["detail"]["message"]
    assert oversized_file.status_code == 413
    assert oversized_file.json()["detail"]["code"] == "upload-too-large"


@pytest.mark.anyio
async def test_structure_preview_multipart_rejects_truncated_and_duplicate_parts() -> None:
    payload = (FIXTURE_DIR / "SrTiO3.cif").read_bytes()
    boundary = "test-boundary-123"
    headers = {"content-type": f"multipart/form-data; boundary={boundary}"}

    truncated_body = (
        f"--{boundary}\r\n"
        'Content-Disposition: form-data; name="file"; filename="SrTiO3.cif"\r\n'
        "Content-Type: chemical/x-cif\r\n\r\n"
    ).encode() + payload
    truncated_overrides = (
        f"--{boundary}\r\n"
        'Content-Disposition: form-data; name="file"; filename="SrTiO3.cif"\r\n'
        "Content-Type: chemical/x-cif\r\n\r\n"
    ).encode() + payload + (
        f"\r\n--{boundary}\r\n"
        'Content-Disposition: form-data; name="bondCutoffOverrides"\r\n\r\n'
        '{"Sr|O":{"min":0,'
    ).encode()
    duplicate_file = (
        f"--{boundary}\r\n"
        'Content-Disposition: form-data; name="file"; filename="SrTiO3.cif"\r\n'
        "Content-Type: chemical/x-cif\r\n\r\n"
    ).encode() + payload + (
        f"\r\n--{boundary}\r\n"
        'Content-Disposition: form-data; name="file"; filename="second.cif"\r\n'
        "Content-Type: chemical/x-cif\r\n\r\n"
    ).encode() + payload + f"\r\n--{boundary}--\r\n".encode()

    async with _preview_client() as client:
        truncated_body_resp = await client.post(
            "/api/structure-preview",
            content=truncated_body,
            headers=headers,
        )
        truncated_overrides_resp = await client.post(
            "/api/structure-preview",
            content=truncated_overrides,
            headers=headers,
        )
        duplicate_file_resp = await client.post(
            "/api/structure-preview",
            content=duplicate_file,
            headers=headers,
        )

    assert truncated_body_resp.status_code == 400
    assert "Malformed multipart" in truncated_body_resp.json()["detail"]["message"]
    assert truncated_overrides_resp.status_code == 400
    assert "Malformed multipart" in truncated_overrides_resp.json()["detail"]["message"]
    assert duplicate_file_resp.status_code == 400
    assert "duplicate 'file'" in duplicate_file_resp.json()["detail"]["message"]


@pytest.mark.anyio
async def test_structure_preview_rejects_huge_json_integer_cutoff_override_with_400() -> None:
    payload = (FIXTURE_DIR / "SrTiO3.cif").read_bytes()

    async with _preview_client() as client:
        response = await client.post(
            "/api/structure-preview?bondAlgorithm=crystal-nn",
            content=payload,
            headers={
                "x-pretty-lattice-filename": "SrTiO3.cif",
                "x-pretty-lattice-bond-cutoff-overrides": f'{{"Sr|O":{{"min":0,"max":{10**400}}}}}',
            },
        )

    assert response.status_code == 400
    assert "0 <= min < max" in response.json()["detail"]["message"]


@pytest.mark.anyio
async def test_structure_preview_multipart_rejects_defects_and_huge_metadata_int() -> None:
    payload = (FIXTURE_DIR / "SrTiO3.cif").read_bytes()
    boundary = "----prl-defect-test"

    duplicate_param_body = (
        f"--{boundary}\r\n"
        f'Content-Disposition: form-data; name="file"; name="other"; filename="SrTiO3.cif"\r\n'
        f"\r\n"
    ).encode() + payload + f"\r\n--{boundary}--\r\n".encode()

    invalid_base64_body = (
        f"--{boundary}\r\n"
        f'Content-Disposition: form-data; name="file"; filename="SrTiO3.cif"\r\n'
        f"Content-Transfer-Encoding: base64\r\n"
        f"\r\n"
        f"!!!not-valid-base64!!!\r\n"
        f"--{boundary}--\r\n"
    ).encode()

    huge_int_metadata_body = (
        f"--{boundary}\r\n"
        f'Content-Disposition: form-data; name="file"; filename="SrTiO3.cif"\r\n'
        f"\r\n"
    ).encode() + payload + (
        f"\r\n--{boundary}\r\n"
        f'Content-Disposition: form-data; name="metadata"\r\n'
        f"\r\n"
        f'{{"big": {"9" * 4401}}}\r\n'
        f"--{boundary}--\r\n"
    ).encode()

    async with _preview_client() as client:
        for body in (duplicate_param_body, invalid_base64_body, huge_int_metadata_body):
            response = await client.post(
                "/api/structure-preview",
                content=body,
                headers={"content-type": f"multipart/form-data; boundary={boundary}"},
            )
            assert response.status_code == 400


@pytest.mark.anyio
@pytest.mark.parametrize(
    ("filename", "structure"),
    [
        (
            "disordered.cif",
            Structure(
                Lattice.cubic(5.6),
                [{"Na": 0.6, "K": 0.4}, "Cl"],
                [[0.0, 0.0, 0.0], [0.5, 0.5, 0.5]],
            ),
        ),
        (
            "Og.cif",
            Structure(
                Lattice.cubic(5.0),
                ["Og", "Og"],
                [[0.0, 0.0, 0.0], [0.5, 0.5, 0.5]],
            ),
        ),
    ],
)
async def test_structure_preview_handles_disordered_and_missing_radius_structures_without_500(
    filename: str,
    structure: Structure,
) -> None:
    payload = structure.to(fmt="cif").encode("utf-8")

    async with _preview_client() as client:
        default_response = await client.post(
            "/api/structure-preview",
            content=payload,
            headers={"x-pretty-lattice-filename": filename},
        )
        explicit_response = await client.post(
            "/api/structure-preview?includeConnectivity=true",
            content=payload,
            headers={"x-pretty-lattice-filename": filename},
        )

    assert default_response.status_code == 200
    default_body = default_response.json()
    assert default_body["atoms"]
    assert default_body["bonds"] == []
    assert default_body["warnings"][0]["code"] == "bond-analysis-failed"

    assert explicit_response.status_code == 422
    assert explicit_response.json()["detail"]["code"] == "bond-recalculation-failed"


@pytest.mark.anyio
async def test_structure_preview_upload_endpoint_rejects_invalid_family_cutoffs() -> None:
    payload = (FIXTURE_DIR / "SrTiO3.cif").read_bytes()

    async with _preview_client() as client:
        response = await client.post(
            "/api/structure-preview?bondAlgorithm=crystal-nn",
            content=payload,
            headers={
                "x-pretty-lattice-filename": "SrTiO3.cif",
                "x-pretty-lattice-bond-cutoff-overrides": '{"Sr|O":{"min":2,"max":2}}',
            },
        )

    assert response.status_code == 400
    assert "0 <= min < max" in response.json()["detail"]["message"]


@pytest.mark.anyio
async def test_structure_preview_upload_endpoint_fails_custom_recalculation_atomically(
    monkeypatch,
) -> None:
    payload = (FIXTURE_DIR / "SrTiO3.cif").read_bytes()

    def fail_bonds(**_kwargs: object) -> list[dict[str, object]]:
        raise RuntimeError("neighbor graph unavailable")

    monkeypatch.setattr(connectivity_module, "build_bonds", fail_bonds)

    async with _preview_client() as client:
        response = await client.post(
            "/api/structure-preview?bondAlgorithm=crystal-nn",
            content=payload,
            headers={
                "x-pretty-lattice-filename": "SrTiO3.cif",
                "x-pretty-lattice-bond-cutoff-overrides": '{"Sr|O":{"min":0,"max":2}}',
            },
        )

    assert response.status_code == 422
    assert response.json()["detail"] == {
        "code": "bond-recalculation-failed",
        "message": (
            "Custom bonding recalculation failed: Bond analysis with CrystalNN "
            "failed: neighbor graph unavailable"
        ),
    }


@pytest.mark.anyio
async def test_structure_preview_upload_endpoint_rejects_unsupported_bond_algorithm() -> None:
    payload = (FIXTURE_DIR / "SrTiO3.cif").read_bytes()

    async with _preview_client() as client:
        response = await client.post(
            "/api/structure-preview?bondAlgorithm=custom-cutoff",
            content=payload,
            headers={"x-pretty-lattice-filename": "SrTiO3.cif"},
        )

    assert response.status_code == 400
    assert "Unsupported bond algorithm" in response.json()["detail"]["message"]


@pytest.mark.anyio
async def test_structure_preview_upload_endpoint_returns_bond_warning(monkeypatch) -> None:
    payload = (FIXTURE_DIR / "SrTiO3.cif").read_bytes()

    def fail_bonds(**_kwargs: object) -> list[dict[str, object]]:
        raise RuntimeError("neighbor graph unavailable")

    monkeypatch.setattr(connectivity_module, "build_bonds", fail_bonds)

    async with _preview_client() as client:
        response = await client.post(
            "/api/structure-preview",
            content=payload,
            headers={"x-pretty-lattice-filename": "SrTiO3.cif"},
        )

    result = response.json()
    assert response.status_code == 200
    assert result["atoms"]
    assert result["bonds"] == []
    assert "polyhedra" in result
    assert result["warnings"] == [
        {
            "code": "bond-analysis-failed",
            "message": "Bond analysis with CrystalNN failed: neighbor graph unavailable",
        }
    ]


@pytest.mark.anyio
async def test_explicit_connectivity_endpoint_fails_instead_of_returning_ready_without_bonds(
    monkeypatch,
) -> None:
    payload = (FIXTURE_DIR / "SrTiO3.cif").read_bytes()

    def fail_bonds(**_kwargs: object) -> list[dict[str, object]]:
        raise RuntimeError("neighbor graph unavailable")

    monkeypatch.setattr(connectivity_module, "build_bonds", fail_bonds)

    async with _preview_client() as client:
        response = await client.post(
            "/api/structure-preview?includeConnectivity=true",
            content=payload,
            headers={"x-pretty-lattice-filename": "SrTiO3.cif"},
        )

    assert response.status_code == 422
    assert response.json()["detail"] == {
        "code": "bond-recalculation-failed",
        "message": (
            "Connectivity calculation failed: Bond analysis with CrystalNN "
            "failed: neighbor graph unavailable"
        ),
    }


@pytest.mark.anyio
async def test_structure_preview_upload_endpoint_requires_pymatgen_recognizable_filename() -> None:
    payload = (FIXTURE_DIR / "SrTiO3.cif").read_bytes()

    async with _preview_client() as client:
        response = await client.post("/api/structure-preview", content=payload)
        result = response.json()

        assert response.status_code == 400
        assert "Could not parse uploaded structure" in result["detail"]["message"]


@pytest.mark.anyio
async def test_structure_preview_upload_endpoint_returns_parse_error() -> None:
    async with _preview_client() as client:
        response = await client.post(
            "/api/structure-preview",
            content=b"not a structure",
            headers={"x-pretty-lattice-filename": "bad.cif"},
        )

        assert response.status_code == 400
        assert "Could not parse bad.cif" in response.json()["detail"]["message"]


@pytest.mark.anyio
async def test_structure_preview_upload_endpoint_rejects_oversized_payload() -> None:
    async with _preview_client() as client:
        response = await client.post(
            "/api/structure-preview",
            content=b"x" * (4 * 1024 * 1024 + 1),
            headers={"x-pretty-lattice-filename": "movie.mp4"},
        )

        assert response.status_code == 413
        assert response.json()["detail"]["message"] == "File is too large to preview."


@pytest.mark.anyio
async def test_static_index_is_served_from_explicit_static_root(tmp_path) -> None:
    (tmp_path / "assets").mkdir()
    (tmp_path / "index.html").write_text("<!doctype html><title>Pretty Lattice</title>")
    (tmp_path / "favicon.svg").write_text("<svg><title>Pretty Lattice logo</title></svg>")

    async with AsyncClient(
        transport=ASGITransport(app=create_app(static_root=tmp_path, dev_static_fallback=False)),
        base_url="http://testserver",
    ) as client:
        response = await client.get("/")
        fallback_response = await client.get("/workspace")
        favicon_response = await client.get("/favicon.svg")
        missing_ico_response = await client.get("/favicon.ico")
        missing_api_response = await client.get("/api/nonexistent")
        bare_api_response = await client.get("/api")

        assert response.status_code == 200
        assert "Pretty Lattice" in response.text
        assert fallback_response.status_code == 200
        assert "Pretty Lattice" in fallback_response.text
        assert favicon_response.status_code == 200
        assert "Pretty Lattice logo" in favicon_response.text
        assert "image/svg+xml" in favicon_response.headers["content-type"]
        assert missing_ico_response.status_code == 404
        assert missing_api_response.status_code == 404
        assert "application/json" in missing_api_response.headers["content-type"]
        assert missing_api_response.json() == {"detail": "Not Found"}
        assert bare_api_response.status_code == 404
        assert bare_api_response.json() == {"detail": "Not Found"}


@pytest.mark.anyio
async def test_missing_static_root_returns_actionable_page_and_json_404_for_unknown_api(
    tmp_path,
) -> None:
    async with AsyncClient(
        transport=ASGITransport(app=create_app(static_root=tmp_path, dev_static_fallback=False)),
        base_url="http://testserver",
    ) as client:
        response = await client.get("/")
        missing_api_response = await client.get("/api/nonexistent")
        bare_api_response = await client.get("/api")

        assert response.status_code == 503
        assert "web app is unavailable" in response.text
        assert "missing or incomplete" in response.text
        assert "prl --verbose" in response.text
        assert "bun run build" in response.text
        assert missing_api_response.status_code == 404
        assert "application/json" in missing_api_response.headers["content-type"]
        assert missing_api_response.json() == {"detail": "Not Found"}
        assert bare_api_response.status_code == 404
        assert bare_api_response.json() == {"detail": "Not Found"}


@pytest.mark.anyio
async def test_unknown_api_methods_return_404_while_known_api_route_wrong_method_returns_405(
    tmp_path: Path,
) -> None:
    (tmp_path / "assets").mkdir()
    (tmp_path / "index.html").write_text("<!doctype html><title>Pretty Lattice</title>")

    for app in (
        create_app(static_root=tmp_path, dev_static_fallback=False),
        create_app(static_root=tmp_path / "missing", dev_static_fallback=False),
    ):
        async with AsyncClient(
            transport=ASGITransport(app=app),
            base_url="http://testserver",
        ) as client:
            for method in ("GET", "POST", "HEAD", "OPTIONS"):
                response = await client.request(method, "/api/missing")
                assert response.status_code == 404, (method, response.status_code)

            wrong_method = await client.get("/api/structure-preview")
            assert wrong_method.status_code == 405


@pytest.mark.anyio
async def test_incomplete_static_root_returns_actionable_page(tmp_path) -> None:
    (tmp_path / "index.html").write_text("<!doctype html><title>Pretty Lattice</title>")

    async with AsyncClient(
        transport=ASGITransport(app=create_app(static_root=tmp_path, dev_static_fallback=False)),
        base_url="http://testserver",
    ) as client:
        response = await client.get("/")

        assert response.status_code == 503
        assert "browser files are" in response.text
        assert "missing or incomplete" in response.text


@pytest.mark.anyio
async def test_launch_session_endpoints_return_404_when_unconfigured() -> None:
    async with AsyncClient(
        transport=ASGITransport(app=create_app(prewarm_structure_stack=False)),
        base_url="http://testserver",
    ) as client:
        meta_resp = await client.get("/api/launch-session")
        file_resp = await client.get("/api/launch-session/file")

    assert meta_resp.status_code == 404
    assert file_resp.status_code == 404


@pytest.mark.anyio
async def test_launch_session_endpoints_require_matching_token_and_disable_caching(
    tmp_path: Path,
) -> None:
    cif_path = FIXTURE_DIR / "SrTiO3.cif"
    spec_path = tmp_path / "fig.json"
    spec_path.write_text(
        json.dumps({"version": 1, "scene": {"material": "metallic"}}),
        encoding="utf-8",
    )
    session = create_launch_session(
        cif_path,
        spec_path=spec_path,
        strict=True,
        token="secret-launch-token",
    )
    app = create_app(prewarm_structure_stack=False, launch_session=session)

    async with AsyncClient(
        transport=ASGITransport(app=app),
        base_url="http://testserver",
    ) as client:
        missing_token = await client.get("/api/launch-session")
        wrong_token = await client.get(
            "/api/launch-session",
            headers={"x-pretty-lattice-launch-token": "wrong-token"},
        )
        wrong_file_token = await client.get(
            "/api/launch-session/file",
            headers={"x-pretty-lattice-launch-token": "wrong-token"},
        )
        valid_meta = await client.get(
            "/api/launch-session",
            headers={"x-pretty-lattice-launch-token": "secret-launch-token"},
        )
        valid_file = await client.get(
            "/api/launch-session/file",
            headers={"x-pretty-lattice-launch-token": "secret-launch-token"},
        )

    assert missing_token.status_code == 403
    assert missing_token.headers["cache-control"] == "no-store"
    assert wrong_token.status_code == 403
    assert wrong_token.headers["cache-control"] == "no-store"
    assert wrong_file_token.status_code == 403
    assert wrong_file_token.headers["cache-control"] == "no-store"

    assert valid_meta.status_code == 200
    assert valid_meta.headers["cache-control"] == "no-store"
    assert valid_meta.headers["x-pretty-lattice-launch-preview"] == "1"
    assert valid_meta.json() == {
        "fileName": "SrTiO3.cif",
        "sourceSha256": session.source_sha256,
        "spec": {"version": 1, "scene": {"material": "metallic"}},
        "strict": True,
    }

    assert valid_file.status_code == 200
    assert valid_file.headers["cache-control"] == "no-store"
    assert valid_file.headers["content-type"] == "application/octet-stream"
    assert valid_file.content == cif_path.read_bytes()


@pytest.mark.anyio
async def test_launch_session_preview_and_static_asset_headers(tmp_path: Path) -> None:
    (tmp_path / "assets").mkdir()
    (tmp_path / "index.html").write_text("<!doctype html><title>GUI</title>")
    (tmp_path / "render.html").write_text("<!doctype html><title>Render</title>")
    (tmp_path / "assets" / "app-abc123.js").write_text("console.log('hi');")

    cif_path = FIXTURE_DIR / "SrTiO3.cif"
    spec_path = tmp_path / "fig.json"
    spec_path.write_text(
        json.dumps({"version": 1, "bonding": {"algorithm": "minimum-distance"}}),
        encoding="utf-8",
    )
    session = create_launch_session(cif_path, spec_path=spec_path, token="tok-preview")
    app = create_app(
        static_root=tmp_path,
        dev_static_fallback=False,
        prewarm_structure_stack=False,
        launch_session=session,
    )

    async with AsyncClient(
        transport=ASGITransport(app=app),
        base_url="http://testserver",
    ) as client:
        asset_resp = await client.get("/assets/app-abc123.js")
        render_resp = await client.get("/render")
        unauth_preview = await client.get("/api/launch-session/preview")
        preview_resp = await client.get(
            "/api/launch-session/preview",
            headers={"x-pretty-lattice-launch-token": "tok-preview"},
        )

    assert asset_resp.status_code == 200
    assert "immutable" in asset_resp.headers["cache-control"]
    assert render_resp.status_code == 200
    assert "<title>Render</title>" in render_resp.text
    assert unauth_preview.status_code == 403
    assert unauth_preview.headers["cache-control"] == "no-store"
    assert preview_resp.status_code == 200
    assert preview_resp.headers["cache-control"] == "no-store"
    body = preview_resp.json()
    assert body["bondAlgorithm"] == "minimum-distance"
    assert body["summary"]["formula"] == "SrTiO3"


@pytest.mark.anyio
async def test_launch_session_lifespan_prewarm_concurrency_cancellation_and_retry(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    import threading

    import anyio

    import pretty_lattice.server.routes as routes_module

    cif_path = FIXTURE_DIR / "SrTiO3.cif"
    session = create_launch_session(cif_path, token="tok-lifespan")
    calls = 0
    started = threading.Event()
    release = threading.Event()
    real_build = prewarm_module._build_launch_session_preview_sync

    def gated_build(sess, cache):
        nonlocal calls
        calls += 1
        started.set()
        release.wait(timeout=5.0)
        return real_build(sess, cache)

    monkeypatch.setattr(prewarm_module, "_build_launch_session_preview_sync", gated_build)
    monkeypatch.setattr(
        routes_module,
        "_structure_preview_dependencies",
        lambda: (_ for _ in ()).throw(
            AssertionError("launch preview must not import preview deps on event loop")
        ),
    )

    app = create_app(
        static_root=tmp_path,
        dev_static_fallback=False,
        prewarm_structure_stack=True,
        launch_session=session,
    )

    async with app.router.lifespan_context(app):
        assert await anyio.to_thread.run_sync(started.wait, 5.0)
        prewarm = app.state.launch_preview_prewarm
        assert prewarm is not None

        # A cancelled waiter must not abort the shared prewarm computation.
        with anyio.move_on_after(0.05):
            await prewarm.consume()
        assert not prewarm.consumed

        # Two concurrent HTTP waiters share the single in-flight prewarm.
        async with AsyncClient(
            transport=ASGITransport(app=app),
            base_url="http://testserver",
        ) as client:
            responses: list[object] = []

            async def fetch_preview() -> None:
                resp = await client.get(
                    "/api/launch-session/preview",
                    headers={"x-pretty-lattice-launch-token": "tok-lifespan"},
                )
                responses.append(resp)

            async with anyio.create_task_group() as tg:
                tg.start_soon(fetch_preview)
                tg.start_soon(fetch_preview)
                await anyio.sleep(0.02)
                release.set()

        assert len(responses) == 2
        for resp in responses:
            assert resp.status_code == 200
            assert resp.headers["cache-control"] == "no-store"
            assert resp.json()["summary"]["formula"] == "SrTiO3"
        assert calls == 1
        # Once delivered, cached scene is released so memory is not pinned for app lifetime.
        assert app.state.launch_preview_prewarm is None


@pytest.mark.anyio
async def test_launch_session_lifespan_prewarm_failure_maps_error_and_allows_retry(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    cif_path = FIXTURE_DIR / "SrTiO3.cif"
    session = create_launch_session(cif_path, token="tok-retry")
    attempts = 0
    real_build = prewarm_module._build_launch_session_preview_sync

    def flaky_build(sess, cache):
        nonlocal attempts
        attempts += 1
        if attempts == 1:
            raise prewarm_module.LaunchPreviewHTTPError(
                400,
                {"message": "Transient parse failure."},
            )
        return real_build(sess, cache)

    monkeypatch.setattr(prewarm_module, "_build_launch_session_preview_sync", flaky_build)

    app = create_app(
        static_root=tmp_path,
        dev_static_fallback=False,
        prewarm_structure_stack=True,
        launch_session=session,
    )

    async with app.router.lifespan_context(app):
        async with AsyncClient(
            transport=ASGITransport(app=app),
            base_url="http://testserver",
        ) as client:
            first = await client.get(
                "/api/launch-session/preview",
                headers={"x-pretty-lattice-launch-token": "tok-retry"},
            )
            second = await client.get(
                "/api/launch-session/preview",
                headers={"x-pretty-lattice-launch-token": "tok-retry"},
            )

    assert first.status_code == 400
    assert first.headers["cache-control"] == "no-store"
    assert first.json()["detail"]["message"] == "Transient parse failure."
    assert second.status_code == 200
    assert second.headers["cache-control"] == "no-store"
    assert second.json()["summary"]["formula"] == "SrTiO3"
    assert attempts == 2


@pytest.mark.anyio
async def test_launch_session_prewarm_shares_preview_concurrency_limiter(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    import threading

    import anyio

    import pretty_lattice.server.preview_service as preview_service_module

    cif_path = FIXTURE_DIR / "SrTiO3.cif"
    session = create_launch_session(cif_path, token="tok-limiter")
    prewarm_started = threading.Event()
    release_prewarm = threading.Event()
    active = 0
    max_active = 0
    lock = threading.Lock()
    real_build = preview_service_module._build_structure_preview

    def tracked_build(payload, **kwargs):
        nonlocal active, max_active
        with lock:
            active += 1
            max_active = max(max_active, active)
            first_call = not prewarm_started.is_set()
        try:
            if first_call:
                prewarm_started.set()
                release_prewarm.wait(timeout=5.0)
            return real_build(payload, **kwargs)
        finally:
            with lock:
                active -= 1

    monkeypatch.setattr(preview_service_module, "_build_structure_preview", tracked_build)

    app = create_app(
        static_root=tmp_path,
        dev_static_fallback=False,
        prewarm_structure_stack=True,
        launch_session=session,
    )

    async with app.router.lifespan_context(app):
        assert await anyio.to_thread.run_sync(prewarm_started.wait, 5.0)
        async with AsyncClient(
            transport=ASGITransport(app=app),
            base_url="http://testserver",
        ) as client:
            upload_result: list[object] = []

            async def upload_file() -> None:
                resp = await client.post(
                    "/api/structure-preview",
                    content=cif_path.read_bytes(),
                    headers={"x-pretty-lattice-filename": "SrTiO3.cif"},
                )
                upload_result.append(resp)

            async with anyio.create_task_group() as tg:
                tg.start_soon(upload_file)
                await anyio.sleep(0.05)
                # Upload must still be waiting on the shared limiter until prewarm releases.
                assert upload_result == []
                release_prewarm.set()

        assert len(upload_result) == 1
        assert upload_result[0].status_code == 200
        assert max_active == 1


def test_resolve_static_root_ignores_untrusted_cwd_web_dist(
    monkeypatch,
    tmp_path: Path,
) -> None:
    untrusted_dist = tmp_path / "web" / "dist"
    (untrusted_dist / "assets").mkdir(parents=True)
    (untrusted_dist / "index.html").write_text("<!doctype html><title>Untrusted</title>")

    fake_bundled = tmp_path / "empty_bundled_static"
    fake_bundled.mkdir()

    monkeypatch.chdir(tmp_path)
    monkeypatch.setattr(static_module.resources, "files", lambda _pkg: fake_bundled)
    monkeypatch.setattr(static_module, "_dev_static_candidates", lambda: [])

    assert resolve_static_root(trusted_dev_fallback=True) is None

    # Even with real _dev_static_candidates, untrusted cwd/web/dist is never returned.
    monkeypatch.undo()
    monkeypatch.chdir(tmp_path)
    monkeypatch.setattr(static_module.resources, "files", lambda _pkg: fake_bundled)
    resolved = resolve_static_root(trusted_dev_fallback=True)
    assert resolved != untrusted_dist
    assert resolve_static_root(trusted_dev_fallback=False) is None
