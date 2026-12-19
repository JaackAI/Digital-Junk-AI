"""Phase 3 tests: read-only storage, scans and duplicate endpoints.

A temporary database is created with the existing ``Database.initialize`` and
seeded with plain SQL inserts (the API performs no writes). No production
database or schema is touched.

Run with::

    .venv/bin/python -m pytest tests/test_api_readonly.py -q
"""

from __future__ import annotations

from collections.abc import Iterator

import pytest
from fastapi.testclient import TestClient

from api.config import ApiConfig
from api.deps import ServiceContainer, _build_services_cached, build_services
from api.main import create_app
from app.database.database import Database


# ---------------------------------------------------------------------------
# Fixtures
# ---------------------------------------------------------------------------


def _make_app(db_path: str, *, auth: bool = False, token: str | None = None):
    config = ApiConfig(
        bind_host="127.0.0.1" if not auth else "0.0.0.0",
        database_path=db_path,
        debug=True,
        auth_required=auth,
        api_token=token,
    )
    return create_app(config)


@pytest.fixture()
def empty_db(tmp_path) -> Iterator[str]:
    path = str(tmp_path / "empty.db")
    Database(database_path=path).initialize()
    _build_services_cached.cache_clear()
    yield path
    _build_services_cached.cache_clear()


@pytest.fixture()
def seeded_db(tmp_path) -> Iterator[str]:
    path = str(tmp_path / "seeded.db")
    database = Database(database_path=path)
    database.initialize()

    with database.get_connection() as connection:
        connection.execute(
            """
            INSERT INTO scans (
                directory_path, started_at, completed_at,
                files_found, files_processed, files_failed,
                total_size_bytes, status
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                "/home/user/Pictures",
                "2026-12-18T10:00:00",
                "2026-12-18T10:05:00",
                3,
                3,
                0,
                6000,
                "completed",
            ),
        )
        first_scan = connection.execute("SELECT last_insert_rowid()").fetchone()[0]

        connection.execute(
            """
            INSERT INTO scans (
                directory_path, started_at, completed_at,
                files_found, files_processed, files_failed,
                total_size_bytes, status
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                "/home/user/Downloads",
                "2026-12-19T09:00:00",
                None,
                1,
                1,
                0,
                500,
                "running",
            ),
        )
        second_scan = connection.execute("SELECT last_insert_rowid()").fetchone()[0]

        files = [
            (first_scan, "/home/user/Pictures/a.jpg", "a.jpg", ".jpg", 1000,
             "2026-12-17T08:00:00", "2026-12-17T08:00:00", None, "image/jpeg"),
            (first_scan, "/home/user/Pictures/b.jpg", "b.jpg", ".jpg", 1000,
             "2026-12-17T08:00:00", "2026-12-17T08:00:00", None, "image/jpeg"),
            (first_scan, "/home/user/Pictures/report.pdf", "report.pdf", ".pdf", 4000,
             "2026-12-17T08:00:00", "2026-12-17T08:00:00", None, "application/pdf"),
            (second_scan, "/home/user/Downloads/c.txt", "c.txt", ".txt", 500,
             None, None, None, "text/plain"),
        ]
        for row in files:
            connection.execute(
                """
                INSERT INTO files (
                    scan_id, file_path, file_name, extension, category,
                    size_bytes, created_at, modified_at, accessed_at, mime_type
                ) VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, ?)
                """,
                row,
            )

        first_file_id = connection.execute(
            "SELECT id FROM files WHERE file_path = '/home/user/Pictures/a.jpg'"
        ).fetchone()[0]
        second_file_id = connection.execute(
            "SELECT id FROM files WHERE file_path = '/home/user/Pictures/b.jpg'"
        ).fetchone()[0]

        connection.execute(
            """
            INSERT INTO duplicate_groups (
                scan_id, file_hash, file_count,
                total_size_bytes, duplicate_size_bytes, created_at
            ) VALUES (?, 'hash-1', 2, 2000, 1000, '2026-12-18T10:04:00')
            """,
            (first_scan,),
        )
        group_id = connection.execute(
            "SELECT last_insert_rowid()"
        ).fetchone()[0]

        connection.executemany(
            """
            INSERT INTO duplicate_files (
                duplicate_group_id, file_id, file_path, file_size_bytes
            ) VALUES (?, ?, ?, ?)
            """,
            [
                (group_id, first_file_id, "/home/user/Pictures/a.jpg", 1000),
                (group_id, second_file_id, "/home/user/Pictures/b.jpg", 1000),
            ],
        )

        connection.execute(
            """
            INSERT INTO near_duplicate_groups (
                scan_id, representative_hash, file_count,
                total_size_bytes, duplicate_size_bytes,
                similarity_threshold, created_at
            ) VALUES (?, 'phash-1', 2, 2000, 1000, 8, '2026-12-18T10:04:30')
            """,
            (first_scan,),
        )
        near_group_id = connection.execute(
            "SELECT last_insert_rowid()"
        ).fetchone()[0]

        connection.executemany(
            """
            INSERT INTO near_duplicate_files (
                near_duplicate_group_id, file_id, file_path,
                file_size_bytes, perceptual_hash, similarity_distance
            ) VALUES (?, ?, ?, ?, ?, ?)
            """,
            [
                (near_group_id, first_file_id, "/home/user/Pictures/a.jpg", 1000, "ff00", 0),
                (near_group_id, second_file_id, "/home/user/Pictures/b.jpg", 1000, "ff01", 3),
            ],
        )

    _build_services_cached.cache_clear()
    yield path
    _build_services_cached.cache_clear()


