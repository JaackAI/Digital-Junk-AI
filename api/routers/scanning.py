"""Desktop scanning endpoints.

Read-only scan history lives in :mod:`api.routers.scans`. This router adds:

* ``GET  /api/scan-roots``          allowlisted roots (ids + labels)
* ``POST /api/scans/desktop``       start a background scan
* ``GET  /api/scans/{id}``          scan detail with authoritative UTC times
* ``GET  /api/scans/{id}/progress`` live job progress
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, Request

from api.adapters.records import adapt_scan_record
from api.adapters.timestamps import from_utc, now_utc
from api.auth import require_auth
from api.deps import services_for_request
from api.errors import ApiError, not_found
from api.jobs.registry import JobRegistry, utc_now
from api.jobs.runner import run_desktop_scan
from api.repository import scan_times
from api.schemas.scanning import (
    DesktopScanAccepted,
    DesktopScanRequest,
    IgnoredOption,
    JobDetailResponse,
    ScanDetailResponse,
    ScanProgressResponse,
    ScanRoot,
)
from api.security.paths import public_scan_roots, validate_scan_directory

router = APIRouter(tags=["scanning"], dependencies=[Depends(require_auth)])

FIXED_NEAR_DUPLICATE_THRESHOLD = 8

# What the unmodified ``ScanService`` always does, regardless of request
# options. Reported honestly instead of echoing client preferences back.
FIXED_BEHAVIOUR: dict[str, object] = {
    "nearDuplicateThreshold": FIXED_NEAR_DUPLICATE_THRESHOLD,
    "exactDuplicateDetection": "always_enabled",
    "nearDuplicateDetection": "always_enabled",
    "contentExtraction": "always_when_supported",
}

_OPTION_REASONS = {
    "detectExactDuplicates": (
        "The existing ScanService always runs exact duplicate detection; "
        "it cannot be disabled."
    ),
    "detectNearDuplicates": (
        "The existing ScanService always runs near-duplicate detection; "
        "it cannot be disabled."
    ),
    "extractContent": (
        "The existing ScanService controls content extraction and always "
        "extracts supported files; it cannot be disabled."
    ),
}


def _report_options(options) -> tuple[dict[str, bool], list[IgnoredOption]]:
    """Split requested options into honoured and ignored.

    ``ScanService`` always performs exact/near duplicate detection and content
    extraction for supported files. A request to disable any of them cannot be
    honoured, so it is reported in ``ignoredOptions`` rather than pretending it
    was accepted. Enabling an always-on behaviour is accepted (it will happen).
    """

    accepted: dict[str, bool] = {}
    ignored: list[IgnoredOption] = []
    for name, value in (
        ("detectExactDuplicates", options.detectExactDuplicates),
        ("detectNearDuplicates", options.detectNearDuplicates),
        ("extractContent", options.extractContent),
    ):
        if value:
            accepted[name] = True
        else:
            ignored.append(IgnoredOption(option=name, reason=_OPTION_REASONS[name]))
    return accepted, ignored


def _registry(request: Request) -> JobRegistry:
    registry = getattr(request.app.state, "jobs", None)
    if registry is None:  # pragma: no cover - always set by the factory
        raise ApiError(500, "jobs_unavailable", "The job registry is unavailable.")
    return registry


@router.get("/scan-roots", response_model=list[ScanRoot])
def scan_roots(request: Request) -> list[ScanRoot]:
    config = request.app.state.config
    return [ScanRoot(**entry) for entry in public_scan_roots(config)]


@router.post(
    "/scans/desktop",
    response_model=DesktopScanAccepted,
    status_code=202,
)
def start_desktop_scan(
    request: Request,
    payload: DesktopScanRequest,
) -> DesktopScanAccepted:
    services = services_for_request(request)
    config = request.app.state.config

    # Resolve and validate the root/subpath. Absolute paths and traversal are
    # rejected by the security layer; the raw path is never accepted.
    directory = validate_scan_directory(config, payload.rootId, payload.relativePath)

    # Report what the unmodified scanner will actually do. Options that cannot
    # be honoured (for example ``extractContent=false``) are never presented as
    # accepted.
    accepted, ignored = _report_options(payload.options)

    registry = _registry(request)
    job = registry.create(root_id=payload.rootId, directory=str(directory))
    job.update(phase="queued", status="queued")

    registry.submit(
        job,
        lambda j: run_desktop_scan(
            j,
            services=services,
            registry=registry,
            directory=str(directory),
        ),
    )

    # Best-effort: wait briefly for the service to create the scans row so the
    # client usually gets a scanId back immediately. ``ScanService`` enumerates
    # the directory *before* creating the row, so this cannot be guaranteed
    # without modifying it. When it times out, ``scanId`` is null and the
    # client polls the job endpoints by ``jobId`` (never by scan id).
    job.created_event.wait(timeout=1.0)

    started = (
        from_utc(job.started_at_utc)
        if job.started_at_utc is not None
        else now_utc()
    )

    return DesktopScanAccepted(
        jobId=job.job_id,
        scanId=job.scan_id,
        source="desktop",
        rootId=payload.rootId,
        status=job.status,
        acceptedOptions=accepted,
        ignoredOptions=ignored,
        fixed=dict(FIXED_BEHAVIOUR),
        startedAt=started,
    )


@router.get("/jobs/{job_id}", response_model=JobDetailResponse)
def get_job(request: Request, job_id: str) -> JobDetailResponse:
    """Return a background job's final or current state by job id."""

    job = _registry(request).get(job_id)
    if job is None:
        raise ApiError(404, "unknown_job", "The requested job was not found.")

    snap = job.snapshot()
    return JobDetailResponse(
        jobId=snap["jobId"],
        scanId=snap["scanId"],
        source="desktop",
        rootId=snap["rootId"],
        status=snap["status"],
        phase=snap["phase"],
        processed=snap["processed"],
        total=snap["total"],
        currentFile=snap["currentFile"],
        startedAt=(
            from_utc(snap["startedAt"]) if snap["startedAt"] is not None else None
        ),
        completedAt=(
            from_utc(snap["completedAt"])
            if snap["completedAt"] is not None
            else None
        ),
        error=snap["error"],
    )


