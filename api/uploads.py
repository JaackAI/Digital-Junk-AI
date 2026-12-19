"""Mobile upload coordination.

A single process-wide lock (``C``) serialises every operation that can change a
scan's terminal state or commit content: scan creation, batch ingestion, ticket
issuance, upload commit, cancellation, deletion, finalization and the database
portions of cleanup. The only lock order is ``C`` -> database write
transaction; no write transaction is ever opened without holding ``C`` and no
code acquires ``C`` while a write transaction is open. There is no second
coordination lock, so there is no deadlock cycle.

All ticket and lease coordination uses server-side scan/asset ids only. Client
identifiers never participate in locking, revocation or cleanup.

Upload bytes are streamed outside ``C``; only verification-tail persistence and
in-memory coordination run under ``C``. A terminal operation that commits its
database transition moves the scan to ``closed_scans`` while still holding
``C``; an upload commit that then acquires ``C`` sees the closure and is
rejected. A committed terminal transition is never reopened.
"""

from __future__ import annotations

import asyncio
import hashlib
import logging
import secrets
import threading
import uuid
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path

from api.config import ApiConfig
from api.repository import mobile_ingestion as repo
from api.repository.mobile_ingestion import AssetInput, ExtractedContentInput, IngestionError

logger = logging.getLogger("digital_junk.api.mobile")

# Extensions the existing ContentExtractor understands. Tickets are only issued
# for these so we never upload bytes we cannot extract.
SUPPORTED_CONTENT_EXTENSIONS = frozenset({".txt", ".pdf", ".docx", ".csv", ".xlsx"})

_TICKET_STATE_ISSUED = "issued"
_TICKET_STATE_IN_PROGRESS = "in_progress"


def _utc_now() -> datetime:
    return datetime.now(timezone.utc)


def _digest(raw_ticket: str) -> str:
    return hashlib.sha256(raw_ticket.encode("utf-8")).hexdigest()


@dataclass
class _Ticket:
    digest: str
    scan_id: int
    asset_id: int
    state: str
    expires_at: datetime


@dataclass
class _Lease:
    scan_id: int
    asset_id: int
    path: Path
    cancel_event: threading.Event = field(default_factory=threading.Event)