def _client(db_path: str) -> TestClient:
    return TestClient(_make_app(db_path))


# ---------------------------------------------------------------------------
# Empty database
# ---------------------------------------------------------------------------


def test_empty_storage_summary(empty_db: str) -> None:
    response = _client(empty_db).get("/api/storage/summary")
    assert response.status_code == 200
    assert response.json() == {
        "totalFiles": 0,
        "totalSizeBytes": 0,
        "fileTypes": 0,
        "duplicateGroups": 0,
        "duplicateFiles": 0,
        "recoverableBytes": 0,
        "nearDuplicateGroups": 0,
        "nearDuplicateFiles": 0,
    }


def test_empty_collections_return_lists(empty_db: str) -> None:
    client = _client(empty_db)
    for path in (
        "/api/storage/by-extension",
        "/api/storage/by-category",
        "/api/storage/largest-files",
        "/api/scans",
        "/api/duplicates",
        "/api/duplicates/near",
    ):
        response = client.get(path)
        assert response.status_code == 200, path
        assert response.json() == [], path


def test_empty_latest_scope(empty_db: str) -> None:
    client = _client(empty_db)
    summary = client.get("/api/storage/summary", params={"scope": "latest"})
    assert summary.status_code == 200
    assert summary.json()["totalFiles"] == 0
    largest = client.get("/api/storage/largest-files", params={"scope": "latest"})
    assert largest.json() == []


# ---------------------------------------------------------------------------
# Storage aggregation
# ---------------------------------------------------------------------------


def test_storage_summary_scope_all(seeded_db: str) -> None:
    body = _client(seeded_db).get("/api/storage/summary").json()

    # 4 files: 1000 + 1000 + 4000 + 500
    assert body["totalFiles"] == 4
    assert body["totalSizeBytes"] == 6500
    assert body["fileTypes"] == 3  # .jpg, .pdf, .txt
    assert body["duplicateGroups"] == 1
    assert body["duplicateFiles"] == 2
    assert body["recoverableBytes"] == 1000
    assert body["nearDuplicateGroups"] == 1
    assert body["nearDuplicateFiles"] == 2


def test_storage_by_extension_aggregates(seeded_db: str) -> None:
    rows = _client(seeded_db).get("/api/storage/by-extension").json()
    by_ext = {row["extension"]: row for row in rows}

    assert by_ext[".jpg"]["files"] == 2
    assert by_ext[".jpg"]["sizeBytes"] == 2000
    assert by_ext[".pdf"]["files"] == 1
    assert by_ext[".txt"]["sizeBytes"] == 500


def test_storage_by_category_normalises_to_other(seeded_db: str) -> None:
    rows = _client(seeded_db).get("/api/storage/by-category").json()
    assert rows == [{"category": "Other", "files": 4, "sizeBytes": 6500}]


def test_largest_files_respects_limit(seeded_db: str) -> None:
    rows = _client(seeded_db).get(
        "/api/storage/largest-files", params={"limit": 2}
    ).json()

    assert len(rows) == 2
    assert rows[0]["fileName"] == "report.pdf"
    assert rows[1]["sizeBytes"] == 1000
    assert rows[0]["category"] == "Other"


# ---------------------------------------------------------------------------
# Scan filtering
# ---------------------------------------------------------------------------


def test_scan_history(seeded_db: str) -> None:
    rows = _client(seeded_db).get("/api/scans").json()

    assert len(rows) == 2
    assert {row["source"] for row in rows} == {"desktop"}
    newest = rows[0]
    assert newest["status"] == "running"
    assert newest["startedAt"]["kind"] == "naive_server_local"
    assert newest["startedAt"]["epochMs"] is None
    assert newest["rawStatus"] is None


def test_scan_history_filter_by_id(seeded_db: str) -> None:
    all_rows = _client(seeded_db).get("/api/scans").json()
    target_id = all_rows[1]["id"]

    rows = _client(seeded_db).get(
        "/api/scans", params={"scanId": target_id}
    ).json()

    assert len(rows) == 1
    assert rows[0]["id"] == target_id
    assert rows[0]["status"] == "completed"


def test_scan_history_source_mobile_is_empty(seeded_db: str) -> None:
    rows = _client(seeded_db).get(
        "/api/scans", params={"source": "mobile"}
    ).json()
    assert rows == []


def test_scan_history_pagination(seeded_db: str) -> None:
    rows = _client(seeded_db).get(
        "/api/scans", params={"limit": 1, "offset": 1}
    ).json()
    assert len(rows) == 1
    assert rows[0]["status"] == "completed"