@router.get("/jobs/{job_id}/progress", response_model=ScanProgressResponse)
def get_job_progress(request: Request, job_id: str) -> ScanProgressResponse:
    """Return a background job's progress by job id.

    ``scanId`` is null until the scan row exists. This endpoint never accepts
    a database scan id; use ``/scans/{id}/progress`` for that.
    """

    job = _registry(request).get(job_id)
    if job is None:
        raise ApiError(404, "unknown_job", "The requested job was not found.")

    snap = job.snapshot()
    return ScanProgressResponse(
        scanId=snap["scanId"],
        jobId=snap["jobId"],
        status=snap["status"],
        phase=snap["phase"],
        processed=snap["processed"],
        total=snap["total"],
        currentFile=snap["currentFile"],
        startedAt=(
            from_utc(snap["startedAt"]) if snap["startedAt"] is not None else None
        ),
        completedAt=(
            from_utc(snap["completedAt"])
            if snap["completedAt"] is not None
            else None
        ),
        error=snap["error"],
    )


@router.get("/scans/{scan_id}", response_model=ScanDetailResponse)
def get_scan_detail(request: Request, scan_id: int) -> ScanDetailResponse:
    services = services_for_request(request)
    row = services.database.get_scan_by_id(scan_id)
    if row is None:
        raise not_found(f"Scan {scan_id} was not found.")

    started_utc, completed_utc = scan_times.get_scan_times(
        services.database, scan_id
    )
    base = adapt_scan_record(row)

    # Authoritative API timestamps: captured UTC for API-started scans, else
    # the historical naive value (never relabelled as UTC).
    detail = ScanDetailResponse(**base.model_dump())
    if started_utc is not None:
        detail.startedAt = from_utc(started_utc)
        detail.legacyStartedAt = base.legacyStartedAt
    if completed_utc is not None:
        detail.completedAt = from_utc(completed_utc)

    job = _registry(request).get_by_scan(scan_id)
    if job is not None:
        snapshot = job.snapshot()
        detail.jobId = snapshot["jobId"]
        detail.phase = snapshot["phase"]
    return detail


@router.get("/scans/{scan_id}/progress", response_model=ScanProgressResponse)
def get_scan_progress(request: Request, scan_id: int) -> ScanProgressResponse:
    services = services_for_request(request)

    job = _registry(request).get_by_scan(scan_id)
    if job is not None:
        snap = job.snapshot()
        return ScanProgressResponse(
            scanId=scan_id,
            jobId=snap["jobId"],
            status=snap["status"],
            phase=snap["phase"],
            processed=snap["processed"],
            total=snap["total"],
            currentFile=snap["currentFile"],
            startedAt=(
                from_utc(snap["startedAt"])
                if snap["startedAt"] is not None
                else None
            ),
            completedAt=(
                from_utc(snap["completedAt"])
                if snap["completedAt"] is not None
                else None
            ),
            error=snap["error"],
        )

    # No in-memory job (for example after a restart): derive from the DB.
    row = services.database.get_scan_by_id(scan_id)
    if row is None:
        raise not_found(f"Scan {scan_id} was not found.")

    record = adapt_scan_record(row)
    started_utc, completed_utc = scan_times.get_scan_times(
        services.database, scan_id
    )
    status = record.status
    phase = "done" if status in {"completed", "failed", "partial"} else "scanning"

    return ScanProgressResponse(
        scanId=scan_id,
        jobId=None,
        status=status,
        phase=phase,
        processed=record.filesProcessed,
        total=record.filesFound or record.filesProcessed,
        currentFile=None,
        startedAt=(
            from_utc(started_utc) if started_utc is not None else record.startedAt
        ),
        completedAt=(
            from_utc(completed_utc)
            if completed_utc is not None
            else record.completedAt
        ),
        error=None,
    )
