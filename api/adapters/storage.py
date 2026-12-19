"""Aggregation helpers over existing record data.

Used only for scopes the existing database methods do not expose directly
(per-scan extension/category/size breakdowns). They consume rows returned by
existing methods such as ``get_files_by_scan`` and never write to the database.
"""

from __future__ import annotations

from collections.abc import Sequence

from api.adapters.categories import normalize_category
from api.adapters.records import _get, _int
from api.schemas.records import (
    StorageByCategory,
    StorageByExtension,
    StorageSummary,
)


def summarize_files(rows: Sequence[object]) -> tuple[int, int, int]:
    """Return ``(file_count, total_bytes, distinct_extension_count)``."""

    count = 0
    total = 0
    extensions: set[str] = set()

    for row in rows:
        count += 1
        total += _int(_get(row, "size_bytes", 5))
        extension = (_get(row, "extension", 3) or "").strip().lower()
        if extension:
            extensions.add(extension)

    return count, total, len(extensions)


def by_extension(rows: Sequence[object]) -> list[StorageByExtension]:
    merged: dict[str, StorageByExtension] = {}

    for row in rows:
        extension = (_get(row, "extension", 3) or "").strip().lower()
        size = _int(_get(row, "size_bytes", 5))
        existing = merged.get(extension)
        if existing is None:
            merged[extension] = StorageByExtension(
                extension=extension,
                files=1,
                sizeBytes=size,
            )
        else:
            existing.files += 1
            existing.sizeBytes += size

    return sorted(merged.values(), key=lambda item: item.sizeBytes, reverse=True)


def by_category(rows: Sequence[object]) -> list[StorageByCategory]:
    merged: dict[str, StorageByCategory] = {}

    for row in rows:
        category = normalize_category(_get(row, "category", 4))
        size = _int(_get(row, "size_bytes", 5))
        existing = merged.get(category)
        if existing is None:
            merged[category] = StorageByCategory(
                category=category,
                files=1,
                sizeBytes=size,
            )
        else:
            existing.files += 1
            existing.sizeBytes += size

    return sorted(merged.values(), key=lambda item: item.sizeBytes, reverse=True)


def summary_from_rows(
    rows: Sequence[object],
    *,
    duplicate_groups: int = 0,
    duplicate_files: int = 0,
    recoverable_bytes: int = 0,
    near_duplicate_groups: int = 0,
    near_duplicate_files: int = 0,
) -> StorageSummary:
    count, total, file_types = summarize_files(rows)
    return StorageSummary(
        totalFiles=count,
        totalSizeBytes=total,
        fileTypes=file_types,
        duplicateGroups=duplicate_groups,
        duplicateFiles=duplicate_files,
        recoverableBytes=recoverable_bytes,
        nearDuplicateGroups=near_duplicate_groups,
        nearDuplicateFiles=near_duplicate_files,
    )


def largest(rows: Sequence[object], limit: int) -> list[object]:
    return sorted(
        rows,
        key=lambda row: _int(_get(row, "size_bytes", 5)),
        reverse=True,
    )[:limit]
