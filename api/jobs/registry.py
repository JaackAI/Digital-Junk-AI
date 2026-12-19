"""Background job registry for desktop scans.

Scans run in a single worker thread (SQLite writes are serialized) so the API
event loop is never blocked. Job state lives in memory; the authoritative scan
data lives in the existing tables, and the UTC instants live in the additive
``scan_times`` table.
"""

from __future__ import annotations

import logging
import threading
import uuid
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any

from api.errors import ApiError

logger = logging.getLogger("digital_junk.api.jobs")

JOB_PREFIX = "job-"


@dataclass
class DesktopScanJob:
    job_id: str
    root_id: str
    directory: str
    status: str = "queued"  # queued | running | completed | failed
    scan_id: int | None = None
    processed: int = 0
    total: int = 0
    current_file: str | None = None
    phase: str = "queued"
    started_at_utc: datetime | None = None
    completed_at_utc: datetime | None = None
    error_code: str | None = None
    error_message: str | None = None
    lock: threading.Lock = field(default_factory=threading.Lock, repr=False)
    created_event: threading.Event = field(
        default_factory=threading.Event, repr=False
    )

    def update(self, **changes: Any) -> None:
        with self.lock:
            for key, value in changes.items():
                setattr(self, key, value)

    def mark_scan_created(self, scan_id: int) -> None:
        self.update(scan_id=scan_id)
        self.created_event.set()

    def snapshot(self) -> dict[str, Any]:
        with self.lock:
            return {
                "jobId": self.job_id,
                "scanId": self.scan_id,
                "rootId": self.root_id,
                "status": self.status,
                "phase": self.phase,
                "processed": self.processed,
                "total": self.total,
                "currentFile": self.current_file,
                "startedAt": self.started_at_utc,
                "completedAt": self.completed_at_utc,
                "error": (
                    None
                    if self.error_code is None
                    else {"code": self.error_code, "message": self.error_message}
                ),
            }


class JobRegistry:
    def __init__(self) -> None:
        self._jobs: dict[str, DesktopScanJob] = {}
        self._scan_to_job: dict[int, str] = {}
        self._lock = threading.Lock()
        self._executor = ThreadPoolExecutor(
            max_workers=1, thread_name_prefix="dj-scan"
        )

    def create(self, root_id: str, directory: str) -> DesktopScanJob:
        job = DesktopScanJob(
            job_id=f"{JOB_PREFIX}{uuid.uuid4().hex[:12]}",
            root_id=root_id,
            directory=directory,
        )
        with self._lock:
            self._jobs[job.job_id] = job
        return job

    def bind_scan(self, job: DesktopScanJob, scan_id: int) -> None:
        with self._lock:
            self._scan_to_job[scan_id] = job.job_id
        job.mark_scan_created(scan_id)

    def get(self, job_id: str) -> DesktopScanJob | None:
        with self._lock:
            return self._jobs.get(job_id)

    def get_by_scan(self, scan_id: int) -> DesktopScanJob | None:
        with self._lock:
            job_id = self._scan_to_job.get(scan_id)
            return None if job_id is None else self._jobs.get(job_id)

    def submit(self, job: DesktopScanJob, runner) -> None:
        self._executor.submit(runner, job)

    def shutdown(self) -> None:
        self._executor.shutdown(wait=False, cancel_futures=True)


def utc_now() -> datetime:
    return datetime.now(timezone.utc)
