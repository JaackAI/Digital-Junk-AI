"""Desktop scan execution.

Runs the unmodified :class:`app.services.scan_service.ScanService` in a worker
thread, keeps progress in the job registry, and records authoritative UTC
timestamps in the additive ``scan_times`` table. The legacy ``scans`` columns
written by the existing service are left untouched.
"""

from __future__ import annotations

import logging
from pathlib import Path

from app.services.scan_service import ScanService

from api.deps import ServiceContainer
from api.jobs.registry import DesktopScanJob, JobRegistry, utc_now
from api.repository import scan_times

logger = logging.getLogger("digital_junk.api.jobs.runner")


def run_desktop_scan(
    job: DesktopScanJob,
    *,
    services: ServiceContainer,
    registry: JobRegistry,
    directory: str,
) -> None:
    """Execute one desktop scan. Never raises into the executor."""

    started_at_utc = utc_now()
    job.update(status="running", phase="scanning", started_at_utc=started_at_utc)

    def progress_callback(current: int, total: int, file_path) -> None:
        # ``current`` starts at 1; clamp so progress never exceeds the total.
        processed = min(int(current), int(total)) if total else int(current)
        job.update(
            processed=processed,
            total=int(total),
            current_file=_safe_name(file_path),
            phase="scanning",
        )

        # The existing service creates the scan row before the first file, so
        # the first callback is the earliest safe point to discover its id.
        if job.scan_id is None:
            _bind_if_created(job, services, registry, directory, started_at_utc)

    result = None
    try:
        scanner = ScanService(database=services.database)
        result = scanner.scan(directory, progress_callback=progress_callback)
    except Exception as exc:  # noqa: BLE001 - must not leak internals
        logger.exception("Desktop scan job %s failed", job.job_id)
        job.update(
            status="failed",
            phase="failed",
            completed_at_utc=utc_now(),
            error_code="scan_failed",
            error_message="The scan could not be completed.",
        )
        # If a scan row was already created, record its failure time too.
        if job.scan_id is not None:
            _safe_complete_times(services, job.scan_id)
        job.created_event.set()
        _ = exc
        return

    scan_id = result.scan_id if result is not None else job.scan_id
    if scan_id is not None and job.scan_id is None:
        registry.bind_scan(job, scan_id)

    completed_at_utc = utc_now()
    if scan_id is not None:
        try:
            scan_times.record_scan_started(
                services.database, scan_id, started_at_utc
            )
            scan_times.record_scan_completed(
                services.database, scan_id, completed_at_utc
            )
        except Exception:  # noqa: BLE001
            # Timing metadata is secondary; never fail an otherwise good scan.
            logger.exception("Failed to record scan_times for %s", scan_id)

    job.update(
        status="completed",
        phase="done",
        processed=(result.successful_count if result else job.processed),
        total=(result.successful_count + result.failed_count if result else job.total),
        completed_at_utc=completed_at_utc,
    )
    job.created_event.set()


def _bind_if_created(
    job: DesktopScanJob,
    services: ServiceContainer,
    registry: JobRegistry,
    directory: str,
    started_at_utc,
) -> None:
    latest = services.database.get_latest_scan()
    if latest is None:
        return
    # (id, directory_path, started_at, completed_at, ..., status)
    scan_id = int(latest[0])
    stored_path = latest[1]
    status = latest[8] if len(latest) > 8 else None
    if stored_path == directory and status == "running":
        registry.bind_scan(job, scan_id)
        try:
            scan_times.record_scan_started(
                services.database, scan_id, started_at_utc
            )
        except Exception:  # noqa: BLE001
            logger.exception("Failed to record scan start for %s", scan_id)


def _safe_complete_times(services: ServiceContainer, scan_id: int) -> None:
    try:
        scan_times.record_scan_completed(services.database, scan_id, utc_now())
    except Exception:  # noqa: BLE001
        logger.exception("Failed to record scan completion for %s", scan_id)


def _safe_name(file_path) -> str:
    try:
        return Path(str(file_path)).name
    except Exception:  # noqa: BLE001
        return ""
