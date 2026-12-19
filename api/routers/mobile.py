"""Mobile ingestion endpoints.

All routes require bearer authentication. Upload bytes are sent to
``POST /api/mobile/uploads`` with the one-time ticket in the ``X-Upload-Ticket``
header (never a URL path) and are streamed to a server-named temp file, size
checked while streaming, then verified by SHA-256 before a single transaction
records the content.

Identifier namespaces are explicit: ``scanId`` and ``assetId`` are server ids;
``clientScanId`` and ``clientAssetId`` are device ids used only for
idempotency and are never used for filesystem paths or ticket binding.
"""

from __future__ import annotations

import asyncio
import hashlib
import logging
import sqlite3
from pathlib import Path

from fastapi import APIRouter, Depends, Header, Query, Request
from fastapi.responses import JSONResponse

from api.adapters.timestamps import from_utc
from api.auth import require_auth
from api.errors import ApiError
from api.repository import mobile_ingestion as repo
from api.repository.mobile_ingestion import IngestionError
from api.schemas.mobile import (
    CreateMobileScanRequest,
    MobileAssetBatchRequest,
    MobileAssetBatchResult,
    MobileAssetContentResponse,
    MobileAssetContentSummary,
    MobileAssetDetailResponse,
    MobileAssetListResponse,
    MobileAssetResponse,
    MobileDuplicateGroup,
    MobileDuplicateListResponse,
    MobileScanListResponse,
    MobileScanResponse,
    UploadResponse,
    UploadTicketRequest,
    UploadTicketResponse,
)
from api.security import mobile_query
from api.security.mobile_input import (
    build_asset_input,
    validate_client_scan_id,
    validate_scan_metadata,
)
from api.uploads import UploadCoordinator

logger = logging.getLogger("digital_junk.api.mobile")

router = APIRouter(
    prefix="/mobile",
    tags=["mobile"],
    dependencies=[Depends(require_auth)],
)

STATUS_MAP = {
    "ingesting": "ingesting",
    "completed": "completed",
    "partial": "partial",
    "failed": "failed",
    "cancelled": "cancelled",
}


def _coordinator(request: Request) -> UploadCoordinator:
    coordinator = getattr(request.app.state, "uploads", None)
    if coordinator is None:  # pragma: no cover - always set by the factory
        raise ApiError(
            500, "uploads_unavailable", "Upload coordination is unavailable."
        )
    return coordinator


def _services(request: Request):
    from api.deps import services_for_request

    return services_for_request(request)


def _scan_status(raw: object) -> str:
    text = str(raw or "").strip().lower()
    # An unrecognised stored status is never reported as completed.
    return STATUS_MAP.get(text, "unknown")


def _scan_response(row) -> MobileScanResponse:
    return MobileScanResponse(
        scanId=int(row["id"]),
        clientScanId=row["client_scan_id"],
        platform=row["platform"],
        appVersion=row["app_version"],
        deviceLabel=row["device_label"],
        status=_scan_status(row["status"]),  # type: ignore[arg-type]
        filesFound=int(row["files_found"]),
        filesIngested=int(row["files_ingested"]),
        filesFailed=int(row["files_failed"]),
        totalSizeBytes=int(row["total_size_bytes"]),
        duplicateGroupCount=int(row["duplicate_group_count"]),
        duplicateSizeBytes=int(row["duplicate_size_bytes"]),
        nearDuplicateGroupCount=int(row["near_duplicate_group_count"]),
        nearDuplicateSizeBytes=int(row["near_duplicate_size_bytes"]),
        createdAt=from_utc(row["created_at_utc"]),
        completedAt=(
            from_utc(row["completed_at_utc"])
            if row["completed_at_utc"] is not None
            else None
        ),
    )


def _error(exc: IngestionError) -> ApiError:
    return ApiError(exc.status_code, exc.code, exc.message, exc.details)


def _db_error(exc: sqlite3.Error) -> ApiError:
    # Logged server-side; the client body never contains internals.
    logger.error("Mobile read query failed: %s", type(exc).__name__)
    return ApiError(
        503,
        "database_unavailable",
        "The database is temporarily unavailable.",
    )


