"""Phase 2 tests: timestamps, categories and record adapters.

Run with::

    .venv/bin/python -m pytest tests/test_api_timestamps.py -q
"""

from __future__ import annotations

import sqlite3
from datetime import datetime, timedelta, timezone

import pytest

from api.adapters import categories, records, timestamps
from api.adapters.timestamps import (
    TimestampParseError,
    from_db_value,
    from_device_reported,
    from_naive_server_local,
    from_utc,
    now_utc,
)
from api.errors import ApiError


# ---------------------------------------------------------------------------
# Timestamps
# ---------------------------------------------------------------------------


def test_utc_aware_conversion_reports_real_instant() -> None:
    dt = datetime(2026, 12, 19, 6, 30, tzinfo=timezone.utc)
    result = from_utc(dt)

    assert result.kind == "utc"
    assert result.offset == "+00:00"
    assert result.epochMs == int(dt.timestamp() * 1000)
    assert result.assumedZone is False
    assert result.zone is None


def test_offset_aware_string_is_normalised_to_utc() -> None:
    result = from_utc("2026-12-19T12:00:00+05:30")

    assert result.kind == "utc"
    assert result.offset == "+00:00"
    assert result.iso == "2026-12-19T06:30:00+00:00"
    assert result.epochMs is not None


def test_from_utc_rejects_naive_input() -> None:
    with pytest.raises(TimestampParseError):
        from_utc("2026-12-19T06:30:00")


def test_naive_timestamp_is_preserved_as_unknown() -> None:
    result = from_naive_server_local("2026-12-19T06:30:00")

    assert result.kind == "naive_server_local"
    assert result.raw == "2026-12-19T06:30:00"
    assert result.iso == "2026-12-19T06:30:00"
    assert result.offset is None
    assert result.zone is None
    assert result.epochMs is None
    assert result.assumedZone is False
    assert result.resolution == "timezone_unknown"


def test_uninterpreted_naive_matches_exact_contract() -> None:
    """Regression: an uninterpreted historical value makes no zone claim."""

    result = from_naive_server_local("2026-12-19T06:30:00")

    assert result.kind == "naive_server_local"
    assert result.offset is None
    assert result.zone is None
    assert result.assumedZone is False
    assert result.resolution == "timezone_unknown"
    assert result.epochMs is None


def test_naive_timestamp_interpreted_with_explicit_zone() -> None:
    result = from_naive_server_local(
        "2026-12-19T06:30:00",
        interpret_as_zone="Asia/Kolkata",
    )

    assert result.kind == "naive_server_local"
    assert result.offset == "+05:30"
    assert result.zone == "Asia/Kolkata"
    assert result.assumedZone is True
    assert result.resolution == "interpreted_with_explicit_zone"
    assert result.epochMs is not None


def test_invalid_timezone_is_rejected() -> None:
    with pytest.raises(ApiError) as excinfo:
        from_naive_server_local(
            "2026-12-19T06:30:00",
            interpret_as_zone="Not/AZone",
        )

    assert excinfo.value.status_code == 422
    assert excinfo.value.code == "invalid_timezone"


def test_blank_timezone_is_rejected() -> None:
    with pytest.raises(ApiError):
        from_naive_server_local(
            "2026-12-19T06:30:00",
            interpret_as_zone="   ",
        )


def test_device_reported_timestamp_is_unconverted() -> None:
    result = from_device_reported("2026-11-02T18:04:00")

    assert result is not None
    assert result.kind == "device_reported"
    assert result.offset is None
    assert result.zone is None
    assert result.epochMs is None
    assert result.assumedZone is False
    assert result.resolution == "device_reported"


def test_device_reported_can_be_interpreted_explicitly() -> None:
    result = from_device_reported(
        "2026-11-02T18:04:00",
        interpret_as_zone="Europe/Berlin",
    )

    assert result is not None
    assert result.kind == "device_reported"
    assert result.zone == "Europe/Berlin"
    assert result.epochMs is not None
    assert result.resolution == "interpreted_with_explicit_zone"


def test_device_reported_none_stays_none() -> None:
    assert from_device_reported(None) is None


