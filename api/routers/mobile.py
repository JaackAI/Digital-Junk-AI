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
from pathlib import Path

from fastapi import APIRouter, Depends, Header, Request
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
    MobileAssetListResponse,
    MobileAssetResponse,
    MobileDuplicateGroup,
    MobileDuplicateListResponse,
    MobileScanResponse,
    UploadResponse,
    UploadTicketRequest,
    UploadTicketResponse,
)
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


@router.get("/scans/{scan_id}", response_model=MobileScanResponse)
def get_scan(request: Request, scan_id: int) -> MobileScanResponse:
    row = repo.get_scan(_services(request).database, scan_id)
    if row is None:
        raise ApiError(404, "unknown_scan", "The scan was not found.")
    return _scan_response(row)


@router.get("/scans/{scan_id}/assets", response_model=MobileAssetListResponse)
def list_assets(request: Request, scan_id: int) -> MobileAssetListResponse:
    database = _services(request).database
    if repo.get_scan(database, scan_id) is None:
        raise ApiError(404, "unknown_scan", "The scan was not found.")

    assets = [
        MobileAssetResponse(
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
        for row in repo.list_assets(database, scan_id)
    ]
    return MobileAssetListResponse(scanId=scan_id, assets=assets)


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
def duplicates(request: Request, scan_id: int) -> MobileDuplicateListResponse:
    database = _services(request).database
    if repo.get_scan(database, scan_id) is None:
        raise ApiError(404, "unknown_scan", "The scan was not found.")

    groups = [
        MobileDuplicateGroup(**group)
        for group in repo.get_duplicate_groups(database, scan_id)
    ]
    return MobileDuplicateListResponse(scanId=scan_id, groups=groups)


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
