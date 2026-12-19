"""Read-only storage endpoints.

Paths are preserved from the mobile contract:
``/api/storage/summary``, ``/by-extension``, ``/by-category``, ``/largest-files``.

All figures come from existing database methods. ``category`` remains
read-only: NULL/unknown values are presented as ``Other`` and nothing is
written back.
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, Query, Request

from api.adapters import storage as storage_aggregate
from api.adapters.records import (
    adapt_duplicate_summary_dict,
    adapt_near_duplicate_summary,
    adapt_storage_by_category,
    adapt_storage_by_extension,
    adapt_storage_summary,
)
from api.auth import require_auth
from api.deps import ServiceContainer, services_for_request
from api.errors import not_found
from api.routers.common import (
    DEFAULT_PAGE_LIMIT,
    resolve_scope,
    validate_limit,
    validate_scan_id,
)
from api.schemas.records import (
    FileRecord,
    StorageByCategory,
    StorageByExtension,
    StorageSummary,
)

router = APIRouter(
    prefix="/storage",
    tags=["storage"],
    dependencies=[Depends(require_auth)],
)


def _require_scan(services: ServiceContainer, scan_id: int) -> None:
    if services.database.get_scan_by_id(scan_id) is None:
        raise not_found(f"Scan {scan_id} was not found.")


def _scan_files(services: ServiceContainer, scan_id: int) -> list[object]:
    _require_scan(services, scan_id)
    return list(services.database.get_files_by_scan(scan_id))


def _latest_scan_id(services: ServiceContainer) -> int | None:
    latest = services.database.get_latest_scan()
    return None if latest is None else int(latest[0])


def _duplicate_counters(
    services: ServiceContainer,
    scan_id: int | None,
) -> dict[str, int]:
    if scan_id is None:
        dup = adapt_duplicate_summary_dict(
            services.duplicates.get_duplicate_summary()
        )
        near = adapt_near_duplicate_summary(
            services.database.get_near_duplicate_summary()
        )
    else:
        dup = adapt_duplicate_summary_dict(
            services.duplicates.get_duplicate_summary_by_scan(scan_id)
        )
        near = adapt_near_duplicate_summary(
            services.database.get_near_duplicate_summary_by_scan(scan_id)
        )

    return {
        "duplicate_groups": dup.duplicateGroupCount,
        "duplicate_files": dup.duplicateFileCount,
        "recoverable_bytes": dup.duplicateStorageBytes,
        "near_duplicate_groups": near.nearDuplicateGroupCount,
        "near_duplicate_files": near.nearDuplicateFileCount,
    }


@router.get("/summary", response_model=StorageSummary)
def storage_summary(
    request: Request,
    scope: str = Query(default="all"),
    scanId: int | None = Query(default=None),  # noqa: N803
    interpretNaiveAsZone: str | None = Query(default=None),  # noqa: N803
) -> StorageSummary:
    services = services_for_request(request)
    resolved = resolve_scope(scope, validate_scan_id(scanId))

    if resolved == "scan":
        assert scanId is not None
        rows = _scan_files(services, scanId)
        counters = _duplicate_counters(services, scanId)
        return storage_aggregate.summary_from_rows(rows, **counters)

    if resolved == "latest":
        latest_id = _latest_scan_id(services)
        if latest_id is None:
            return StorageSummary()
        rows = list(services.database.get_files_by_scan(latest_id))
        counters = _duplicate_counters(services, latest_id)
        return storage_aggregate.summary_from_rows(rows, **counters)

    # scope=all
    summary = adapt_storage_summary(services.database.get_storage_summary())
    by_extension = adapt_storage_by_extension(
        services.database.get_storage_by_extension()
    )
    counters = _duplicate_counters(services, None)
    return StorageSummary(
        totalFiles=summary.totalFiles,
        totalSizeBytes=summary.totalSizeBytes,
        fileTypes=len(by_extension),
        duplicateGroups=counters["duplicate_groups"],
        duplicateFiles=counters["duplicate_files"],
        recoverableBytes=counters["recoverable_bytes"],
        nearDuplicateGroups=counters["near_duplicate_groups"],
        nearDuplicateFiles=counters["near_duplicate_files"],
    )


@router.get("/by-extension", response_model=list[StorageByExtension])
def storage_by_extension(
    request: Request,
    scope: str = Query(default="all"),
    scanId: int | None = Query(default=None),  # noqa: N803
    limit: int = Query(default=DEFAULT_PAGE_LIMIT * 4, ge=1, le=500),
) -> list[StorageByExtension]:
    services = services_for_request(request)
    resolved = resolve_scope(scope, validate_scan_id(scanId))
    limit = validate_limit(limit)

    if resolved == "all":
        rows = adapt_storage_by_extension(
            services.database.get_storage_by_extension()
        )
        return rows[:limit]

    target = scanId if resolved == "scan" else _latest_scan_id(services)
    if target is None:
        return []
    assert target is not None
    rows = _scan_files(services, target)
    return storage_aggregate.by_extension(rows)[:limit]


@router.get("/by-category", response_model=list[StorageByCategory])
def storage_by_category(
    request: Request,
    scope: str = Query(default="all"),
    scanId: int | None = Query(default=None),  # noqa: N803
    limit: int = Query(default=50, ge=1, le=500),
) -> list[StorageByCategory]:
    services = services_for_request(request)
    resolved = resolve_scope(scope, validate_scan_id(scanId))
    limit = validate_limit(limit)

    if resolved == "all":
        rows = adapt_storage_by_category(
            services.database.get_storage_by_category()
        )
        return rows[:limit]

    if resolved == "latest":
        rows = adapt_storage_by_category(
            services.database.get_latest_scan_storage_by_category()
        )
        return rows[:limit]

    assert scanId is not None
    rows = _scan_files(services, scanId)
    return storage_aggregate.by_category(rows)[:limit]


@router.get("/largest-files", response_model=list[FileRecord])
def storage_largest_files(
    request: Request,
    scope: str = Query(default="all"),
    scanId: int | None = Query(default=None),  # noqa: N803
    limit: int = Query(default=10, ge=1, le=100),
    interpretNaiveAsZone: str | None = Query(default=None),  # noqa: N803
) -> list[FileRecord]:
    from api.adapters.records import adapt_file_record

    services = services_for_request(request)
    resolved = resolve_scope(scope, validate_scan_id(scanId))
    limit = validate_limit(limit)

    if resolved == "all":
        rows = services.database.get_largest_files(limit=limit)
        return [adapt_file_record(row) for row in rows]

    if resolved == "latest":
        if _latest_scan_id(services) is None:
            return []
        rows = services.database.get_latest_scan_largest_files(limit=limit)
        return [adapt_file_record(row) for row in rows]
    assert scanId is not None
    rows = storage_aggregate.largest(_scan_files(services, scanId), limit)
    return [adapt_file_record(row) for row in rows]