def _asset_response(row) -> MobileAssetResponse:
    return MobileAssetResponse(
        assetId=int(row["id"]),
        clientAssetId=row["client_asset_id"],
        label=row["label"],
        extension=row["extension"],
        mimeType=row["mime_type"],
        sizeBytes=int(row["size_bytes"]),
        sha256=row["sha256"],
        hashSource=row["hash_source"],
        uploadState=row["upload_state"],
        modifiedAtDeviceMs=row["modified_at_device_ms"],
        createdAtDeviceMs=row["created_at_device_ms"],
    )


def _content_state(upload_state: str, content_row) -> str:
    """Map an asset's upload_state + optional content row to a truthful reason.

    Phase 5 invariants (verified in ``api/repository/mobile_ingestion.py``):

    * ``extracted`` is only written after a content row is persisted in the
      same transaction.
    * ``uploaded`` is only reached via retention purge (``purge_expired_content``
      deletes the row and flips ``extracted`` → ``uploaded``).

    ``extracted`` with a missing row is therefore an inconsistent state and is
    reported as ``not_extracted`` rather than claimed as expired.
    """

    if content_row is not None:
        status = content_row["extraction_status"]
        if status == "success":
            # ``success`` without stored text is inconsistent; never claim
            # availability we cannot honour.
            if content_row["extracted_text"] is None:
                return "not_extracted"
            return "available"
        if status == "no_text":
            return "empty"
        if status == "error":
            return "extraction_failed"
        return "not_extracted"

    if upload_state == "metadata_only":
        return "not_uploaded"
    if upload_state == "failed":
        return "upload_failed"
    if upload_state == "uploaded":
        return "expired"
    # ``extracted`` without a row is inconsistent; anything else is unknown.
    return "not_extracted"


# Mapping from an unavailable reason to the extraction status reported by the
# asset-detail summary. Deriving the status from the resolved reason keeps both
# content endpoints consistent (e.g. a ``success`` row with no stored text is
# reported as ``not_extracted`` everywhere).
_UNAVAILABLE_STATUS = {
    "empty": "no_text",
    "extraction_failed": "error",
    "expired": "expired",
    "not_uploaded": "not_extracted",
    "upload_failed": "not_extracted",
    "not_extracted": "not_extracted",
}


def _content_summary(upload_state: str, content_row) -> MobileAssetContentSummary:
    reason = _content_state(upload_state, content_row)
    if reason == "available" and content_row is not None:
        return MobileAssetContentSummary(
            available=True,
            extractionStatus="success",
            characterCount=int(content_row["character_count"]),
            wordCount=int(content_row["word_count"]),
            extractedAt=(
                from_utc(content_row["extracted_at_utc"])
                if content_row["extracted_at_utc"] is not None
                else None
            ),
            retentionExpiresAt=(
                from_utc(content_row["retention_expires_at_utc"])
                if content_row["retention_expires_at_utc"] is not None
                else None
            ),
        )
    return MobileAssetContentSummary(
        available=False,
        extractionStatus=_UNAVAILABLE_STATUS.get(reason, "not_extracted"),
        characterCount=0,
        wordCount=0,
    )


def _page_window(
    limit: int | None, offset: int | None
) -> tuple[int | None, int]:
    """Resolve pagination.

    When both params are omitted the caller wants the full list (Phase 5
    behaviour): return ``(None, 0)``. Otherwise validate and apply the
    effective window.
    """

    if limit is None and offset is None:
        return None, 0
    eff_limit = mobile_query.validate_limit(
        limit if limit is not None else mobile_query.DEFAULT_PAGE_LIMIT
    )
    eff_offset = mobile_query.validate_offset(offset or 0)
    return eff_limit, eff_offset


