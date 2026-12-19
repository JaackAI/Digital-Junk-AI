"""Read-only duplicate endpoints.

Paths preserved from the mobile contract: ``/api/duplicates`` and
``/api/duplicates/near``. Only existing desktop duplicate data is returned.
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, Query, Request

from api.adapters.records import (
    adapt_duplicate_group,
    adapt_near_duplicate_group,
)
from api.auth import require_auth
from api.deps import services_for_request
from api.routers.common import (
    DEFAULT_PAGE_LIMIT,
    validate_limit,
    validate_scan_id,
)
from api.schemas.records import DuplicateGroup, NearDuplicateGroup

router = APIRouter(
    prefix="/duplicates",
    tags=["duplicates"],
    dependencies=[Depends(require_auth)],
)


@router.get("", response_model=list[DuplicateGroup])
def list_duplicates(
    request: Request,
    scanId: int | None = Query(default=None),  # noqa: N803
    limit: int = Query(default=DEFAULT_PAGE_LIMIT, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
    includeFiles: bool = Query(default=True),  # noqa: N803
    interpretNaiveAsZone: str | None = Query(default=None),  # noqa: N803
) -> list[DuplicateGroup]:
    services = services_for_request(request)
    limit = validate_limit(limit)
    scan_id = validate_scan_id(scanId)

    groups = services.duplicates.get_duplicate_groups(scan_id=scan_id)
    page = groups[offset : offset + limit]

    adapted: list[DuplicateGroup] = []
    for group in page:
        group_id = int(_as_mapping(group)["id"])
        files = (
            services.duplicates.get_duplicate_group_files(group_id)
            if includeFiles
            else []
        )
        adapted.append(
            adapt_duplicate_group(group, files, interpretNaiveAsZone)
        )
    return adapted


@router.get("/near", response_model=list[NearDuplicateGroup])
def list_near_duplicates(
    request: Request,
    scanId: int | None = Query(default=None),  # noqa: N803
    limit: int = Query(default=DEFAULT_PAGE_LIMIT, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
    includeFiles: bool = Query(default=True),  # noqa: N803
    interpretNaiveAsZone: str | None = Query(default=None),  # noqa: N803
) -> list[NearDuplicateGroup]:
    services = services_for_request(request)
    limit = validate_limit(limit)
    scan_id = validate_scan_id(scanId)

    groups = services.near_duplicates.get_near_duplicate_groups(scan_id=scan_id)
    page = groups[offset : offset + limit]

    adapted: list[NearDuplicateGroup] = []
    for group in page:
        group_id = int(_as_mapping(group)["id"])
        files = (
            services.near_duplicates.get_near_duplicate_group_files(group_id)
            if includeFiles
            else []
        )
        adapted.append(
            adapt_near_duplicate_group(group, files, interpretNaiveAsZone)
        )
    return adapted


def _as_mapping(row: object) -> dict[str, object]:
    """Normalise the service's dict-or-row output to a mapping."""

    if isinstance(row, dict):
        return row
    # ``get_duplicate_groups`` returns dicts; the near-duplicate service returns
    # sqlite Rows directly. Both support ``row["id"]``.
    value = row["id"]  # type: ignore[index]
    return {"id": value}
