"""Phase 6 tests: mobile read & search.

All tests use a temporary database seeded through the Phase 5 endpoints plus
plain SQL for the content-state cases. Nothing here modifies production data.

Run with::

    .venv/bin/python -m pytest tests/test_api_mobile_read.py -q
"""

from __future__ import annotations

import hashlib
import json
import sqlite3
from collections.abc import Iterator

import pytest
from fastapi.testclient import TestClient

from api.config import ApiConfig
from api.deps import _build_services_cached
from api.main import create_app
from app.database.database import Database

HELLO_HASH = hashlib.sha256(b"hello").hexdigest()
BYE_HASH = hashlib.sha256(b"bye!!").hexdigest()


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
    return TestClient(create_app(config))


@pytest.fixture()
def db_path(tmp_path) -> Iterator[str]:
    path = str(tmp_path / "read.db")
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
        json={"clientScanId": client_scan_id, "platform": "ios"},
    )
    assert response.status_code == 201, response.text
    return response.json()["scanId"]


def _asset(
    client_asset_id: str,
    *,
    size: int = 5,
    sha: str = HELLO_HASH,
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
    response = client.post(
        f"/api/mobile/scans/{scan_id}/assets/batch",
        json={"assets": assets},
    )
    assert response.status_code == 200, response.text
    return response


def _raw(db_path: str, sql: str, params: tuple = ()) -> list[sqlite3.Row]:
    connection = sqlite3.connect(db_path)
    connection.row_factory = sqlite3.Row
    try:
        return connection.execute(sql, params).fetchall()
    finally:
        connection.close()


def _exec(db_path: str, sql: str, params: tuple = ()) -> None:
    connection = sqlite3.connect(db_path)
    try:
        connection.execute(sql, params)
        connection.commit()
    finally:
        connection.close()


def _set_content(
    db_path: str,
    asset_id: int,
    *,
    upload_state: str,
    status: str | None = None,
    text: str | None = None,
    characters: int = 0,
    words: int = 0,
    expired: bool = False,
) -> None:
    _exec(
        db_path,
        "UPDATE mobile_scan_assets SET upload_state = ? WHERE id = ?",
        (upload_state, asset_id),
    )
    if status is None:
        _exec(
            db_path,
            "DELETE FROM mobile_asset_contents WHERE asset_id = ?",
            (asset_id,),
        )
        return
    _exec(
        db_path,
        "DELETE FROM mobile_asset_contents WHERE asset_id = ?",
        (asset_id,),
    )
    _exec(
        db_path,
        """
        INSERT INTO mobile_asset_contents
            (asset_id, file_type, extraction_method, extraction_status,
             extracted_text, character_count, word_count, extracted_at_utc,
             retention_expires_at_utc)
        VALUES (?, '.txt', 'text', ?, ?, ?, ?, ?, ?)
        """,
        (
            asset_id,
            status,
            text,
            characters,
            words,
            "2026-01-01T00:00:00+00:00",
            "2000-01-01T00:00:00+00:00" if expired else "2099-01-01T00:00:00+00:00",
        ),
    )


# ---------------------------------------------------------------------------
# Authentication
# ---------------------------------------------------------------------------


def test_every_new_route_requires_auth(db_path, temp_dir):
    secured = _make_client(
        db_path,
        temp_dir,
        bind_host="0.0.0.0",
        auth_required=True,
        api_token="secret",
    )
    paths = [
        "/api/mobile/scans",
        "/api/mobile/scans/1",
        "/api/mobile/scans/1/assets",
        "/api/mobile/scans/1/assets/1",
        "/api/mobile/scans/1/assets/1/content",
        "/api/mobile/scans/1/duplicates",
    ]
    for path in paths:
        assert secured.get(path).status_code == 401, path


def test_valid_token_can_read(client, db_path, temp_dir):
    secured = _make_client(
        db_path,
        temp_dir,
        bind_host="0.0.0.0",
        auth_required=True,
        api_token="secret",
    )
    response = secured.get(
        "/api/mobile/scans", headers={"Authorization": "Bearer secret"}
    )
    assert response.status_code == 200


# ---------------------------------------------------------------------------
# History and pagination
# ---------------------------------------------------------------------------


def test_history_is_newest_first_and_paginates(client):
    ids = [_create_scan(client, f"scan-{i}") for i in range(3)]

    first = client.get("/api/mobile/scans?limit=2&offset=0").json()
    assert first["total"] == 3
    assert first["hasMore"] is True
    assert [s["scanId"] for s in first["scans"]] == [ids[2], ids[1]]

    last = client.get("/api/mobile/scans?limit=2&offset=2").json()
    assert last["hasMore"] is False
    assert [s["scanId"] for s in last["scans"]] == [ids[0]]


def test_history_full_list_when_unpaged(client):
    ids = [_create_scan(client, f"scan-{i}") for i in range(3)]
    body = client.get("/api/mobile/scans").json()
    assert [s["scanId"] for s in body["scans"]] == list(reversed(ids))


def test_history_filters(client):
    a = _create_scan(client, "history-a")
    b = _create_scan(client, "history-b")
    client.post(f"/api/mobile/scans/{a}/finalize")  # empty -> 422, stays ingesting

    by_status = client.get("/api/mobile/scans?status=ingesting").json()
    assert {s["scanId"] for s in by_status["scans"]} == {a, b}

    by_client = client.get("/api/mobile/scans?clientScanId=history-a").json()
    assert [s["scanId"] for s in by_client["scans"]] == [a]


def test_assets_full_list_preserved_without_paging(client):
    scan_id = _create_scan(client)
    _ingest(client, scan_id, [_asset("a"), _asset("b", sha=BYE_HASH)])
    body = client.get(f"/api/mobile/scans/{scan_id}/assets").json()
    assert [a["clientAssetId"] for a in body["assets"]] == ["a", "b"]


def test_assets_pagination_envelope(client):
    scan_id = _create_scan(client)
    _ingest(client, scan_id, [_asset(str(i), sha=hashlib.sha256(str(i).encode()).hexdigest()) for i in range(5)])

    page = client.get(f"/api/mobile/scans/{scan_id}/assets?limit=2&offset=1").json()
    assert page["total"] == 5
    assert page["hasMore"] is True
    assert len(page["assets"]) == 2


# ---------------------------------------------------------------------------
# Validation
# ---------------------------------------------------------------------------


def test_invalid_pagination_rejected(client):
    scan_id = _create_scan(client)
    for query in ("limit=0", "limit=501", "offset=-1"):
        response = client.get(f"/api/mobile/scans?{query}")
        assert response.status_code == 422, query


def test_invalid_filters_rejected(client):
    scan_id = _create_scan(client)
    cases = [
        f"/api/mobile/scans?status=unknown",
        f"/api/mobile/scans/{scan_id}/assets?searchIn=bogus",
        f"/api/mobile/scans/{scan_id}/assets?sort=bogus",
        f"/api/mobile/scans/{scan_id}/assets?order=sideways",
        f"/api/mobile/scans/{scan_id}/assets?uploadState=bogus",
        f"/api/mobile/scans/{scan_id}/assets?minSizeBytes=10&maxSizeBytes=1",
        f"/api/mobile/scans/{scan_id}/assets?q=" + "x" * 129,
        f"/api/mobile/scans/{scan_id}/assets/1/content?maxCharacters=0",
        f"/api/mobile/scans/{scan_id}/assets/1/content?maxCharacters=200001",
        f"/api/mobile/scans/{scan_id}/duplicates?minFileCount=1",
    ]
    for path in cases:
        response = client.get(path)
        assert response.status_code == 422, path
        assert response.json()["error"]["code"] != "internal_error"


# ---------------------------------------------------------------------------
# Search and filtering
# ---------------------------------------------------------------------------


def test_search_label_is_case_insensitive_and_literal(client):
    scan_id = _create_scan(client)
    _ingest(
        client,
        scan_id,
        [
            _asset("a", label="Holiday.txt", sha=hashlib.sha256(b"1").hexdigest()),
            _asset("b", label="report_2026.txt", sha=hashlib.sha256(b"2").hexdigest()),
        ],
    )

    hit = client.get(f"/api/mobile/scans/{scan_id}/assets?q=holiday").json()
    assert [a["clientAssetId"] for a in hit["assets"]] == ["a"]

    # "_" is literal, not a wildcard.
    literal = client.get(f"/api/mobile/scans/{scan_id}/assets?q=_").json()
    assert [a["clientAssetId"] for a in literal["assets"]] == ["b"]


def test_search_content_only_matches_stored_text(client, db_path):
    scan_id = _create_scan(client)
    _ingest(client, scan_id, [_asset("a"), _asset("b", sha=BYE_HASH)])
    _set_content(db_path, 1, upload_state="extracted", status="success", text="secret needle", characters=13, words=2)
    _set_content(db_path, 2, upload_state="extracted", status="success", text="haystack", characters=8, words=1)

    body = client.get(
        f"/api/mobile/scans/{scan_id}/assets?q=needle&searchIn=content"
    ).json()
    assert [a["clientAssetId"] for a in body["assets"]] == ["a"]


def test_search_content_excludes_metadata_only(client, db_path):
    scan_id = _create_scan(client)
    _ingest(client, scan_id, [_asset("a")])
    body = client.get(
        f"/api/mobile/scans/{scan_id}/assets?q=note&searchIn=content"
    ).json()
    assert body["assets"] == []
    assert body["total"] == 0


def test_search_all_unions_fields(client, db_path):
    scan_id = _create_scan(client)
    _ingest(
        client,
        scan_id,
        [
            _asset("a", label="alpha.txt", sha=hashlib.sha256(b"1").hexdigest()),
            _asset("b", label="beta.pdf", extension=".pdf", sha=hashlib.sha256(b"2").hexdigest()),
        ],
    )
    _set_content(db_path, 2, upload_state="extracted", status="success", text="gamma", characters=5, words=1)

    alpha = client.get(f"/api/mobile/scans/{scan_id}/assets?q=alpha&searchIn=all").json()
    assert [a["clientAssetId"] for a in alpha["assets"]] == ["a"]

    pdf = client.get(f"/api/mobile/scans/{scan_id}/assets?q=pdf&searchIn=all").json()
    assert [a["clientAssetId"] for a in pdf["assets"]] == ["b"]

    gamma = client.get(f"/api/mobile/scans/{scan_id}/assets?q=gamma&searchIn=all").json()
    assert [a["clientAssetId"] for a in gamma["assets"]] == ["b"]


def test_filters_combine(client):
    scan_id = _create_scan(client)
    _ingest(
        client,
        scan_id,
        [
            _asset("a", size=10, sha=hashlib.sha256(b"1").hexdigest()),
            _asset("b", size=100, sha=hashlib.sha256(b"2").hexdigest()),
        ],
    )
    body = client.get(
        f"/api/mobile/scans/{scan_id}/assets?minSizeBytes=50"
    ).json()
    assert [a["clientAssetId"] for a in body["assets"]] == ["b"]


def test_empty_search_returns_empty_list(client):
    scan_id = _create_scan(client)
    _ingest(client, scan_id, [_asset("a")])
    body = client.get(f"/api/mobile/scans/{scan_id}/assets?q=zzz").json()
    assert body["assets"] == []
    assert body["total"] == 0


# ---------------------------------------------------------------------------
# Content state mapping (every supported state)
# ---------------------------------------------------------------------------


def _content(client, scan_id, asset_id, query=""):
    return client.get(
        f"/api/mobile/scans/{scan_id}/assets/{asset_id}/content{query}"
    ).json()


def test_content_not_uploaded(client, db_path):
    scan_id = _create_scan(client)
    _ingest(client, scan_id, [_asset("a")])
    body = _content(client, scan_id, 1)
    assert body["available"] is False
    assert body["reason"] == "not_uploaded"
    assert body["extractionStatus"] == "not_extracted"


def test_content_success_and_truncation(client, db_path):
    scan_id = _create_scan(client)
    _ingest(client, scan_id, [_asset("a")])
    _set_content(
        db_path, 1, upload_state="extracted", status="success",
        text="abcdefghij", characters=10, words=1,
    )
    full = _content(client, scan_id, 1)
    assert full["available"] is True
    assert full["extractedText"] == "abcdefghij"
    assert full["characterCount"] == 10
    assert full["truncated"] is False

    cut = _content(client, scan_id, 1, "?maxCharacters=4")
    assert cut["extractedText"] == "abcd"
    assert cut["truncated"] is True
    assert cut["characterCount"] == 10  # stored count preserved


def test_content_no_text(client, db_path):
    scan_id = _create_scan(client)
    _ingest(client, scan_id, [_asset("a")])
    _set_content(db_path, 1, upload_state="extracted", status="no_text", text=None)
    body = _content(client, scan_id, 1)
    assert body["available"] is False
    assert body["reason"] == "empty"
    assert body["extractionStatus"] == "no_text"


def test_content_extraction_error(client, db_path):
    scan_id = _create_scan(client)
    _ingest(client, scan_id, [_asset("a")])
    _set_content(db_path, 1, upload_state="extracted", status="error", text=None)
    body = _content(client, scan_id, 1)
    assert body["available"] is False
    assert body["reason"] == "extraction_failed"


def test_content_expired_only_from_uploaded(client, db_path):
    scan_id = _create_scan(client)
    _ingest(client, scan_id, [_asset("a")])
    _set_content(db_path, 1, upload_state="uploaded", status=None)
    body = _content(client, scan_id, 1)
    assert body["available"] is False
    assert body["reason"] == "expired"
    assert body["extractionStatus"] == "expired"


def test_content_extracted_without_row_is_not_expired(client, db_path):
    scan_id = _create_scan(client)
    _ingest(client, scan_id, [_asset("a")])
    _set_content(db_path, 1, upload_state="extracted", status=None)
    body = _content(client, scan_id, 1)
    assert body["available"] is False
    assert body["reason"] == "not_extracted"


def test_content_failed_upload(client, db_path):
    scan_id = _create_scan(client)
    _ingest(client, scan_id, [_asset("a")])
    _set_content(db_path, 1, upload_state="failed", status=None)
    body = _content(client, scan_id, 1)
    assert body["available"] is False
    assert body["reason"] == "upload_failed"


def test_content_success_without_text_is_not_fabricated(client, db_path):
    scan_id = _create_scan(client)
    _ingest(client, scan_id, [_asset("a")])
    _set_content(db_path, 1, upload_state="extracted", status="success", text=None)
    body = _content(client, scan_id, 1)
    assert body["available"] is False
    assert body["reason"] == "not_extracted"


def test_success_null_text_is_consistent_across_both_endpoints(client, db_path):
    """A ``success`` row with NULL text must be unavailable on both endpoints."""

    scan_id = _create_scan(client)
    _ingest(client, scan_id, [_asset("a")])
    _set_content(db_path, 1, upload_state="extracted", status="success", text=None)

    detail = client.get(f"/api/mobile/scans/{scan_id}/assets/1").json()
    content = _content(client, scan_id, 1)

    for body in (detail["content"], content):
        assert body["available"] is False
        assert body["extractionStatus"] == "not_extracted"

    assert content["reason"] == "not_extracted"
    assert content["extractedText"] is None


def test_asset_detail_summary_matches_content(client, db_path):
    scan_id = _create_scan(client)
    _ingest(client, scan_id, [_asset("a")])
    _set_content(
        db_path, 1, upload_state="extracted", status="success",
        text="hello", characters=5, words=1,
    )
    body = client.get(f"/api/mobile/scans/{scan_id}/assets/1").json()
    assert body["content"]["available"] is True
    assert body["content"]["characterCount"] == 5
    assert "extractedText" not in body["content"]


def test_cross_scan_asset_is_not_found(client):
    scan_one = _create_scan(client, "scan-one")
    scan_two = _create_scan(client, "scan-two")
    _ingest(client, scan_one, [_asset("a")])

    assert client.get(f"/api/mobile/scans/{scan_two}/assets/1").status_code == 404
    assert (
        client.get(f"/api/mobile/scans/{scan_two}/assets/1/content").status_code
        == 404
    )


def test_no_filesystem_paths_exposed(client, db_path):
    scan_id = _create_scan(client)
    _ingest(client, scan_id, [_asset("a")])
    _set_content(db_path, 1, upload_state="extracted", status="success", text="/etc/passwd hello", characters=15, words=2)
    payload = client.get(f"/api/mobile/scans/{scan_id}/assets/1/content").json()
    # Stored text may itself contain a slash, but no *field* is a path.
    assert "filePath" not in payload
    assert "directoryPath" not in payload
    serialized = json.dumps(payload)
    for forbidden in ("/home/", "/tmp/", "temp_dir"):
        assert forbidden not in serialized


# ---------------------------------------------------------------------------
# Duplicates compatibility
# ---------------------------------------------------------------------------


def _finalized_duplicate_scan(client):
    scan_id = _create_scan(client)
    _ingest(client, scan_id, [_asset("a"), _asset("b", label="copy.txt")])
    response = client.post(f"/api/mobile/scans/{scan_id}/finalize")
    assert response.status_code == 200, response.text
    return scan_id


def test_duplicates_default_includes_assets(client):
    scan_id = _finalized_duplicate_scan(client)
    body = client.get(f"/api/mobile/scans/{scan_id}/duplicates").json()
    assert body["total"] == 1
    group = body["groups"][0]
    assert group["fileCount"] == 2
    assert len(group["assets"]) == 2


def test_duplicates_without_assets_keeps_fields(client):
    scan_id = _finalized_duplicate_scan(client)
    body = client.get(
        f"/api/mobile/scans/{scan_id}/duplicates?includeAssets=false"
    ).json()
    group = body["groups"][0]
    assert group["assets"] == []
    for key in ("id", "fileHash", "fileCount", "totalSizeBytes", "duplicateSizeBytes"):
        assert key in group


def test_duplicates_min_file_count_filters(client):
    scan_id = _finalized_duplicate_scan(client)
    body = client.get(
        f"/api/mobile/scans/{scan_id}/duplicates?minFileCount=3"
    ).json()
    assert body["groups"] == []
    assert body["total"] == 0


# ---------------------------------------------------------------------------
# Database error handling
# ---------------------------------------------------------------------------


def test_database_error_maps_to_503(client, monkeypatch):
    scan_id = _create_scan(client)
    _ingest(client, scan_id, [_asset("a")])

    from api.repository import mobile_ingestion as repo

    def _boom(*args, **kwargs):
        raise sqlite3.OperationalError("boom")

    monkeypatch.setattr(repo, "list_assets_page", _boom)

    response = client.get(f"/api/mobile/scans/{scan_id}/assets")
    assert response.status_code == 503
    assert response.json()["error"]["code"] == "database_unavailable"
    assert "boom" not in response.text


def test_read_transaction_rolls_back_on_error(db_path):
    from api.repository import mobile_ingestion as repo

    database = Database(database_path=db_path)
    repo.ensure_schema(database)
    with pytest.raises(RuntimeError):
        with repo.read_transaction(database) as connection:
            connection.execute("SELECT 1").fetchone()
            raise RuntimeError("stop")
    # The connection is closed; a fresh read still works.
    rows, total = repo.list_scans(database, limit=10, offset=0)
    assert total == 0
