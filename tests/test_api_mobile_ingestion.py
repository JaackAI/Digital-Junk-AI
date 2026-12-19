"""Phase 5 tests: mobile ingestion, uploads, retention and capabilities.

Run with::

    .venv/bin/python -m pytest tests/test_api_mobile_ingestion.py -q
"""

from __future__ import annotations

import hashlib
import os
import sqlite3
from collections.abc import Iterator

import pytest
from fastapi.testclient import TestClient

from api.config import ApiConfig
from api.deps import _build_services_cached
from api.main import create_app
from api.repository import mobile_ingestion as repo
from api.uploads import UploadCoordinator
from app.database.database import Database

GOOD_HASH = hashlib.sha256(b"hello").hexdigest()


def _make_client(db_path: str, temp_dir: str, **overrides) -> TestClient:
    settings = dict(
        bind_host="127.0.0.1",
        database_path=db_path,
        debug=True,
        upload_temp_dir=temp_dir,
        auth_required=False,
    )
    settings.update(overrides)
    config = ApiConfig(**settings)
    app = create_app(config)
    return TestClient(app)


@pytest.fixture()
def db_path(tmp_path) -> Iterator[str]:
    path = str(tmp_path / "mobile.db")
    Database(database_path=path).initialize()
    _build_services_cached.cache_clear()
    yield path
    _build_services_cached.cache_clear()


@pytest.fixture()
def temp_dir(tmp_path) -> str:
    path = tmp_path / "uploads"
    path.mkdir()
    return str(path)


@pytest.fixture()
def client(db_path: str, temp_dir: str) -> TestClient:
    return _make_client(db_path, temp_dir)


def _create_scan(client: TestClient, client_scan_id: str = "scan-1") -> int:
    response = client.post(
        "/api/mobile/scans",
        json={
            "clientScanId": client_scan_id,
            "platform": "ios",
            "appVersion": "1.0.0",
            "deviceLabel": "Test Phone",
        },
    )
    assert response.status_code == 201, response.text
    return response.json()["scanId"]


def _asset(
    client_asset_id: str,
    *,
    size: int = 5,
    sha: str = GOOD_HASH,
    label: str = "note.txt",
    extension: str = ".txt",
) -> dict:
    return {
        "clientAssetId": client_asset_id,
        "label": label,
        "extension": extension,
        "mimeType": "text/plain",
        "sizeBytes": size,
        "sha256": sha,
        "modifiedAtDeviceMs": 1_700_000_000_000,
        "createdAtDeviceMs": 1_700_000_000_000,
    }


def _ingest(client: TestClient, scan_id: int, assets: list[dict]):
    return client.post(
        f"/api/mobile/scans/{scan_id}/assets/batch",
        json={"assets": assets},
    )


def _raw(db_path: str, sql: str, params: tuple = ()) -> list[sqlite3.Row]:
    connection = sqlite3.connect(db_path)
    connection.row_factory = sqlite3.Row
    try:
        return connection.execute(sql, params).fetchall()
    finally:
        connection.close()


# ---------------------------------------------------------------------------
# Scan create / resume
# ---------------------------------------------------------------------------


def test_create_scan_returns_server_ids_and_echoes_client_id(client, db_path):
    scan_id = _create_scan(client, "client-abc")
    body = client.get(f"/api/mobile/scans/{scan_id}").json()

    assert body["scanId"] == scan_id
    assert body["clientScanId"] == "client-abc"
    assert body["source"] == "mobile"
    assert body["status"] == "ingesting"
    assert body["filesFound"] == 0


def test_create_scan_is_idempotent_by_client_scan_id(client):
    first = _create_scan(client, "same-client")
    second = client.post(
        "/api/mobile/scans",
        json={"clientScanId": "same-client", "platform": "android"},
    )
    assert second.status_code == 200
    assert second.json()["scanId"] == first


def test_unknown_scan_is_not_found(client):
    assert client.get("/api/mobile/scans/9999").status_code == 404


def test_mobile_routes_require_auth(db_path, temp_dir):
    client = _make_client(
        db_path, temp_dir, bind_host="0.0.0.0", auth_required=True, api_token="t"
    )
    assert client.post(
        "/api/mobile/scans",
        json={"clientScanId": "x", "platform": "ios"},
    ).status_code == 401


# ---------------------------------------------------------------------------
# Batch ingestion and validation
# ---------------------------------------------------------------------------