@router.post("/scans", response_model=MobileScanResponse)
def create_scan(
    request: Request, payload: CreateMobileScanRequest
) -> JSONResponse:
    try:
        client_scan_id = validate_client_scan_id(payload.clientScanId)
        platform, app_version, device_label = validate_scan_metadata(
            payload.platform, payload.appVersion, payload.deviceLabel
        )
    except IngestionError as exc:
        raise _error(exc) from exc

    try:
        row, created = _coordinator(request).create_or_resume(
            client_scan_id=client_scan_id,
            platform=platform,
            app_version=app_version,
            device_label=device_label,
        )
    except IngestionError as exc:
        raise _error(exc) from exc

    body = _scan_response(row).model_dump(mode="json")
    return JSONResponse(status_code=201 if created else 200, content=body)


@router.get("/scans", response_model=MobileScanListResponse)
def list_scans(
    request: Request,
    limit: int | None = Query(default=None),
    offset: int | None = Query(default=None),
    status: str | None = Query(default=None),
    platform: str | None = Query(default=None),
    clientScanId: str | None = Query(default=None),  # noqa: N803
) -> MobileScanListResponse:
    database = _services(request).database
    try:
        wanted_status = mobile_query.validate_status(status)
        wanted_platform = mobile_query.validate_platform(platform)
        wanted_client = mobile_query.validate_client_scan_id(clientScanId)
        page_limit, page_offset = _page_window(limit, offset)

        # Count and page run inside one read transaction in the repository.
        rows, total = repo.list_scans(
            database,
            status=wanted_status,
            platform=wanted_platform,
            client_scan_id=wanted_client,
            limit=page_limit,
            offset=page_offset,
        )
    except IngestionError as exc:
        raise _error(exc) from exc
    except sqlite3.Error as exc:
        raise _db_error(exc) from exc

    has_more = (
        False
        if page_limit is None
        else page_offset + len(rows) < total
    )
    return MobileScanListResponse(
        scans=[_scan_response(row) for row in rows],
        limit=page_limit if page_limit is not None else total,
        offset=page_offset,
        total=total,
        hasMore=has_more,
    )


@router.get("/scans/{scan_id}", response_model=MobileScanResponse)
def get_scan(request: Request, scan_id: int) -> MobileScanResponse:
    row = repo.get_scan(_services(request).database, scan_id)
    if row is None:
        raise ApiError(404, "unknown_scan", "The scan was not found.")
    return _scan_response(row)


@router.get("/scans/{scan_id}/assets", response_model=MobileAssetListResponse)
def list_assets(
    request: Request,
    scan_id: int,
    limit: int | None = Query(default=None),
    offset: int | None = Query(default=None),
    q: str | None = Query(default=None),
    searchIn: str | None = Query(default=None),  # noqa: N803
    uploadState: str | None = Query(default=None),  # noqa: N803
    extension: str | None = Query(default=None),
    minSizeBytes: int | None = Query(default=None),  # noqa: N803
    maxSizeBytes: int | None = Query(default=None),  # noqa: N803
    sort: str | None = Query(default=None),
    order: str | None = Query(default=None),
) -> MobileAssetListResponse:
    database = _services(request).database
    if repo.get_scan(database, scan_id) is None:
        raise ApiError(404, "unknown_scan", "The scan was not found.")

    try:
        wanted_q = mobile_query.validate_query(q)
        wanted_scope = mobile_query.validate_search_in(searchIn)
        wanted_state = mobile_query.validate_upload_state(uploadState)
        wanted_extension = mobile_query.validate_extension(extension)
        wanted_min, wanted_max = mobile_query.validate_size_range(
            minSizeBytes, maxSizeBytes
        )
        wanted_sort = mobile_query.validate_sort(sort)
        wanted_order = mobile_query.validate_order(order)
        page_limit, page_offset = _page_window(limit, offset)

        # Count and page run inside one read transaction in the repository.
        rows, total = repo.list_assets_page(
            database,
            scan_id,
            upload_state=wanted_state,
            extension=wanted_extension,
            min_size_bytes=wanted_min,
            max_size_bytes=wanted_max,
            q=wanted_q,
            search_in=wanted_scope,
            sort=wanted_sort,
            order=wanted_order,
            limit=page_limit,
            offset=page_offset,
        )
    except IngestionError as exc:
        raise _error(exc) from exc
    except sqlite3.Error as exc:
        raise _db_error(exc) from exc

    has_more = (
        False
        if page_limit is None
        else page_offset + len(rows) < total
    )
    return MobileAssetListResponse(
        scanId=scan_id,
        assets=[_asset_response(row) for row in rows],
        limit=page_limit if page_limit is not None else total,
        offset=page_offset,
        total=total,
        hasMore=has_more,
    )