def test_null_db_value_stays_none() -> None:
    assert from_db_value(None) is None


def test_from_db_value_routes_aware_and_naive() -> None:
    aware = from_db_value("2026-12-19T01:00:00+00:00")
    naive = from_db_value("2026-12-19T01:00:00")

    assert aware is not None and aware.kind == "utc"
    assert naive is not None and naive.kind == "naive_server_local"
    assert naive.epochMs is None


def test_unparseable_timestamp_raises() -> None:
    with pytest.raises(TimestampParseError):
        from_naive_server_local("not-a-date")


def test_now_utc_is_a_real_instant() -> None:
    before = datetime.now(timezone.utc)
    result = now_utc()
    after = datetime.now(timezone.utc)

    assert result.kind == "utc"
    assert result.epochMs is not None
    assert int(before.timestamp() * 1000) - 1000 <= result.epochMs
    assert result.epochMs <= int(after.timestamp() * 1000) + 1000


# ---------------------------------------------------------------------------
# Categories
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("value", "expected"),
    [
        (None, "Other"),
        ("", "Other"),
        ("   ", "Other"),
        ("Images", "Images"),
        ("images", "Images"),
        ("photo", "Images"),
        ("Documents", "Documents"),
        ("unknown", "Other"),
        ("mystery", "Other"),
    ],
)
def test_normalize_category(value: str | None, expected: str) -> None:
    assert categories.normalize_category(value) == expected


def test_category_from_extension() -> None:
    assert categories.category_from_extension(".jpg") == "Images"
    assert categories.category_from_extension("pdf") == "Documents"
    assert categories.category_from_extension(".exe") == "Other"
    assert categories.category_from_extension(None) == "Other"


# ---------------------------------------------------------------------------
# Record adapters (using real sqlite3 rows and tuples)
# ---------------------------------------------------------------------------


def _rows(sql: str, params: tuple = ()) -> list[sqlite3.Row]:
    connection = sqlite3.connect(":memory:")
    connection.row_factory = sqlite3.Row
    cursor = connection.cursor()
    cursor.execute(sql, params)
    return cursor.fetchall()


def test_adapt_scan_record_from_tuple_and_row() -> None:
    row_tuple = (
        1,
        "/home/user/Downloads",
        "2026-12-19T06:30:00",
        "2026-12-19T06:35:00",
        10,
        9,
        1,
        123456,
        "completed",
    )
    row_row = _rows(
        "SELECT 1 AS id, '/x' AS directory_path, '2026-12-19T06:30:00' AS started_at, "
        "NULL AS completed_at, 2 AS files_found, 2 AS files_processed, "
        "0 AS files_failed, 100 AS total_size_bytes, 'running' AS status"
    )[0]

    from_tuple = records.adapt_scan_record(row_tuple)
    from_row = records.adapt_scan_record(row_row)

    assert from_tuple.id == 1
    assert from_tuple.source == "desktop"
    assert from_tuple.directoryPath == "/home/user/Downloads"
    assert from_tuple.startedAt is not None
    assert from_tuple.startedAt.kind == "naive_server_local"
    assert from_tuple.startedAt.epochMs is None
    assert from_tuple.legacyStartedAt is not None
    assert from_tuple.status == "completed"

    assert from_row.directoryPath == "/x"
    assert from_row.completedAt is None
    assert from_row.status == "running"


def test_adapt_scan_record_interprets_only_when_asked() -> None:
    row = (1, "/x", "2026-12-19T06:30:00", None, 0, 0, 0, 0, "completed")

    plain = records.adapt_scan_record(row)
    interpreted = records.adapt_scan_record(row, interpret_as_zone="Asia/Kolkata")

    assert plain.startedAt is not None and plain.startedAt.epochMs is None
    assert interpreted.startedAt is not None
    assert interpreted.startedAt.epochMs is not None
    assert interpreted.startedAt.zone == "Asia/Kolkata"


def test_adapt_unknown_status_never_impersonates_completed() -> None:
    row = (1, "/x", "2026-12-19T06:30:00", None, 0, 0, 0, 0, "weird")
    adapted = records.adapt_scan_record(row)

    assert adapted.status == "unknown"
    assert adapted.rawStatus == "weird"