def test_batch_ingest_and_idempotent_resend(client):
    scan_id = _create_scan(client)
    first = _ingest(client, scan_id, [_asset("a"), _asset("b")])
    assert first.status_code == 200
    assert first.json()["inserted"] == 2

    resend = _ingest(client, scan_id, [_asset("a"), _asset("b")])
    assert resend.status_code == 200
    assert resend.json()["inserted"] == 0
    assert resend.json()["duplicatesIgnored"] == 2
    assert resend.json()["filesFound"] == 2


def test_invalid_hash_rejects_whole_batch(client, db_path):
    scan_id = _create_scan(client)
    response = _ingest(
        client,
        scan_id,
        [_asset("ok"), _asset("bad", sha="nothex")],
    )
    assert response.status_code == 422
    assert response.json()["error"]["code"] == "hash_invalid"
    assert _raw(db_path, "SELECT * FROM mobile_scan_assets") == []


def test_negative_size_rejected_by_schema(client, db_path):
    scan_id = _create_scan(client)
    response = _ingest(client, scan_id, [_asset("bad", size=-1)])
    assert response.status_code == 422
    assert _raw(db_path, "SELECT * FROM mobile_scan_assets") == []


def test_path_like_label_rejected(client):
    scan_id = _create_scan(client)
    response = _ingest(
        client, scan_id, [_asset("a", label="../etc/passwd")]
    )
    assert response.status_code == 422
    assert response.json()["error"]["code"] == "invalid_label"


def test_duplicate_client_asset_in_one_batch_rejected(client, db_path):
    scan_id = _create_scan(client)
    response = _ingest(client, scan_id, [_asset("dup"), _asset("dup")])
    assert response.status_code == 422
    assert response.json()["error"]["code"] == "duplicate_client_asset_id"
    assert _raw(db_path, "SELECT * FROM mobile_scan_assets") == []


def test_max_files_limit_enforced(client, db_path, temp_dir):
    limited = _make_client(db_path, temp_dir, max_upload_files=1)
    scan_id = _create_scan(limited)
    assert _ingest(limited, scan_id, [_asset("a")]).status_code == 200
    response = _ingest(limited, scan_id, [_asset("b")])
    assert response.status_code == 422
    assert response.json()["error"]["code"] == "limit_exceeded"


def test_max_total_bytes_limit_enforced(client, db_path, temp_dir):
    limited = _make_client(db_path, temp_dir, max_total_bytes=8)
    scan_id = _create_scan(limited)
    assert _ingest(limited, scan_id, [_asset("a", size=5)]).status_code == 200
    response = _ingest(limited, scan_id, [_asset("b", size=5)])
    assert response.status_code == 422
    assert response.json()["error"]["code"] == "limit_exceeded"


# ---------------------------------------------------------------------------
# Finalize / duplicates
# ---------------------------------------------------------------------------


def test_finalize_builds_exact_duplicate_size_math(client, db_path):
    scan_id = _create_scan(client)
    _ingest(
        client,
        scan_id,
        [
            _asset("a", size=5),
            _asset("b", size=5),
            _asset("c", size=7, sha=hashlib.sha256(b"other").hexdigest()),
        ],
    )
    response = client.post(f"/api/mobile/scans/{scan_id}/finalize")
    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "completed"
    assert body["duplicateGroupCount"] == 1
    # Two 5-byte members: total 10, duplicate (total - first) = 5.
    assert body["duplicateSizeBytes"] == 5

    groups = client.get(f"/api/mobile/scans/{scan_id}/duplicates").json()
    assert len(groups["groups"]) == 1
    assert groups["groups"][0]["fileCount"] == 2
    assert groups["groups"][0]["duplicateSizeBytes"] == 5


def test_finalize_is_idempotent(client, db_path):
    scan_id = _create_scan(client)
    _ingest(client, scan_id, [_asset("a"), _asset("b")])
    first = client.post(f"/api/mobile/scans/{scan_id}/finalize").json()
    second = client.post(f"/api/mobile/scans/{scan_id}/finalize").json()
    assert first["duplicateGroupCount"] == second["duplicateGroupCount"] == 1
    assert len(_raw(db_path, "SELECT * FROM mobile_duplicate_groups")) == 1