class UploadCoordinator:
    def __init__(self, database, config: ApiConfig) -> None:
        self._database = database
        self._config = config
        self._lock = threading.RLock()
        self._tickets: dict[str, _Ticket] = {}
        self._tickets_by_scan: dict[int, set[str]] = {}
        self._leases: dict[int, _Lease] = {}
        self._closing_scans: set[int] = set()
        self._closed_scans: set[int] = set()
        self._temp_dir = self._resolve_temp_dir(config)
        self._temp_dir.mkdir(parents=True, exist_ok=True)

    # ------------------------------------------------------------------
    # Setup / lifecycle
    # ------------------------------------------------------------------

    @staticmethod
    def _resolve_temp_dir(config: ApiConfig) -> Path:
        if config.upload_temp_dir:
            return Path(config.upload_temp_dir)
        return Path(config.database_path).parent / "mobile_uploads"

    @property
    def temp_dir(self) -> Path:
        return self._temp_dir

    def startup_cleanup(self) -> None:
        """Delete every leftover temp file. A fresh process has no leases."""

        for path in self._temp_dir.iterdir():
            if path.is_file():
                _unlink(path)

    async def run_cleanup_loop(self) -> None:
        interval = max(1, int(self._config.cleanup_interval_seconds))
        try:
            while True:
                await asyncio.sleep(interval)
                try:
                    await asyncio.to_thread(self.sweep)
                except Exception:  # noqa: BLE001 - never kill the loop
                    logger.exception("Mobile cleanup sweep failed")
        except asyncio.CancelledError:  # pragma: no cover - shutdown path
            raise

    # ------------------------------------------------------------------
    # Scan creation / batch ingestion
    # ------------------------------------------------------------------

    def create_or_resume(
        self,
        *,
        client_scan_id: str,
        platform: str,
        app_version: str | None,
        device_label: str | None,
    ) -> tuple[dict, bool]:
        with self._lock:
            row, created = repo.create_or_get_scan(
                self._database,
                client_scan_id=client_scan_id,
                platform=platform,
                app_version=app_version,
                device_label=device_label,
                now=_utc_now(),
            )
            return dict(row), created

    def ingest_batch(
        self, scan_id: int, assets: list[AssetInput]
    ) -> dict[str, int]:
        with self._lock:
            if scan_id in self._closing_scans or scan_id in self._closed_scans:
                raise IngestionError(
                    409, "scan_not_ingesting", "The scan is no longer ingesting."
                )
            return repo.add_assets(
                self._database,
                scan_id,
                assets,
                max_files=self._config.max_upload_files,
                max_total_bytes=self._config.max_total_bytes,
                max_bytes_per_file=self._config.max_bytes_per_file,
                now=_utc_now(),
            )

    # ------------------------------------------------------------------
    # Ticket issuance
    # ------------------------------------------------------------------

    def issue_ticket(self, scan_id: int, asset_id: int) -> tuple[str, datetime]:
        with self._lock:
            if scan_id in self._closing_scans or scan_id in self._closed_scans:
                raise IngestionError(
                    409, "scan_not_ingesting", "The scan is no longer ingesting."
                )
            scan = repo.get_scan(self._database, scan_id)
            if scan is None:
                raise IngestionError(
                    404, "unknown_scan", "The scan was not found."
                )
            if scan["status"] != "ingesting":
                raise IngestionError(
                    409, "scan_not_ingesting", "The scan is no longer ingesting."
                )
            asset = repo.get_asset(self._database, scan_id, asset_id)
            if asset is None:
                raise IngestionError(
                    404, "asset_not_found", "The asset was not found."
                )
            if asset["upload_state"] != "metadata_only":
                raise IngestionError(
                    409,
                    "asset_not_uploadable",
                    "Only a metadata-only asset can receive a content upload.",
                )
            if asset["id"] in self._leases:
                raise IngestionError(
                    409, "upload_in_progress", "An upload is already in progress."
                )
            extension = (asset["extension"] or "").lower()
            if extension not in SUPPORTED_CONTENT_EXTENSIONS:
                raise IngestionError(
                    422,
                    "unsupported_content_type",
                    "Content extraction is not available for this file type.",
                )

            # A fresh ticket supersedes any prior unconsumed ticket for the asset.
            self._revoke_asset_tickets_locked(scan_id, asset_id)

            raw = secrets.token_urlsafe(32)
            digest = _digest(raw)
            expires = _utc_now() + _seconds(self._config.upload_ticket_ttl_seconds)
            ticket = _Ticket(
                digest=digest,
                scan_id=scan_id,
                asset_id=asset_id,
                state=_TICKET_STATE_ISSUED,
                expires_at=expires,
            )
            self._tickets[digest] = ticket
            self._tickets_by_scan.setdefault(scan_id, set()).add(digest)
            return raw, expires

    # ------------------------------------------------------------------
    # Upload lifecycle
    # ------------------------------------------------------------------

    def begin_upload(self, raw_ticket: str) -> _Lease:
        digest = _digest(raw_ticket)
        with self._lock:
            ticket = self._tickets.get(digest)
            if ticket is None or ticket.state != _TICKET_STATE_ISSUED:
                raise IngestionError(
                    404,
                    "invalid_or_expired_ticket",
                    "The upload ticket is invalid or has expired.",
                )
            if ticket.expires_at <= _utc_now():
                self._discard_ticket_locked(ticket)
                raise IngestionError(
                    404,
                    "invalid_or_expired_ticket",
                    "The upload ticket is invalid or has expired.",
                )
            if (
                ticket.scan_id in self._closing_scans
                or ticket.scan_id in self._closed_scans
            ):
                raise IngestionError(
                    409, "scan_not_ingesting", "The scan is no longer ingesting."
                )
            if ticket.asset_id in self._leases:
                raise IngestionError(
                    409, "upload_in_progress", "An upload is already in progress."
                )

            asset = repo.get_asset(self._database, ticket.scan_id, ticket.asset_id)
            if asset is None:
                self._discard_ticket_locked(ticket)
                raise IngestionError(
                    404, "asset_not_found", "The asset was not found."
                )

            # Consume the ticket atomically before any bytes are read.
            self._discard_ticket_locked(ticket)

            suffix = (asset["extension"] or "").lower()
            if suffix not in SUPPORTED_CONTENT_EXTENSIONS:
                suffix = ".bin"
            path = self._temp_dir / f"{uuid.uuid4().hex}{suffix}"
            lease = _Lease(
                scan_id=ticket.scan_id,
                asset_id=ticket.asset_id,
                path=path,
            )
            self._leases[ticket.asset_id] = lease
            return lease

    def commit_upload(
        self, lease: _Lease, content: ExtractedContentInput
    ) -> bool:
        with self._lock:
            current = self._leases.get(lease.asset_id)
            if current is not lease:
                return False
            if lease.cancel_event.is_set():
                return False
            if (
                lease.scan_id in self._closing_scans
                or lease.scan_id in self._closed_scans
            ):
                return False
            committed = repo.commit_upload(
                self._database,
                lease.scan_id,
                lease.asset_id,
                content,
                retention_days=self._config.mobile_content_retention_days,
                now=_utc_now(),
            )
            if committed:
                self._leases.pop(lease.asset_id, None)
            return committed

    def abort_upload(self, lease: _Lease, *, verification_failed: bool) -> None:
        with self._lock:
            if self._leases.get(lease.asset_id) is lease:
                self._leases.pop(lease.asset_id, None)
            if verification_failed:
                try:
                    repo.mark_upload_failed(
                        self._database, lease.scan_id, lease.asset_id
                    )
                except Exception:  # noqa: BLE001 - best effort
                    logger.exception("Failed to mark upload failure for %s", lease.asset_id)
        _unlink(lease.path)

    def is_lease_cancelled(self, lease: _Lease) -> bool:
        return lease.cancel_event.is_set()

    def live_lease_paths(self) -> set[Path]:
        with self._lock:
            return {lease.path for lease in self._leases.values()}

    def release_lease_and_file(self, lease: _Lease) -> None:
        with self._lock:
            if self._leases.get(lease.asset_id) is lease:
                self._leases.pop(lease.asset_id, None)
        _unlink(lease.path)

    # ------------------------------------------------------------------
    # Terminal operations
    # ------------------------------------------------------------------

    def cancel(self, scan_id: int) -> str:
        return self._run_terminal(
            scan_id,
            lambda: repo.cancel_scan(self._database, scan_id, _utc_now()),
        )

    def finalize(self, scan_id: int) -> dict:
        return self._run_terminal(
            scan_id,
            lambda: dict(repo.finalize_scan(self._database, scan_id, _utc_now())),
        )

    def delete(self, scan_id: int) -> bool:
        return self._run_terminal(
            scan_id,
            lambda: repo.delete_scan(self._database, scan_id),
        )

    def _run_terminal(self, scan_id: int, operation):
        """Run a terminal DB transition under ``C`` with a commit barrier.

        The in-memory closure marker is established only after the database
        transaction commits and is never removed once committed. Any exception
        after commit is logged after releasing ``C``; the committed status stays
        authoritative.
        """

        post_commit_error: BaseException | None = None
        cleanup: list[Path] = []

        with self._lock:
            # Serialize against any in-flight terminal operation on this scan.
            self._closing_scans.add(scan_id)
            try:
                result = operation()
            except BaseException:
                self._closing_scans.discard(scan_id)
                raise

            # The transaction committed. Establish the permanent barrier first.
            self._closed_scans.add(scan_id)
            try:
                self._closing_scans.discard(scan_id)
                self._revoke_scan_tickets_locked(scan_id)
                for lease in [
                    item
                    for item in self._leases.values()
                    if item.scan_id == scan_id
                ]:
                    lease.cancel_event.set()
                    cleanup.append(lease.path)
            except BaseException as exc:  # noqa: BLE001 - must not reopen
                post_commit_error = exc

        if post_commit_error is not None:
            # Logged only now, after ``C`` is released. Never rolled back.
            logger.error(
                "Post-commit in-memory transition failed for scan %s: %s",
                scan_id,
                type(post_commit_error).__name__,
            )

        # Nonessential file cleanup happens outside ``C``.
        if cleanup:
            live = self.live_lease_paths()
            for path in cleanup:
                if path not in live:
                    _unlink(path)
        return result

    # ------------------------------------------------------------------
    # Cleanup / retention
    # ------------------------------------------------------------------

    def sweep(self) -> None:
        now = _utc_now()
        with self._lock:
            expired = [
                ticket
                for ticket in self._tickets.values()
                if ticket.state == _TICKET_STATE_ISSUED and ticket.expires_at <= now
            ]
            for ticket in expired:
                self._discard_ticket_locked(ticket)
            live = {lease.path for lease in self._leases.values()}
            try:
                repo.purge_expired_content(self._database, now)
            except Exception:  # noqa: BLE001 - cleanup must not crash
                logger.exception("Failed to purge expired mobile content")

        # File I/O happens outside ``C`` and only for unleased files.
        cutoff = now.timestamp() - max(1, self._config.upload_ticket_ttl_seconds)
        for path in self._temp_dir.iterdir():
            if not path.is_file() or path in live:
                continue
            try:
                if path.stat().st_mtime <= cutoff:
                    _unlink(path)
            except OSError:
                continue

    # ------------------------------------------------------------------
    # Internal lock-held helpers
    # ------------------------------------------------------------------

    def _discard_ticket_locked(self, ticket: _Ticket) -> None:
        removed = self._tickets.pop(ticket.digest, None)
        if removed is not None:
            bucket = self._tickets_by_scan.get(removed.scan_id)
            if bucket is not None:
                bucket.discard(ticket.digest)
                if not bucket:
                    self._tickets_by_scan.pop(removed.scan_id, None)

    def _revoke_asset_tickets_locked(self, scan_id: int, asset_id: int) -> None:
        for ticket in [
            item
            for item in self._tickets.values()
            if item.scan_id == scan_id and item.asset_id == asset_id
        ]:
            self._discard_ticket_locked(ticket)

    def _revoke_scan_tickets_locked(self, scan_id: int) -> None:
        for digest in list(self._tickets_by_scan.get(scan_id, set())):
            ticket = self._tickets.get(digest)
            if ticket is not None:
                self._discard_ticket_locked(ticket)
        self._tickets_by_scan.pop(scan_id, None)


def _seconds(value: int):
    from datetime import timedelta

    return timedelta(seconds=max(1, int(value)))


def _unlink(path: Path) -> None:
    try:
        path.unlink()
    except FileNotFoundError:
        pass
    except OSError:
        logger.warning("Could not remove temp upload file: %s", path.name)
