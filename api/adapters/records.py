"""Adapters from existing database records / service output to API schemas.

Existing methods return a mix of ``sqlite3.Row`` and plain tuples. These
adapters accept either, normalise the values and convert timestamps through
:mod:`api.adapters.timestamps` so no historical value is silently converted.

No database method or table is changed by this module; it only reshapes data.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import Any

from api.adapters.categories import normalize_category
from api.adapters.timestamps import from_db_value
from api.schemas.records import (
    DuplicateFile,
    DuplicateGroup,
    DuplicateSummary,
    FileRecord,
    NearDuplicateFile,
    NearDuplicateGroup,
    NearDuplicateSummary,
    ScanRecord,
    StorageByCategory,
    StorageByExtension,
    StorageSummary,
)

RowLike = Mapping[str, Any] | Sequence[Any] | Any

_ALLOWED_SCAN_STATUS = {"completed", "partial", "failed", "running"}


# ---------------------------------------------------------------------------
# Low-level helpers
# ---------------------------------------------------------------------------


def _get(row: RowLike, key: str, index: int | None = None) -> Any:
    """Read a column from a Row, mapping or tuple.

    Rows from different existing methods have different widths, so a missing
    trailing column returns ``None`` rather than raising.
    """

    if isinstance(row, Mapping):
        return row.get(key)
    try:
        return row[key]  # sqlite3.Row supports string keys
    except (IndexError, KeyError, TypeError):
        pass
    if index is None:
        raise KeyError(key)
    try:
        return row[index]
    except (IndexError, KeyError, TypeError):
        return None


def _int(value: Any) -> int:
    if value is None:
        return 0
    return int(value)


# ---------------------------------------------------------------------------
# Scans
# ---------------------------------------------------------------------------


def adapt_scan_status(value: Any) -> tuple[str, str | None]:
    """Map a stored status without ever implying success.

    Known statuses are preserved. An unrecognised non-empty value becomes
    ``unknown`` and is returned as ``rawStatus`` so the original is not lost.
    A missing status is also ``unknown``, never ``completed``.
    """

    if value is None:
        return "unknown", None

    text = str(value).strip()
    if not text:
        return "unknown", None

    lowered = text.lower()
    if lowered in _ALLOWED_SCAN_STATUS:
        return lowered, None

    return "unknown", text


def adapt_scan_record(
    row: RowLike,
    interpret_as_zone: str | None = None,
) -> ScanRecord:
    """Adapt a ``get_scan_history``/``get_scan_by_id`` row.

    Desktop scan records always have a stored directory path. Mobile scans are
    never placed in the ``scans`` table, so ``source`` is always ``desktop``
    here. ``startedAt`` and ``completedAt`` are derived from the legacy naive
    columns and therefore remain timezone-unknown unless interpreted.
    """

    directory_path = _get(row, "directory_path", 1)
    started_raw = _get(row, "started_at", 2)
    completed_raw = _get(row, "completed_at", 3)
    started = from_db_value(started_raw, interpret_as_zone)
    status, raw_status = adapt_scan_status(_get(row, "status", 8))

    return ScanRecord(
        id=_int(_get(row, "id", 0)),
        source="desktop",
        directoryPath=directory_path,
        locationLabel=directory_path,
        filesFound=_int(_get(row, "files_found", 4)),
        filesProcessed=_int(_get(row, "files_processed", 5)),
        filesFailed=_int(_get(row, "files_failed", 6)),
        totalSizeBytes=_int(_get(row, "total_size_bytes", 7)),
        status=status,  # type: ignore[arg-type]
        rawStatus=raw_status,
        startedAt=started,
        completedAt=from_db_value(completed_raw, interpret_as_zone),
        # The same legacy value, exposed explicitly for clients that need it.
        legacyStartedAt=started,
    )


def adapt_scan_records(
    rows: Sequence[RowLike],
    interpret_as_zone: str | None = None,
) -> list[ScanRecord]:
    return [adapt_scan_record(row, interpret_as_zone) for row in rows]


# ---------------------------------------------------------------------------
# Files
# ---------------------------------------------------------------------------


def adapt_file_record(
    row: RowLike,
    interpret_as_zone: str | None = None,
) -> FileRecord:
    """Adapt a ``get_files_by_scan`` row."""

    return FileRecord(
        id=_int(_get(row, "id", 0)),
        filePath=_get(row, "file_path", 1),
        fileName=_get(row, "file_name", 2),
        extension=_get(row, "extension", 3),
        category=normalize_category(_get(row, "category", 4)),  # type: ignore[arg-type]
        sizeBytes=_int(_get(row, "size_bytes", 5)),
        createdAt=from_db_value(_get(row, "created_at", 6), interpret_as_zone),
        modifiedAt=from_db_value(_get(row, "modified_at", 7), interpret_as_zone),
        accessedAt=from_db_value(_get(row, "accessed_at", 8), interpret_as_zone),
        mimeType=_get(row, "mime_type", 9),
    )


def adapt_file_records(
    rows: Sequence[RowLike],
    interpret_as_zone: str | None = None,
) -> list[FileRecord]:
    return [adapt_file_record(row, interpret_as_zone) for row in rows]


# ---------------------------------------------------------------------------
# Storage
# ---------------------------------------------------------------------------


def adapt_storage_summary(row: RowLike) -> StorageSummary:
    """Adapt the ``(total_files, total_size_bytes)`` tuple."""

    return StorageSummary(
        totalFiles=_int(_get(row, "total_files", 0)),
        totalSizeBytes=_int(_get(row, "total_size_bytes", 1)),
    )


def adapt_storage_by_extension(rows: Sequence[RowLike]) -> list[StorageByExtension]:
    return [
        StorageByExtension(
            extension=_get(row, "extension", 0) or "",
            files=_int(_get(row, "file_count", 1)),
            sizeBytes=_int(_get(row, "total_size_bytes", 2)),
        )
        for row in rows
    ]


def adapt_storage_by_category(rows: Sequence[RowLike]) -> list[StorageByCategory]:
    """Adapt ``(category, file_count, total_size_bytes)`` rows.

    ``category`` is always NULL today, so every row becomes ``Other``. Rows
    that normalise to the same category are merged so the contract never
    returns duplicate category keys.
    """

    merged: dict[str, StorageByCategory] = {}
    for row in rows:
        category = normalize_category(_get(row, "category", 0))
        files = _int(_get(row, "file_count", 1))
        size = _int(_get(row, "total_size_bytes", 2))
        existing = merged.get(category)
        if existing is None:
            merged[category] = StorageByCategory(
                category=category,
                files=files,
                sizeBytes=size,
            )
        else:
            existing.files += files
            existing.sizeBytes += size

    return sorted(merged.values(), key=lambda item: item.sizeBytes, reverse=True)


# ---------------------------------------------------------------------------
# Duplicate summaries
# ---------------------------------------------------------------------------


def adapt_duplicate_summary(row: RowLike) -> DuplicateSummary:
    """Adapt the ``(groups, files, bytes)`` tuple from ``get_duplicate_summary``."""

    return DuplicateSummary(
        duplicateGroupCount=_int(_get(row, "group_count", 0)),
        duplicateFileCount=_int(_get(row, "file_count", 1)),
        duplicateStorageBytes=_int(_get(row, "duplicate_size_bytes", 2)),
    )


def adapt_duplicate_summary_dict(summary: Mapping[str, Any]) -> DuplicateSummary:
    """Adapt ``DuplicateAnalyticsService.get_duplicate_summary`` (a dict)."""

    return DuplicateSummary(
        duplicateGroupCount=_int(summary.get("duplicate_group_count")),
        duplicateFileCount=_int(summary.get("duplicate_file_count")),
        duplicateStorageBytes=_int(summary.get("duplicate_storage_bytes")),
    )


def adapt_near_duplicate_summary(row: RowLike) -> NearDuplicateSummary:
    return NearDuplicateSummary(
        nearDuplicateGroupCount=_int(_get(row, "group_count", 0)),
        nearDuplicateFileCount=_int(_get(row, "file_count", 1)),
        nearDuplicateStorageBytes=_int(_get(row, "duplicate_size_bytes", 2)),
    )


# ---------------------------------------------------------------------------
# Duplicate groups
# ---------------------------------------------------------------------------


def adapt_duplicate_file(row: RowLike) -> DuplicateFile:
    file_path = _get(row, "file_path", 3) or ""
    return DuplicateFile(
        id=_int(_get(row, "id", 0)),
        fileId=_int(_get(row, "file_id", 2)),
        filePath=file_path,
        fileName=_basename(file_path),
        sizeBytes=_int(_get(row, "file_size_bytes", 4)),
        modifiedAt=None,
    )


def adapt_duplicate_group(
    row: RowLike,
    files: Sequence[RowLike] | None = None,
    interpret_as_zone: str | None = None,
) -> DuplicateGroup:
    return DuplicateGroup(
        id=_int(_get(row, "id", 0)),
        scanId=_int(_get(row, "scan_id", 1)),
        fileHash=_get(row, "file_hash", 2),
        fileCount=_int(_get(row, "file_count", 3)),
        totalSizeBytes=_int(_get(row, "total_size_bytes", 4)),
        duplicateSizeBytes=_int(_get(row, "duplicate_size_bytes", 5)),
        createdAt=from_db_value(_get(row, "created_at", 6), interpret_as_zone),
        files=[adapt_duplicate_file(item) for item in (files or [])],
    )


def adapt_near_duplicate_file(row: RowLike) -> NearDuplicateFile:
    return NearDuplicateFile(
        id=_int(_get(row, "id", 0)),
        fileId=_int(_get(row, "file_id", 2)),
        filePath=_get(row, "file_path", 3),
        sizeBytes=_int(_get(row, "file_size_bytes", 4)),
        perceptualHash=_get(row, "perceptual_hash", 5) or "",
        similarityDistance=_int(_get(row, "similarity_distance", 6)),
    )


def adapt_near_duplicate_group(
    row: RowLike,
    files: Sequence[RowLike] | None = None,
    interpret_as_zone: str | None = None,
) -> NearDuplicateGroup:
    return NearDuplicateGroup(
        groupId=_int(_get(row, "id", 0)),
        scanId=_int(_get(row, "scan_id", 1)),
        representativeHash=_get(row, "representative_hash", 2),
        fileCount=_int(_get(row, "file_count", 3)),
        totalSizeBytes=_int(_get(row, "total_size_bytes", 4)),
        duplicateSizeBytes=_int(_get(row, "duplicate_size_bytes", 5)),
        threshold=_int(_get(row, "similarity_threshold", 6)),
        createdAt=from_db_value(_get(row, "created_at", 7), interpret_as_zone),
        files=[adapt_near_duplicate_file(item) for item in (files or [])],
    )


def _basename(path: str) -> str:
    if not path:
        return ""
    # Works for both POSIX and Windows-style stored paths without importing os.
    return path.replace("\\", "/").rsplit("/", 1)[-1]