def test_storage_scan_scope(seeded_db: str) -> None:
    scans = _client(seeded_db).get("/api/scans").json()
    completed_id = scans[1]["id"]

    summary = _client(seeded_db).get(
        "/api/storage/summary",
        params={"scope": "scan", "scanId": completed_id},
    ).json()

    assert summary["totalFiles"] == 3
    assert summary["totalSizeBytes"] == 6000
    assert summary["duplicateGroups"] == 1


def test_storage_latest_scope(seeded_db: str) -> None:
    body = _client(seeded_db).get(
        "/api/storage/summary", params={"scope": "latest"}
    ).json()
    # Latest scan is the running Downloads scan with one file.
    assert body["totalFiles"] == 1
    assert body["totalSizeBytes"] == 500


# ---------------------------------------------------------------------------
# Duplicates
# ---------------------------------------------------------------------------


def test_duplicates_mapping(seeded_db: str) -> None:
    groups = _client(seeded_db).get("/api/duplicates").json()

    assert len(groups) == 1
    group = groups[0]
    assert group["fileCount"] == 2
    assert group["fileHash"] == "hash-1"
    assert group["createdAt"]["kind"] == "naive_server_local"
    assert len(group["files"]) == 2
    assert group["files"][0]["fileName"] == "a.jpg"
    assert group["files"][0]["modifiedAt"] is None


def test_duplicates_scan_filter_and_include_files(seeded_db: str) -> None:
    scans = _client(seeded_db).get("/api/scans").json()
    running_id = scans[0]["id"]
    completed_id = scans[1]["id"]

    none = _client(seeded_db).get(
        "/api/duplicates", params={"scanId": running_id}
    ).json()
    assert none == []

    without_files = _client(seeded_db).get(
        "/api/duplicates",
        params={"scanId": completed_id, "includeFiles": False},
    ).json()
    assert len(without_files) == 1
    assert without_files[0]["files"] == []


def test_near_duplicates_mapping(seeded_db: str) -> None:
    groups = _client(seeded_db).get("/api/duplicates/near").json()

    assert len(groups) == 1
    group = groups[0]
    assert group["groupId"] >= 1
    assert group["threshold"] == 8
    assert group["representativeHash"] == "phash-1"
    assert group["files"][1]["similarityDistance"] == 3


def test_near_duplicates_scan_filter(seeded_db: str) -> None:
    scans = _client(seeded_db).get("/api/scans").json()
    running_id = scans[0]["id"]
    groups = _client(seeded_db).get(
        "/api/duplicates/near", params={"scanId": running_id}
    ).json()
    assert groups == []


# ---------------------------------------------------------------------------
# Validation
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("path", "params", "code"),
    [
        ("/api/storage/summary", {"scope": "bogus"}, "invalid_scope"),
        ("/api/storage/summary", {"scope": "scan"}, "missing_scan_id"),
        ("/api/scans", {"scanId": 0}, "invalid_scan_id"),
        ("/api/duplicates", {"scanId": 0}, "invalid_scan_id"),
        ("/api/storage/largest-files", {"limit": 0}, "validation_error"),
        ("/api/storage/largest-files", {"limit": 1000}, "validation_error"),
        ("/api/scans", {"source": "tablet"}, "invalid_source"),
    ],
)
def test_invalid_query_parameters(
    seeded_db: str, path: str, params: dict, code: str
) -> None:
    response = _client(seeded_db).get(path, params=params)
    assert response.status_code == 422
    assert response.json()["error"]["code"] == code


def test_missing_scan_returns_404(seeded_db: str) -> None:
    response = _client(seeded_db).get(
        "/api/storage/summary", params={"scope": "scan", "scanId": 999}
    )
    assert response.status_code == 404
    assert response.json()["error"]["code"] == "not_found"


def test_invalid_timezone_rejected(seeded_db: str) -> None:
    response = _client(seeded_db).get(
        "/api/scans", params={"interpretNaiveAsZone": "Not/AZone"}
    )
    assert response.status_code == 422
    assert response.json()["error"]["code"] == "invalid_timezone"


def test_timestamps_interpreted_only_when_requested(seeded_db: str) -> None:
    plain = _client(seeded_db).get("/api/scans").json()[0]
    interpreted = _client(seeded_db).get(
        "/api/scans", params={"interpretNaiveAsZone": "Asia/Kolkata"}
    ).json()[0]

    assert plain["startedAt"]["epochMs"] is None
    assert interpreted["startedAt"]["epochMs"] is not None
    assert interpreted["startedAt"]["assumedZone"] is True


# ---------------------------------------------------------------------------
# Authentication
# ---------------------------------------------------------------------------


def test_readonly_endpoints_require_auth(seeded_db: str) -> None:
    client = TestClient(_make_app(seeded_db, auth=True, token="secret"))

    for path in (
        "/api/storage/summary",
        "/api/storage/by-extension",
        "/api/storage/by-category",
        "/api/storage/largest-files",
        "/api/scans",
        "/api/duplicates",
        "/api/duplicates/near",
    ):
        assert client.get(path).status_code == 401, path

    ok = client.get(
        "/api/storage/summary",
        headers={"Authorization": "Bearer secret"},
    )
    assert ok.status_code == 200