def test_finalize_empty_scan_rejected(client):
    scan_id = _create_scan(client)
    response = client.post(f"/api/mobile/scans/{scan_id}/finalize")
    assert response.status_code == 422
    assert response.json()["error"]["code"] == "empty_scan"


def test_finalize_partial_when_an_upload_failed(client, db_path):
    scan_id = _create_scan(client)
    _ingest(client, scan_id, [_asset("ok"), _asset("bad", sha=hashlib.sha256(b"x").hexdigest())])

    # Register a wrong hash for "bad" so its upload fails verification.
    ticket = client.post(
        f"/api/mobile/scans/{scan_id}/assets/2/upload-ticket",
        json={"purpose": "content_extraction"},
    ).json()["ticket"]
    response = client.post(
        "/api/mobile/uploads",
        content=b"hello",
        headers={"X-Upload-Ticket": ticket},
    )
    assert response.status_code == 422
    assert response.json()["error"]["code"] == "upload_hash_mismatch"

    final = client.post(f"/api/mobile/scans/{scan_id}/finalize").json()
    assert final["status"] == "partial"
    assert final["filesFailed"] == 1
    assert final["filesIngested"] == 1


def test_near_duplicate_population_stays_empty(client, db_path):
    scan_id = _create_scan(client)
    _ingest(client, scan_id, [_asset("a"), _asset("b")])
    client.post(f"/api/mobile/scans/{scan_id}/finalize")
    assert _raw(db_path, "SELECT * FROM mobile_near_duplicate_groups") == []
    assert _raw(db_path, "SELECT * FROM mobile_near_duplicate_group_assets") == []


# ---------------------------------------------------------------------------
# Cancel / delete
# ---------------------------------------------------------------------------


def test_cancel_blocks_further_batches_and_finalize(client):
    scan_id = _create_scan(client)
    _ingest(client, scan_id, [_asset("a")])
    cancelled = client.post(f"/api/mobile/scans/{scan_id}/cancel")
    assert cancelled.status_code == 200
    assert cancelled.json()["status"] == "cancelled"

    assert _ingest(client, scan_id, [_asset("b")]).status_code == 409
    assert client.post(f"/api/mobile/scans/{scan_id}/finalize").status_code == 409


def test_cancel_is_idempotent(client):
    scan_id = _create_scan(client)
    assert client.post(f"/api/mobile/scans/{scan_id}/cancel").status_code == 200
    assert client.post(f"/api/mobile/scans/{scan_id}/cancel").status_code == 200


def test_delete_cascades_assets_and_contents(client, db_path):
    scan_id = _create_scan(client)
    _ingest(client, scan_id, [_asset("a")])
    ticket = client.post(
        f"/api/mobile/scans/{scan_id}/assets/1/upload-ticket",
        json={"purpose": "content_extraction"},
    ).json()["ticket"]
    upload = client.post(
        "/api/mobile/uploads",
        content=b"hello",
        headers={"X-Upload-Ticket": ticket},
    )
    assert upload.status_code == 200, upload.text
    assert len(_raw(db_path, "SELECT * FROM mobile_asset_contents")) == 1

    assert client.delete(f"/api/mobile/scans/{scan_id}").status_code == 200
    assert _raw(db_path, "SELECT * FROM mobile_scans") == []
    assert _raw(db_path, "SELECT * FROM mobile_scan_assets") == []
    assert _raw(db_path, "SELECT * FROM mobile_asset_contents") == []


# ---------------------------------------------------------------------------
# Uploads
# ---------------------------------------------------------------------------


def test_upload_requires_ticket_header_from_header_not_path(client):
    response = client.post("/api/mobile/uploads", content=b"hello")
    assert response.status_code == 401
    assert response.json()["error"]["code"] == "missing_upload_ticket"


def test_ticket_issued_only_for_metadata_only_supported_asset(client):
    scan_id = _create_scan(client)
    _ingest(
        client,
        scan_id,
        [_asset("pdf", label="doc.pdf", extension=".pdf")],
    )
    # .pdf is supported; .zip is not.
    _ingest(
        client,
        scan_id,
        [_asset("zip", label="a.zip", extension=".zip")],
    )
    ok = client.post(
        f"/api/mobile/scans/{scan_id}/assets/1/upload-ticket",
        json={"purpose": "content_extraction"},
    )
    assert ok.status_code == 200
    assert ok.json()["purpose"] == "content_extraction"

    unsupported = client.post(
        f"/api/mobile/scans/{scan_id}/assets/2/upload-ticket",
        json={"purpose": "content_extraction"},
    )
    assert unsupported.status_code == 422
    assert unsupported.json()["error"]["code"] == "unsupported_content_type"


