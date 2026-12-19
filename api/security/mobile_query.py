"""Validation for mobile read/search query parameters.

Every helper raises :class:`IngestionError` (mapped to a 422 JSON error by the
router). Values here are scalar filters only: none is ever used as a filesystem
path, and none is interpolated into SQL (the repository binds them).
"""

from __future__ import annotations

import re

from api.repository.mobile_ingestion import IngestionError

_CONTROL_RE = re.compile(r"[\x00-\x1f\x7f]")
_MAX_QUERY_LENGTH = 128

SCAN_STATUSES = frozenset(
    {"ingesting", "completed", "partial", "failed", "cancelled"}
)
UPLOAD_STATES = frozenset(
    {"metadata_only", "uploaded", "extracted", "failed"}
)
SEARCH_SCOPES = frozenset({"label", "extension", "content", "all"})
SORTS = frozenset({"assetId", "size", "label"})
ORDERS = frozenset({"asc", "desc"})

DEFAULT_PAGE_LIMIT = 50
MAX_PAGE_LIMIT = 500
DEFAULT_MAX_CHARACTERS = 200_000
MAX_MAX_CHARACTERS = 200_000


def _bad(code: str, message: str) -> IngestionError:
    return IngestionError(422, code, message)


def validate_limit(limit: int) -> int:
    if limit < 1:
        raise _bad("invalid_limit", "limit must be at least 1.")
    if limit > MAX_PAGE_LIMIT:
        raise _bad(
            "invalid_limit", f"limit must not exceed {MAX_PAGE_LIMIT}."
        )
    return limit


def validate_offset(offset: int) -> int:
    if offset < 0:
        raise _bad("invalid_offset", "offset must not be negative.")
    return offset


def validate_status(status: str | None) -> str | None:
    if status is None:
        return None
    normalized = status.strip().lower()
    if normalized not in SCAN_STATUSES:
        raise _bad(
            "invalid_status",
            "status must be one of: ingesting, completed, partial, failed, cancelled.",
        )
    return normalized


def validate_platform(platform: str | None) -> str | None:
    if platform is None:
        return None
    text = platform.strip().lower()
    if not text or len(text) > 32 or _CONTROL_RE.search(text):
        raise _bad(
            "invalid_platform",
            "platform must be 1-32 characters without control characters.",
        )
    return text


def validate_client_scan_id(value: str | None) -> str | None:
    if value is None:
        return None
    text = value.strip()
    if not text or len(text) > 128 or _CONTROL_RE.search(text):
        raise _bad(
            "invalid_client_scan_id",
            "clientScanId must be 1-128 characters without control characters.",
        )
    return text


def validate_query(q: str | None) -> str | None:
    if q is None:
        return None
    text = q.strip()
    if not text:
        return None
    if len(text) > _MAX_QUERY_LENGTH or _CONTROL_RE.search(text):
        raise _bad(
            "invalid_query",
            "q must be at most 128 characters without control characters.",
        )
    return text


def validate_search_in(search_in: str | None) -> str:
    if search_in is None:
        return "label"
    normalized = search_in.strip().lower()
    if normalized not in SEARCH_SCOPES:
        raise _bad(
            "invalid_search_in",
            "searchIn must be one of: label, extension, content, all.",
        )
    return normalized


def validate_upload_state(upload_state: str | None) -> str | None:
    if upload_state is None:
        return None
    normalized = upload_state.strip().lower()
    if normalized not in UPLOAD_STATES:
        raise _bad(
            "invalid_upload_state",
            "uploadState must be one of: metadata_only, uploaded, extracted, failed.",
        )
    return normalized


def validate_extension(extension: str | None) -> str | None:
    if extension is None:
        return None
    text = extension.strip().lower()
    if not text:
        return None
    if not re.fullmatch(r"\.[a-z0-9]{1,15}", text):
        raise _bad(
            "invalid_extension",
            "extension must be a dot followed by 1-15 lowercase letters/digits.",
        )
    return text


def validate_size_range(
    min_size_bytes: int | None, max_size_bytes: int | None
) -> tuple[int | None, int | None]:
    if min_size_bytes is not None and min_size_bytes < 0:
        raise _bad("invalid_size", "minSizeBytes must not be negative.")
    if max_size_bytes is not None and max_size_bytes < 0:
        raise _bad("invalid_size", "maxSizeBytes must not be negative.")
    if (
        min_size_bytes is not None
        and max_size_bytes is not None
        and min_size_bytes > max_size_bytes
    ):
        raise _bad(
            "invalid_size_range",
            "minSizeBytes must not exceed maxSizeBytes.",
        )
    return min_size_bytes, max_size_bytes


def validate_sort(sort: str | None) -> str:
    if sort is None:
        return "assetId"
    if sort not in SORTS:
        raise _bad(
            "invalid_sort", "sort must be one of: assetId, size, label."
        )
    return sort


def validate_order(order: str | None) -> str:
    if order is None:
        return "asc"
    normalized = order.strip().lower()
    if normalized not in ORDERS:
        raise _bad("invalid_order", "order must be one of: asc, desc.")
    return normalized


def validate_max_characters(value: int) -> int:
    if value < 1:
        raise _bad("invalid_max_characters", "maxCharacters must be at least 1.")
    if value > MAX_MAX_CHARACTERS:
        raise _bad(
            "invalid_max_characters",
            f"maxCharacters must not exceed {MAX_MAX_CHARACTERS}.",
        )
    return value


def validate_min_file_count(value: int) -> int:
    if value < 2:
        raise _bad("invalid_min_file_count", "minFileCount must be at least 2.")
    return value