@router.get(
    "/scans/{scan_id}/assets/{asset_id}",
    response_model=MobileAssetDetailResponse,
)
def get_asset_detail(
    request: Request, scan_id: int, asset_id: int
) -> MobileAssetDetailResponse:
    database = _services(request).database
    if repo.get_scan(database, scan_id) is None:
        raise ApiError(404, "unknown_scan", "The scan was not found.")

    try:
        asset, content = repo.get_asset_detail(database, scan_id, asset_id)
    except sqlite3.Error as exc:
        raise _db_error(exc) from exc
    if asset is None:
        raise ApiError(404, "asset_not_found", "The asset was not found.")

    base = _asset_response(asset)
    return MobileAssetDetailResponse(
        **base.model_dump(),
        content=_content_summary(asset["upload_state"], content),
    )


@router.get(
    "/scans/{scan_id}/assets/{asset_id}/content",
    response_model=MobileAssetContentResponse,
)
def get_asset_content(
    request: Request,
    scan_id: int,
    asset_id: int,
    maxCharacters: int = Query(  # noqa: N803
        default=mobile_query.DEFAULT_MAX_CHARACTERS
    ),
) -> MobileAssetContentResponse:
    database = _services(request).database
    if repo.get_scan(database, scan_id) is None:
        raise ApiError(404, "unknown_scan", "The scan was not found.")

    try:
        cap = mobile_query.validate_max_characters(maxCharacters)
    except IngestionError as exc:
        raise _error(exc) from exc

    try:
        asset, content = repo.get_asset_content(database, scan_id, asset_id)
    except sqlite3.Error as exc:
        raise _db_error(exc) from exc
    if asset is None:
        raise ApiError(404, "asset_not_found", "The asset was not found.")

    reason = _content_state(asset["upload_state"], content)

    if reason != "available" or content is None:
        return MobileAssetContentResponse(
            scanId=scan_id,
            assetId=asset_id,
            available=False,
            reason=reason,
            extractionStatus=_UNAVAILABLE_STATUS.get(reason, "not_extracted"),
        )

    text = content["extracted_text"]
    if text is None:
        # ``success`` without stored text is inconsistent; never fabricate.
        return MobileAssetContentResponse(
            scanId=scan_id,
            assetId=asset_id,
            available=False,
            reason="not_extracted",
            extractionStatus="not_extracted",
        )

    truncated = len(text) > cap
    page_text = text[:cap] if truncated else text

    return MobileAssetContentResponse(
        scanId=scan_id,
        assetId=asset_id,
        available=True,
        reason="available",
        extractionStatus="success",
        extractedText=page_text,
        characterCount=int(content["character_count"]),
        wordCount=int(content["word_count"]),
        truncated=truncated,
        extractedAt=(
            from_utc(content["extracted_at_utc"])
            if content["extracted_at_utc"] is not None
            else None
        ),
        retentionExpiresAt=(
            from_utc(content["retention_expires_at_utc"])
            if content["retention_expires_at_utc"] is not None
            else None
        ),
    )


@router.post(
    "/scans/{scan_id}/assets/batch", response_model=MobileAssetBatchResult
)
def ingest_batch(
    request: Request, scan_id: int, payload: MobileAssetBatchRequest
) -> MobileAssetBatchResult:
    try:
        assets = [build_asset_input(item) for item in payload.assets]
    except IngestionError as exc:
        raise _error(exc) from exc

    try:
        result = _coordinator(request).ingest_batch(scan_id, assets)
    except IngestionError as exc:
        raise _error(exc) from exc

    return MobileAssetBatchResult(scanId=scan_id, **result)


@router.post("/scans/{scan_id}/finalize", response_model=MobileScanResponse)
def finalize(request: Request, scan_id: int) -> MobileScanResponse:
    try:
        row = _coordinator(request).finalize(scan_id)
    except IngestionError as exc:
        raise _error(exc) from exc
    return _scan_response(row)