def test_upload_extracts_text_and_is_one_time(client, db_path):
    scan_id = _create_scan(client)
    _ingest(client, scan_id, [_asset("a", size=5)])
    ticket = client.post(
        f"/api/mobile/scans/{scan_id}/assets/1/upload-ticket",
        json={"purpose": "content_extraction"},
    ).json()["ticket"]

    response = client.post(
        "/api/mobile/uploads",
        content=b"hello",
        headers={"X-Upload-Ticket": ticket},
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["uploadState"] == "extracted"
    assert body["hashSource"] == "server_verified"
    assert body["extractionStatus"] == "success"
    assert body["characterCount"] == 5

    content = _raw(db_path, "SELECT * FROM mobile_asset_contents")[0]
    assert content["extracted_text"] == "hello"

    replay = client.post(
        "/api/mobile/uploads",
        content=b"hello",
        headers={"X-Upload-Ticket": ticket},
    )
    assert replay.status_code == 404
    assert replay.json()["error"]["code"] == "invalid_or_expired_ticket"


def test_upload_extraction_error_leaves_asset_metadata_only(
    client, db_path, temp_dir, monkeypatch
):
    scan_id = _create_scan(client)
    _ingest(client, scan_id, [_asset("a", size=5)])
    ticket = client.post(
        f"/api/mobile/scans/{scan_id}/assets/1/upload-ticket",
        json={"purpose": "content_extraction"},
    ).json()["ticket"]

    from api.routers import mobile as mobile_router

    def _fail(path, extension):
        return repo.ExtractedContentInput(
            file_type=extension,
            extraction_method=None,
            extraction_status="error",
            extracted_text=None,
            character_count=0,
            word_count=0,
            error_message="Content extraction failed.",
        )

    monkeypatch.setattr(mobile_router, "_extract", _fail)

    response = client.post(
        "/api/mobile/uploads",
        content=b"hello",
        headers={"X-Upload-Ticket": ticket},
    )
    assert response.status_code == 422, response.text
    assert response.json()["error"]["code"] == "extraction_failed"

    asset = _raw(db_path, "SELECT * FROM mobile_scan_assets")[0]
    assert asset["upload_state"] == "metadata_only"
    assert asset["hash_source"] == "device_reported"
    assert _raw(db_path, "SELECT * FROM mobile_asset_contents") == []
    scan = _raw(db_path, "SELECT * FROM mobile_scans")[0]
    assert scan["files_found"] == scan["files_ingested"] + scan["files_failed"]
    # No raw uploaded bytes and no temp file remain.
    assert list(os.scandir(temp_dir)) == []


def test_upload_size_mismatch_fails_upload(client, db_path):
    scan_id = _create_scan(client)
    _ingest(client, scan_id, [_asset("a", size=5)])
    ticket = client.post(
        f"/api/mobile/scans/{scan_id}/assets/1/upload-ticket",
        json={"purpose": "content_extraction"},
    ).json()["ticket"]
    response = client.post(
        "/api/mobile/uploads",
        content=b"hi",
        headers={"X-Upload-Ticket": ticket},
    )
    assert response.status_code == 422
    assert response.json()["error"]["code"] == "upload_size_mismatch"
    asset = _raw(db_path, "SELECT * FROM mobile_scan_assets")[0]
    assert asset["upload_state"] == "failed"


def test_upload_too_large_rejected_up_front(client, db_path):
    scan_id = _create_scan(client)
    _ingest(client, scan_id, [_asset("a", size=5)])
    ticket = client.post(
        f"/api/mobile/scans/{scan_id}/assets/1/upload-ticket",
        json={"purpose": "content_extraction"},
    ).json()["ticket"]
    response = client.post(
        "/api/mobile/uploads",
        content=b"hello world",
        headers={"X-Upload-Ticket": ticket},
    )
    assert response.status_code == 413
    assert response.json()["error"]["code"] == "upload_too_large"


def test_upload_rejected_after_cancel(client, db_path):
    scan_id = _create_scan(client)
    _ingest(client, scan_id, [_asset("a", size=5)])
    ticket = client.post(
        f"/api/mobile/scans/{scan_id}/assets/1/upload-ticket",
        json={"purpose": "content_extraction"},
    ).json()["ticket"]
    client.post(f"/api/mobile/scans/{scan_id}/cancel")

    # Cancellation revokes all outstanding tickets for the scan, so the upload
    # is rejected before any bytes are read and nothing is written.
    response = client.post(
        "/api/mobile/uploads",
        content=b"hello",
        headers={"X-Upload-Ticket": ticket},
    )
    assert response.status_code in {404, 409}
    assert response.json()["error"]["code"] in {
        "invalid_or_expired_ticket",
        "scan_not_ingesting",
        "upload_cancelled",
    }
    assert _raw(db_path, "SELECT * FROM mobile_asset_contents") == []


def test_upload_is_not_available_for_metadata_only_scan_without_request(client, db_path):
    scan_id = _create_scan(client)
    _ingest(client, scan_id, [_asset("a")])
    # No ticket was requested; metadata-only scans upload no bytes.
    assert _raw(db_path, "SELECT * FROM mobile_asset_contents") == []
    assert len(os.listdir(client.app.state.uploads.temp_dir)) == 0


# ---------------------------------------------------------------------------
# Device timestamps
# ---------------------------------------------------------------------------


def test_device_epoch_ms_timestamp_semantics():
    from api.adapters.timestamps import from_device_epoch_ms

    value = from_device_epoch_ms(1_700_000_000_000)
    assert value.kind == "device_reported"
    assert value.epochMs == 1_700_000_000_000
    assert value.raw == "1700000000000"
    assert value.zone is None
    assert value.offset is None
    assert value.assumedZone is False
    assert value.resolution == "device_epoch_ms"
    assert from_device_epoch_ms(None) is None


def test_asset_echoes_device_timestamps_as_integers(client):
    scan_id = _create_scan(client)
    _ingest(client, scan_id, [_asset("a")])
    body = client.get(f"/api/mobile/scans/{scan_id}/assets").json()
    assert body["assets"][0]["modifiedAtDeviceMs"] == 1_700_000_000_000


# ---------------------------------------------------------------------------
# Retention and cleanup
# ---------------------------------------------------------------------------


def _upload_hello(client, scan_id: int) -> None:
    ticket = client.post(
        f"/api/mobile/scans/{scan_id}/assets/1/upload-ticket",
        json={"purpose": "content_extraction"},
    ).json()["ticket"]
    assert client.post(
        "/api/mobile/uploads",
        content=b"hello",
        headers={"X-Upload-Ticket": ticket},
    ).status_code == 200


def test_retention_sweep_purges_only_expired_content(client, db_path):
    scan_id = _create_scan(client)
    _ingest(client, scan_id, [_asset("a")])
    _upload_hello(client, scan_id)

    connection = sqlite3.connect(db_path)
    connection.execute(
        "UPDATE mobile_asset_contents SET retention_expires_at_utc = ?",
        ("2000-01-01T00:00:00+00:00",),
    )
    connection.commit()
    connection.close()

    client.app.state.uploads.sweep()

    assert _raw(db_path, "SELECT * FROM mobile_asset_contents") == []
    asset = _raw(db_path, "SELECT * FROM mobile_scan_assets")[0]
    assert asset["upload_state"] == "uploaded"


def test_cleanup_does_not_delete_active_upload(client, tmp_path):
    scan_id = _create_scan(client)
    _ingest(client, scan_id, [_asset("a")])
    coordinator: UploadCoordinator = client.app.state.uploads
    ticket = client.post(
        f"/api/mobile/scans/{scan_id}/assets/1/upload-ticket",
        json={"purpose": "content_extraction"},
    ).json()["ticket"]

    lease = coordinator.begin_upload(ticket)
    lease.path.write_bytes(b"hello")
    old = 1_000_000_000
    os.utime(lease.path, (old, old))

    coordinator.sweep()
    assert lease.path.exists(), "an actively leased temp file must survive"

    coordinator.abort_upload(lease, verification_failed=False)
    assert not lease.path.exists()


def test_startup_cleanup_removes_stale_temp_files(client):
    coordinator: UploadCoordinator = client.app.state.uploads
    stale = coordinator.temp_dir / "stale.bin"
    stale.write_bytes(b"junk")
    coordinator.startup_cleanup()
    assert not stale.exists()


def test_expired_ticket_is_invalid(client, db_path, temp_dir):
    limited = _make_client(db_path, temp_dir, upload_ticket_ttl_seconds=1)
    scan_id = _create_scan(limited)
    _ingest(limited, scan_id, [_asset("a")])
    ticket = limited.post(
        f"/api/mobile/scans/{scan_id}/assets/1/upload-ticket",
        json={"purpose": "content_extraction"},
    ).json()["ticket"]

    coordinator = limited.app.state.uploads
    with coordinator._lock:
        for item in coordinator._tickets.values():
            item.expires_at = item.expires_at.replace(year=2000)

    response = limited.post(
        "/api/mobile/uploads",
        content=b"hello",
        headers={"X-Upload-Ticket": ticket},
    )
    assert response.status_code == 404
    assert response.json()["error"]["code"] == "invalid_or_expired_ticket"


# ---------------------------------------------------------------------------
# Schema constraints
# ---------------------------------------------------------------------------


def test_near_duplicate_schema_constraints(db_path):
    repo.ensure_schema(Database(database_path=db_path))
    connection = sqlite3.connect(db_path)
    connection.execute("PRAGMA foreign_keys = ON")
    connection.execute(
        "INSERT INTO mobile_scans (client_scan_id, platform, created_at_utc)"
        " VALUES ('s', 'ios', '2026-01-01T00:00:00+00:00')"
    )
    scan_id = connection.execute("SELECT id FROM mobile_scans").fetchone()[0]
    connection.execute(
        """
        INSERT INTO mobile_near_duplicate_groups
            (mobile_scan_id, representative_hash, algorithm, library,
             library_version, hash_size, bit_length, hash_format,
             distance_metric, similarity_threshold, created_at_utc)
        VALUES (?, '0123456789abcdef', 'phash', 'imagehash', '5.0.3', 8, 64,
                'hex', 'hamming', 8, '2026-01-01T00:00:00+00:00')
        """,
        (scan_id,),
    )
    connection.commit()

    def insert_with(**overrides) -> None:
        values = {
            "hash": "fedcba9876543210",
            "threshold": 8,
        }
        values.update(overrides)
        connection.execute(
            """
            INSERT INTO mobile_near_duplicate_groups
                (mobile_scan_id, representative_hash, algorithm, library,
                 library_version, hash_size, bit_length, hash_format,
                 distance_metric, similarity_threshold, created_at_utc)
            VALUES (?, ?, 'phash', 'imagehash', '5.0.3', 8, 64, 'hex',
                    'hamming', ?, '2026-01-01T00:00:00+00:00')
            """,
            (scan_id, values["hash"], values["threshold"]),
        )

    with pytest.raises(sqlite3.IntegrityError):
        insert_with(hash="ABCDEF0123456789")  # uppercase
    with pytest.raises(sqlite3.IntegrityError):
        insert_with(hash="0123456789abcde")  # 15 chars
    with pytest.raises(sqlite3.IntegrityError):
        insert_with(threshold=65)
    connection.close()

    connection = sqlite3.connect(db_path)
    connection.execute("PRAGMA foreign_keys = ON")
    connection.execute(
        "INSERT INTO mobile_scan_assets"
        " (mobile_scan_id, client_asset_id, label, size_bytes, sha256, created_at_utc)"
        " VALUES (?, 'a', 'x.png', 1, ?, '2026-01-01T00:00:00+00:00')",
        (scan_id, "a" * 64),
    )
    asset_id = connection.execute("SELECT id FROM mobile_scan_assets").fetchone()[0]
    group_id = connection.execute(
        "SELECT id FROM mobile_near_duplicate_groups"
    ).fetchone()[0]
    with pytest.raises(sqlite3.IntegrityError):
        connection.execute(
            """
            INSERT INTO mobile_near_duplicate_group_assets
                (group_id, asset_id, mobile_scan_id, perceptual_hash,
                 similarity_distance)
            VALUES (?, ?, ?, '0123456789abcdef', 65)
            """,
            (group_id, asset_id, scan_id),
        )
    connection.close()


def test_log_redaction_strips_secrets():
    from api.cleanup import redact

    assert "secret-token" not in redact("Authorization: Bearer secret-token")
    assert "abc123" not in redact("X-Upload-Ticket: abc123")
