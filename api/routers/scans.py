"""Read-only scan history endpoint.

Only existing desktop scans are exposed here. Desktop scan execution and mobile
ingestion are deliberately out of scope for this phase.
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, Query, Request

from api.adapters.records import adapt_scan_records
from api.auth import require_auth
from api.deps import services_for_request
from api.routers.common import (
    DEFAULT_PAGE_LIMIT,
    validate_limit,
    validate_scan_id,
    validate_source,
)
from api.schemas.records import ScanRecord

router = APIRouter(tags=["scans"], dependencies=[Depends(require_auth)])


@router.get("/scans", response_model=list[ScanRecord])
def list_scans(
    request: Request,
    scanId: int | None = Query(default=None),  # noqa: N803
    source: str | None = Query(default=None),
    limit: int = Query(default=DEFAULT_PAGE_LIMIT, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
    interpretNaiveAsZone: str | None = Query(default=None),  # noqa: N803
) -> list[ScanRecord]:
    services = services_for_request(request)
    limit = validate_limit(limit)
    scan_id = validate_scan_id(scanId)
    wanted_source = validate_source(source)

    # Existing scans are all desktop records. If the caller asks only for
    # mobile scans, there is nothing to return from this table.
    if wanted_source == "mobile":
        return []

    if scan_id is not None:
        row = services.database.get_scan_by_id(scan_id)
        rows = [] if row is None else [row]
    else:
        rows = list(services.database.get_scan_history())

    adapted = adapt_scan_records(rows, interpretNaiveAsZone)
    return adapted[offset : offset + limit]