@router.post("/scans/{scan_id}/cancel", response_model=MobileScanResponse)
def cancel(request: Request, scan_id: int) -> MobileScanResponse:
    coordinator = _coordinator(request)
    try:
        coordinator.cancel(scan_id)
    except IngestionError as exc:
        raise _error(exc) from exc

    row = repo.get_scan(_services(request).database, scan_id)
    if row is None:
        raise ApiError(404, "unknown_scan", "The scan was not found.")
    return _scan_response(row)


@router.delete("/scans/{scan_id}")
def delete(request: Request, scan_id: int) -> dict[str, bool]:
    try:
        deleted = _coordinator(request).delete(scan_id)
    except IngestionError as exc:
        raise _error(exc) from exc
    if not deleted:
        raise ApiError(404, "unknown_scan", "The scan was not found.")
    return {"deleted": True}


@router.get(
    "/scans/{scan_id}/duplicates", response_model=MobileDuplicateListResponse
)
def duplicates(
    request: Request,
    scan_id: int,
    limit: int | None = Query(default=None),
    offset: int | None = Query(default=None),
    includeAssets: bool = Query(default=True),  # noqa: N803
    minFileCount: int = Query(default=2),  # noqa: N803
) -> MobileDuplicateListResponse:
    database = _services(request).database
    if repo.get_scan(database, scan_id) is None:
        raise ApiError(404, "unknown_scan", "The scan was not found.")

    try:
        wanted_min = mobile_query.validate_min_file_count(minFileCount)
        page_limit, page_offset = _page_window(limit, offset)
    except IngestionError as exc:
        raise _error(exc) from exc

    try:
        groups, total = repo.list_duplicate_groups_page(
            database,
            scan_id,
            include_assets=includeAssets,
            min_file_count=wanted_min,
            limit=page_limit,
            offset=page_offset,
        )
    except sqlite3.Error as exc:
        raise _db_error(exc) from exc

    has_more = (
        False
        if page_limit is None
        else page_offset + len(groups) < total
    )
    return MobileDuplicateListResponse(
        scanId=scan_id,
        groups=[MobileDuplicateGroup(**group) for group in groups],
        limit=page_limit if page_limit is not None else total,
        offset=page_offset,
        total=total,
        hasMore=has_more,
    )


@router.post(
    "/scans/{scan_id}/assets/{asset_id}/upload-ticket",
    response_model=UploadTicketResponse,
)
def issue_upload_ticket(
    request: Request,
    scan_id: int,
    asset_id: int,
    payload: UploadTicketRequest,
) -> UploadTicketResponse:
    try:
        raw, expires = _coordinator(request).issue_ticket(scan_id, asset_id)
    except IngestionError as exc:
        raise _error(exc) from exc

    return UploadTicketResponse(
        ticket=raw,
        scanId=scan_id,
        assetId=asset_id,
        purpose=payload.purpose,
        expiresAt=from_utc(expires),
    )


def _content_length(request: Request) -> int | None:
    header = request.headers.get("content-length")
    if header is None:
        return None
    try:
        return int(header)
    except ValueError:
        return None


def _extract(temp_path: Path, extension: str):
    """Run the existing extractor against a temp file. Never raises."""

    try:
        from app.content.content_extractor import ContentExtractor

        extractor = ContentExtractor()
        result = extractor.extract(temp_path)
        return repo.ExtractedContentInput(
            file_type=result.file_type,
            extraction_method=result.extraction_method,
            extraction_status=result.extraction_status,
            extracted_text=result.text,
            character_count=result.character_count,
            word_count=result.word_count,
            error_message=None,
        )
    except Exception as exc:  # noqa: BLE001 - record, never leak internals
        logger.info("Content extraction failed for %s: %s", extension, type(exc).__name__)
        return repo.ExtractedContentInput(
            file_type=extension,
            extraction_method=None,
            extraction_status="error",
            extracted_text=None,
            character_count=0,
            word_count=0,
            error_message="Content extraction failed.",
        )


