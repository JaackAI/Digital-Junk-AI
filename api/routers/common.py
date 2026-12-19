"""Shared query-parameter helpers for read-only endpoints."""

from __future__ import annotations

from fastapi import Query

from api.errors import ApiError
from api.schemas.records import ScanSource

DEFAULT_PAGE_LIMIT = 50
MAX_PAGE_LIMIT = 500

ScanScope = str
VALID_SCOPES = {"all", "latest", "scan"}

def resolve_scope(scope: str, scan_id: int | None) -> str:
    """Return ``all``, ``latest`` or ``scan``.

    ``scope=scan`` requires ``scanId``. Unknown scopes are rejected rather
    than silently defaulting.
    """

    normalized = (scope or "all").strip().lower()
    if normalized not in VALID_SCOPES:
        raise ApiError(
            422,
            "invalid_scope",
            "scope must be one of: all, latest, scan.",
        )
    if normalized == "scan" and scan_id is None:
        raise ApiError(
            422,
            "missing_scan_id",
            "scope=scan requires the scanId query parameter.",
        )
    return normalized


def validate_limit(limit: int) -> int:
    if limit < 1:
        raise ApiError(
            422,
            "invalid_limit",
            "limit must be at least 1.",
        )
    if limit > MAX_PAGE_LIMIT:
        raise ApiError(
            422,
            "invalid_limit",
            f"limit must not exceed {MAX_PAGE_LIMIT}.",
        )
    return limit


def validate_scan_id(scan_id: int | None) -> int | None:
    if scan_id is not None and scan_id < 1:
        raise ApiError(
            422,
            "invalid_scan_id",
            "scanId must be a positive integer.",
        )
    return scan_id


def validate_source(source: str | None) -> ScanSource | None:
    if source is None:
        return None
    normalized = source.strip().lower()
    if normalized not in {"desktop", "mobile"}:
        raise ApiError(
            422,
            "invalid_source",
            "source must be one of: desktop, mobile.",
        )
    return normalized  # type: ignore[return-value]


def limit_query(default: int = DEFAULT_PAGE_LIMIT) -> int:
    """FastAPI ``Query`` default for a bounded limit parameter."""

    return Query(default=default, ge=1, le=MAX_PAGE_LIMIT)