def test_adapt_missing_status_is_unknown() -> None:
    row = (1, "/x", "2026-12-19T06:30:00", None, 0, 0, 0, 0, None)
    adapted = records.adapt_scan_record(row)

    assert adapted.status == "unknown"
    assert adapted.rawStatus is None


def test_adapt_known_statuses_are_preserved() -> None:
    for status in ("completed", "partial", "failed", "running"):
        row = (1, "/x", None, None, 0, 0, 0, 0, status)
        adapted = records.adapt_scan_record(row)
        assert adapted.status == status
        assert adapted.rawStatus is None


def test_adapt_storage_by_category_merges_null_into_other() -> None:
    rows = [(None, 5, 1000), ("Images", 2, 500), ("bogus", 1, 10)]

    adapted = records.adapt_storage_by_category(rows)
    by_name = {item.category: item for item in adapted}

    assert by_name["Other"].files == 6
    assert by_name["Other"].sizeBytes == 1010
    assert by_name["Images"].files == 2


def test_adapt_storage_summary() -> None:
    summary = records.adapt_storage_summary((7, 4242))
    assert summary.totalFiles == 7
    assert summary.totalSizeBytes == 4242


def test_adapt_storage_by_extension() -> None:
    rows = [(".jpg", 3, 900), (None, 1, 10)]
    adapted = records.adapt_storage_by_extension(rows)
    assert adapted[0].extension == ".jpg"
    assert adapted[1].extension == ""


def test_adapt_duplicate_summary_shapes() -> None:
    tuple_summary = records.adapt_duplicate_summary((2, 6, 3000))
    assert tuple_summary.duplicateGroupCount == 2
    assert tuple_summary.duplicateFileCount == 6
    assert tuple_summary.duplicateStorageBytes == 3000

    dict_summary = records.adapt_duplicate_summary_dict(
        {
            "duplicate_group_count": 4,
            "duplicate_file_count": 9,
            "duplicate_storage_bytes": 1234,
        }
    )
    assert dict_summary.duplicateGroupCount == 4


def test_adapt_duplicate_group_with_files() -> None:
    group_tuple = (1, 10, "abc", 2, 2000, 1000, "2026-12-19T07:00:00")
    file_rows = [
        (1, 1, 11, "/a/x.jpg", 1000),
        (2, 1, 12, "/a/y.jpg", 1000),
    ]

    group = records.adapt_duplicate_group(group_tuple, file_rows)

    assert group.id == 1
    assert group.fileCount == 2
    assert group.createdAt is not None
    assert group.createdAt.kind == "naive_server_local"
    assert len(group.files) == 2
    assert group.files[0].fileId == 11


def test_adapt_near_duplicate_group_with_files() -> None:
    group_row = _rows(
        "SELECT 5 AS id, 10 AS scan_id, 'hash' AS representative_hash, "
        "2 AS file_count, 400 AS total_size_bytes, 200 AS duplicate_size_bytes, "
        "8 AS similarity_threshold, '2026-12-19T07:00:00' AS created_at"
    )[0]
    file_rows = [
        (1, 5, 21, "/a/1.jpg", 200, "ff00", 0),
        (2, 5, 22, "/a/2.jpg", 200, "ff01", 3),
    ]

    group = records.adapt_near_duplicate_group(group_row, file_rows)

    assert group.groupId == 5
    assert group.threshold == 8
    assert group.files[1].similarityDistance == 3


def test_adapt_file_record_normalises_category() -> None:
    row = (
        1,
        "/a/photo.jpg",
        "photo.jpg",
        ".jpg",
        None,
        1234,
        "2026-12-19T06:30:00",
        "2026-12-15T10:00:00",
        None,
        "image/jpeg",
    )

    adapted = records.adapt_file_record(row)

    assert adapted.category == "Other"
    assert adapted.modifiedAt is not None
    assert adapted.modifiedAt.kind == "naive_server_local"
    assert adapted.accessedAt is None