@router.post("/uploads", response_model=UploadResponse)
async def upload_content(
    request: Request,
    x_upload_ticket: str | None = Header(default=None, alias="X-Upload-Ticket"),
) -> UploadResponse:
    """Stream one asset's bytes to the server and extract text.

    The ticket is consumed atomically before any bytes are read. The scan and
    asset are identified server-side only.
    """

    if not x_upload_ticket:
        raise ApiError(
            401,
            "missing_upload_ticket",
            "The X-Upload-Ticket header is required.",
        )

    coordinator = _coordinator(request)

    try:
        lease = coordinator.begin_upload(x_upload_ticket)
    except IngestionError as exc:
        raise _error(exc) from exc

    database = _services(request).database
    asset = repo.get_asset(database, lease.scan_id, lease.asset_id)
    if asset is None:  # pragma: no cover - validated in begin_upload
        coordinator.abort_upload(lease, verification_failed=False)
        raise ApiError(404, "asset_not_found", "The asset was not found.")

    declared_size = int(asset["size_bytes"])
    expected_hash = str(asset["sha256"])
    extension = (asset["extension"] or "").lower()

    received = 0
    hasher = hashlib.sha256()
    too_large = False
    cancelled = False
    interrupted = False

    declared_length = _content_length(request)
    if declared_length is not None and declared_length > declared_size:
        coordinator.abort_upload(lease, verification_failed=True)
        raise ApiError(
            413,
            "upload_too_large",
            "The upload exceeds the registered asset size.",
        )

    handle = lease.path.open("wb")
    try:
        async for chunk in request.stream():
            if not chunk:
                continue
            if coordinator.is_lease_cancelled(lease):
                cancelled = True
                break
            received += len(chunk)
            if received > declared_size:
                too_large = True
                break
            hasher.update(chunk)
            await asyncio.to_thread(handle.write, chunk)
    except Exception:  # noqa: BLE001 - client disconnect / write failure
        interrupted = True
    finally:
        await asyncio.to_thread(handle.close)

    if interrupted:
        # An interrupted upload never leaves uploaded/extracted state; only the
        # temp file is discarded and the asset stays metadata-only.
        coordinator.abort_upload(lease, verification_failed=False)
        raise ApiError(
            409,
            "upload_interrupted",
            "The upload was interrupted before it completed.",
        )

    if cancelled:
        coordinator.abort_upload(lease, verification_failed=False)
        raise ApiError(
            409, "upload_cancelled", "The upload was cancelled."
        )

    if too_large:
        coordinator.abort_upload(lease, verification_failed=True)
        raise ApiError(
            413,
            "upload_too_large",
            "The upload exceeds the registered asset size.",
        )

    if received != declared_size:
        coordinator.abort_upload(lease, verification_failed=True)
        raise ApiError(
            422,
            "upload_size_mismatch",
            "The received bytes do not match the registered asset size.",
        )

    if hasher.hexdigest() != expected_hash:
        coordinator.abort_upload(lease, verification_failed=True)
        raise ApiError(
            422,
            "upload_hash_mismatch",
            "The server-computed SHA-256 does not match the registered hash.",
        )

    content = await asyncio.to_thread(_extract, lease.path, extension)

    if content.extraction_status == "error":
        # Verified bytes that could not be extracted are never persisted. The
        # temp file is deleted and the asset stays metadata-only.
        coordinator.abort_upload(lease, verification_failed=False)
        raise ApiError(
            422,
            "extraction_failed",
            "Content extraction failed; the asset remains metadata-only.",
        )

    committed = coordinator.commit_upload(lease, content)
    if not committed:
        # A terminal operation or cancellation won the barrier, or the scan
        # moved on. No content was written.
        coordinator.abort_upload(lease, verification_failed=False)
        raise ApiError(
            409,
            "upload_cancelled",
            "The scan is no longer accepting uploads.",
        )

    coordinator.release_lease_and_file(lease)

    upload_state = "extracted"
    return UploadResponse(
        scanId=lease.scan_id,
        assetId=lease.asset_id,
        uploadState=upload_state,
        hashSource="server_verified",
        extractionStatus=content.extraction_status,
        characterCount=content.character_count,
        wordCount=content.word_count,
    )
