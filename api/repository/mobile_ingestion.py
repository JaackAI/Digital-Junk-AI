"""Additive persistence for mobile ingestion.

Only the previously approved additive tables are created here. The existing
application tables (``scans``, ``files``, duplicates, …) and the approved
``scan_times`` table are never altered. All DDL lives in this module, not in
``app/database``.

Counters are always recomputed from rows inside the mutating transaction; they
are never blind increments. This keeps a rejected batch, an upload failure and
a finalized retry consistent.
"""

from __future__ import annotations

import sqlite3
from collections.abc import Iterator, Sequence
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import datetime, timezone

from app.database.database import Database

# ---------------------------------------------------------------------------
# Schema
# ---------------------------------------------------------------------------

_SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS mobile_scans (
    id                          INTEGER PRIMARY KEY AUTOINCREMENT,
    client_scan_id              TEXT    NOT NULL UNIQUE,
    platform                    TEXT    NOT NULL,
    app_version                 TEXT,
    device_label                TEXT,
    status                      TEXT    NOT NULL DEFAULT 'ingesting'
                                CHECK (status IN ('ingesting','completed','partial','failed','cancelled')),
    files_found                 INTEGER NOT NULL DEFAULT 0 CHECK (files_found >= 0),
    files_ingested              INTEGER NOT NULL DEFAULT 0 CHECK (files_ingested >= 0),
    files_failed                INTEGER NOT NULL DEFAULT 0 CHECK (files_failed >= 0),
    total_size_bytes            INTEGER NOT NULL DEFAULT 0 CHECK (total_size_bytes >= 0),
    duplicate_group_count       INTEGER NOT NULL DEFAULT 0 CHECK (duplicate_group_count >= 0),
    duplicate_size_bytes        INTEGER NOT NULL DEFAULT 0 CHECK (duplicate_size_bytes >= 0),
    near_duplicate_group_count  INTEGER NOT NULL DEFAULT 0 CHECK (near_duplicate_group_count >= 0),
    near_duplicate_size_bytes   INTEGER NOT NULL DEFAULT 0 CHECK (near_duplicate_size_bytes >= 0),
    created_at_utc              TEXT    NOT NULL,
    completed_at_utc            TEXT,
    CHECK (files_found = files_ingested + files_failed)
);

CREATE TABLE IF NOT EXISTS mobile_scan_assets (
    id                    INTEGER PRIMARY KEY AUTOINCREMENT,
    mobile_scan_id        INTEGER NOT NULL,
    client_asset_id       TEXT    NOT NULL,
    label                 TEXT    NOT NULL,
    extension             TEXT,
    mime_type             TEXT,
    size_bytes            INTEGER NOT NULL CHECK (size_bytes >= 0),
    sha256                TEXT    NOT NULL
                          CHECK (length(sha256) = 64 AND sha256 NOT GLOB '*[^0-9a-f]*'),
    hash_source           TEXT    NOT NULL DEFAULT 'device_reported'
                          CHECK (hash_source IN ('device_reported','server_verified')),
    modified_at_device_ms INTEGER,
    created_at_device_ms  INTEGER,
    upload_state          TEXT    NOT NULL DEFAULT 'metadata_only'
                          CHECK (upload_state IN ('metadata_only','uploaded','extracted','failed')),
    created_at_utc        TEXT    NOT NULL,
    FOREIGN KEY (mobile_scan_id) REFERENCES mobile_scans(id) ON DELETE CASCADE,
    UNIQUE (mobile_scan_id, client_asset_id),
    UNIQUE (id, mobile_scan_id)
);

CREATE TABLE IF NOT EXISTS mobile_duplicate_groups (
    id                   INTEGER PRIMARY KEY AUTOINCREMENT,
    mobile_scan_id       INTEGER NOT NULL,
    file_hash            TEXT    NOT NULL
                         CHECK (length(file_hash) = 64 AND file_hash NOT GLOB '*[^0-9a-f]*'),
    file_count           INTEGER NOT NULL DEFAULT 0 CHECK (file_count >= 0),
    total_size_bytes     INTEGER NOT NULL DEFAULT 0 CHECK (total_size_bytes >= 0),
    duplicate_size_bytes INTEGER NOT NULL DEFAULT 0 CHECK (duplicate_size_bytes >= 0),
    created_at_utc       TEXT    NOT NULL,
    FOREIGN KEY (mobile_scan_id) REFERENCES mobile_scans(id) ON DELETE CASCADE,
    UNIQUE (mobile_scan_id, file_hash),
    UNIQUE (id, mobile_scan_id)
);

CREATE TABLE IF NOT EXISTS mobile_duplicate_group_assets (
    group_id       INTEGER NOT NULL,
    asset_id       INTEGER NOT NULL,
    mobile_scan_id INTEGER NOT NULL,
    PRIMARY KEY (group_id, asset_id),
    UNIQUE (asset_id),
    FOREIGN KEY (group_id, mobile_scan_id)
        REFERENCES mobile_duplicate_groups(id, mobile_scan_id) ON DELETE CASCADE,
    FOREIGN KEY (asset_id, mobile_scan_id)
        REFERENCES mobile_scan_assets(id, mobile_scan_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS mobile_asset_contents (
    asset_id                  INTEGER PRIMARY KEY,
    file_type                 TEXT,
    extraction_method         TEXT,
    extraction_status         TEXT NOT NULL DEFAULT 'pending'
                              CHECK (extraction_status IN ('pending','success','no_text','error')),
    extracted_text            TEXT,
    character_count           INTEGER NOT NULL DEFAULT 0 CHECK (character_count >= 0),
    word_count                INTEGER NOT NULL DEFAULT 0 CHECK (word_count >= 0),
    error_message             TEXT,
    extracted_at_utc          TEXT,
    retention_expires_at_utc  TEXT,
    FOREIGN KEY (asset_id) REFERENCES mobile_scan_assets(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS mobile_near_duplicate_groups (
    id                   INTEGER PRIMARY KEY AUTOINCREMENT,
    mobile_scan_id       INTEGER NOT NULL,
    representative_hash  TEXT    NOT NULL
                         CHECK (length(representative_hash) = 16
                                AND representative_hash NOT GLOB '*[^0-9a-f]*'),
    algorithm            TEXT    NOT NULL CHECK (algorithm IN ('phash')),
    library              TEXT    NOT NULL CHECK (library IN ('imagehash')),
    library_version      TEXT    NOT NULL,
    hash_size            INTEGER NOT NULL CHECK (hash_size = 8),
    bit_length           INTEGER NOT NULL CHECK (bit_length = 64),
    hash_format          TEXT    NOT NULL CHECK (hash_format IN ('hex')),
    distance_metric      TEXT    NOT NULL CHECK (distance_metric IN ('hamming')),
    similarity_threshold INTEGER NOT NULL CHECK (similarity_threshold BETWEEN 0 AND 64),
    file_count           INTEGER NOT NULL DEFAULT 0 CHECK (file_count >= 0),
    total_size_bytes     INTEGER NOT NULL DEFAULT 0 CHECK (total_size_bytes >= 0),
    duplicate_size_bytes INTEGER NOT NULL DEFAULT 0 CHECK (duplicate_size_bytes >= 0),
    created_at_utc       TEXT    NOT NULL,
    FOREIGN KEY (mobile_scan_id) REFERENCES mobile_scans(id) ON DELETE CASCADE,
    UNIQUE (
        mobile_scan_id, representative_hash,
        algorithm, library, library_version,
        hash_size, bit_length, hash_format,
        distance_metric, similarity_threshold
    ),
    UNIQUE (id, mobile_scan_id)
);

CREATE TABLE IF NOT EXISTS mobile_near_duplicate_group_assets (
    group_id            INTEGER NOT NULL,
    asset_id            INTEGER NOT NULL,
    mobile_scan_id      INTEGER NOT NULL,
    perceptual_hash     TEXT    NOT NULL
                        CHECK (length(perceptual_hash) = 16
                               AND perceptual_hash NOT GLOB '*[^0-9a-f]*'),
    similarity_distance INTEGER NOT NULL
                        CHECK (similarity_distance BETWEEN 0 AND 64),
    PRIMARY KEY (group_id, asset_id),
    UNIQUE (asset_id),
    FOREIGN KEY (group_id, mobile_scan_id)
        REFERENCES mobile_near_duplicate_groups(id, mobile_scan_id) ON DELETE CASCADE,
    FOREIGN KEY (asset_id, mobile_scan_id)
        REFERENCES mobile_scan_assets(id, mobile_scan_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_mobile_assets_scan        ON mobile_scan_assets(mobile_scan_id);
CREATE INDEX IF NOT EXISTS idx_mobile_assets_hash        ON mobile_scan_assets(mobile_scan_id, sha256);
CREATE INDEX IF NOT EXISTS idx_mobile_assets_state       ON mobile_scan_assets(upload_state);
CREATE INDEX IF NOT EXISTS idx_mobile_dup_scan           ON mobile_duplicate_groups(mobile_scan_id);
CREATE INDEX IF NOT EXISTS idx_mobile_near_scan          ON mobile_near_duplicate_groups(mobile_scan_id);
CREATE INDEX IF NOT EXISTS idx_mobile_contents_retention ON mobile_asset_contents(retention_expires_at_utc);
CREATE INDEX IF NOT EXISTS idx_mobile_scans_status       ON mobile_scans(status);
"""

TERMINAL_STATUSES = frozenset({"completed", "partial", "failed", "cancelled"})
KNOWN_STATUSES = TERMINAL_STATUSES | {"ingesting"}


class IngestionError(Exception):
    """A domain error with a stable code, mapped to a JSON error by the router."""

    def __init__(
        self,
        status_code: int,
        code: str,
        message: str,
        details: object | None = None,
    ) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.message = message
        self.details = details


@dataclass(frozen=True)
class AssetInput:
    client_asset_id: str
    label: str
    extension: str | None
    mime_type: str | None
    size_bytes: int
    sha256: str
    modified_at_device_ms: int | None
    created_at_device_ms: int | None


@dataclass(frozen=True)
class ExtractedContentInput:
    file_type: str | None
    extraction_method: str | None
    extraction_status: str
    extracted_text: str | None
    character_count: int
    word_count: int
    error_message: str | None


def ensure_schema(database: Database) -> None:
    """Create the additive mobile tables if missing. Idempotent."""

    with database.get_connection() as connection:
        connection.executescript(_SCHEMA_SQL)
        connection.commit()


# ---------------------------------------------------------------------------
# Transactions
# ---------------------------------------------------------------------------


@contextmanager
def write_transaction(database: Database) -> Iterator[sqlite3.Connection]:
    """Open an explicit ``BEGIN IMMEDIATE`` transaction.

    Callers must hold the scan coordination lock before entering so write
    transactions are serialised and never contend with another lock holder.
    """

    connection = database.get_connection()
    connection.isolation_level = None
    try:
        connection.execute("BEGIN IMMEDIATE")
        try:
            yield connection
        except BaseException:
            connection.execute("ROLLBACK")
            raise
        else:
            connection.execute("COMMIT")
    finally:
        connection.close()


def utc_now_text() -> str:
    return datetime.now(timezone.utc).isoformat()


def _to_text(value: datetime) -> str:
    if value.tzinfo is None:
        raise ValueError("UTC values must be offset-aware.")
    return value.astimezone(timezone.utc).isoformat()


# ---------------------------------------------------------------------------
# Scans
# ---------------------------------------------------------------------------


def create_or_get_scan(
    database: Database,
    *,
    client_scan_id: str,
    platform: str,
    app_version: str | None,
    device_label: str | None,
    now: datetime,
) -> tuple[sqlite3.Row, bool]:
    """Create a mobile scan or return the existing one for this client id.

    Returns ``(row, created)``. Re-posting the same ``clientScanId`` is safe and
    never creates a second scan.
    """

    with write_transaction(database) as conn:
        existing = conn.execute(
            "SELECT * FROM mobile_scans WHERE client_scan_id = ?",
            (client_scan_id,),
        ).fetchone()
        if existing is not None:
            return existing, False

        cursor = conn.execute(
            """
            INSERT INTO mobile_scans
                (client_scan_id, platform, app_version, device_label,
                 status, created_at_utc)
            VALUES (?, ?, ?, ?, 'ingesting', ?)
            """,
            (
                client_scan_id,
                platform,
                app_version,
                device_label,
                _to_text(now),
            ),
        )
        row = conn.execute(
            "SELECT * FROM mobile_scans WHERE id = ?",
            (cursor.lastrowid,),
        ).fetchone()
        return row, True


def get_scan(database: Database, scan_id: int) -> sqlite3.Row | None:
    with database.get_connection() as connection:
        return connection.execute(
            "SELECT * FROM mobile_scans WHERE id = ?",
            (scan_id,),
        ).fetchone()


def get_scan_by_client(
    database: Database, client_scan_id: str
) -> sqlite3.Row | None:
    with database.get_connection() as connection:
        return connection.execute(
            "SELECT * FROM mobile_scans WHERE client_scan_id = ?",
            (client_scan_id,),
        ).fetchone()


def get_asset(
    database: Database, scan_id: int, asset_id: int
) -> sqlite3.Row | None:
    with database.get_connection() as connection:
        return connection.execute(
            """
            SELECT * FROM mobile_scan_assets
            WHERE id = ? AND mobile_scan_id = ?
            """,
            (asset_id, scan_id),
        ).fetchone()


def list_assets(database: Database, scan_id: int) -> list[sqlite3.Row]:
    with database.get_connection() as connection:
        return list(
            connection.execute(
                """
                SELECT * FROM mobile_scan_assets
                WHERE mobile_scan_id = ?
                ORDER BY id ASC
                """,
                (scan_id,),
            ).fetchall()
        )


def _recompute_totals(conn: sqlite3.Connection, scan_id: int) -> None:
    row = conn.execute(
        """
        SELECT
            COUNT(*) AS found,
            COALESCE(SUM(CASE WHEN upload_state = 'failed' THEN 1 ELSE 0 END), 0) AS failed,
            COALESCE(SUM(CASE WHEN upload_state != 'failed' THEN size_bytes ELSE 0 END), 0) AS total
        FROM mobile_scan_assets
        WHERE mobile_scan_id = ?
        """,
        (scan_id,),
    ).fetchone()
    found = int(row["found"])
    failed = int(row["failed"])
    ingested = found - failed
    conn.execute(
        """
        UPDATE mobile_scans
        SET files_found = ?, files_ingested = ?, files_failed = ?,
            total_size_bytes = ?
        WHERE id = ?
        """,
        (found, ingested, failed, int(row["total"]), scan_id),
    )


# ---------------------------------------------------------------------------
# Batch ingestion
# ---------------------------------------------------------------------------


def add_assets(
    database: Database,
    scan_id: int,
    assets: Sequence[AssetInput],
    *,
    max_files: int,
    max_total_bytes: int,
    max_bytes_per_file: int,
    now: datetime,
) -> dict[str, int]:
    """Insert a metadata batch atomically.

    Every item is validated by the caller. Structural validation failures raise
    before any row is written. The batch is all-or-nothing: a limit violation
    rolls the whole transaction back.
    """

    with write_transaction(database) as conn:
        scan = conn.execute(
            "SELECT status FROM mobile_scans WHERE id = ?",
            (scan_id,),
        ).fetchone()
        if scan is None:
            raise IngestionError(404, "unknown_scan", "The scan was not found.")
        if scan["status"] != "ingesting":
            raise IngestionError(
                409, "scan_not_ingesting", "The scan is no longer ingesting."
            )

        existing_rows = conn.execute(
            """
            SELECT client_asset_id, size_bytes
            FROM mobile_scan_assets
            WHERE mobile_scan_id = ?
            """,
            (scan_id,),
        ).fetchall()
        known = {row["client_asset_id"] for row in existing_rows}
        current_total = sum(int(row["size_bytes"]) for row in existing_rows)

        new_items = [item for item in assets if item.client_asset_id not in known]
        # Guard against duplicate ids inside a single batch.
        seen: set[str] = set()
        for item in new_items:
            if item.client_asset_id in seen:
                raise IngestionError(
                    422,
                    "duplicate_client_asset_id",
                    "A clientAssetId appears more than once in the batch.",
                )
            seen.add(item.client_asset_id)

        if len(existing_rows) + len(new_items) > max_files:
            raise IngestionError(
                422,
                "limit_exceeded",
                f"The scan would exceed the {max_files}-file limit.",
                {"limit": "maxFiles", "maxFiles": max_files},
            )
        projected_total = current_total + sum(item.size_bytes for item in new_items)
        if projected_total > max_total_bytes:
            raise IngestionError(
                422,
                "limit_exceeded",
                "The scan would exceed the total byte limit.",
                {"limit": "maxTotalBytes", "maxTotalBytes": max_total_bytes},
            )
        for item in new_items:
            if item.size_bytes > max_bytes_per_file:
                raise IngestionError(
                    422,
                    "limit_exceeded",
                    "An asset exceeds the per-file byte limit.",
                    {
                        "limit": "maxBytesPerFile",
                        "maxBytesPerFile": max_bytes_per_file,
                        "clientAssetId": item.client_asset_id,
                    },
                )

        inserted = 0
        for item in new_items:
            cursor = conn.execute(
                """
                INSERT INTO mobile_scan_assets
                    (mobile_scan_id, client_asset_id, label, extension, mime_type,
                     size_bytes, sha256, hash_source, modified_at_device_ms,
                     created_at_device_ms, upload_state, created_at_utc)
                VALUES (?, ?, ?, ?, ?, ?, ?, 'device_reported', ?, ?, 'metadata_only', ?)
                ON CONFLICT(mobile_scan_id, client_asset_id) DO NOTHING
                """,
                (
                    scan_id,
                    item.client_asset_id,
                    item.label,
                    item.extension,
                    item.mime_type,
                    item.size_bytes,
                    item.sha256,
                    item.modified_at_device_ms,
                    item.created_at_device_ms,
                    _to_text(now),
                ),
            )
            inserted += cursor.rowcount

        _recompute_totals(conn, scan_id)

        totals = conn.execute(
            """
            SELECT files_found, files_ingested, files_failed, total_size_bytes
            FROM mobile_scans WHERE id = ?
            """,
            (scan_id,),
        ).fetchone()

        return {
            "inserted": inserted,
            "duplicatesIgnored": len(assets) - inserted,
            "filesFound": int(totals["files_found"]),
            "filesIngested": int(totals["files_ingested"]),
            "filesFailed": int(totals["files_failed"]),
            "totalSizeBytes": int(totals["total_size_bytes"]),
        }


# ---------------------------------------------------------------------------
# Cancellation / deletion / finalization
# ---------------------------------------------------------------------------


def cancel_scan(database: Database, scan_id: int, now: datetime) -> str:
    """Set a scan to ``cancelled`` if it is still ingesting.

    Extracted content is removed in the same transaction so a cancelled scan
    retains no text. Returns the resulting status.
    """

    with write_transaction(database) as conn:
        row = conn.execute(
            "SELECT status FROM mobile_scans WHERE id = ?",
            (scan_id,),
        ).fetchone()
        if row is None:
            raise IngestionError(404, "unknown_scan", "The scan was not found.")
        if row["status"] == "cancelled":
            return "cancelled"
        if row["status"] != "ingesting":
            raise IngestionError(
                409,
                "cannot_cancel_finished",
                "Only an ingesting scan can be cancelled.",
            )
        conn.execute(
            """
            DELETE FROM mobile_asset_contents
            WHERE asset_id IN (
                SELECT id FROM mobile_scan_assets WHERE mobile_scan_id = ?
            )
            """,
            (scan_id,),
        )
        conn.execute(
            """
            UPDATE mobile_scan_assets
            SET upload_state = 'metadata_only', hash_source = 'device_reported'
            WHERE mobile_scan_id = ? AND upload_state IN ('uploaded','extracted')
            """,
            (scan_id,),
        )
        _recompute_totals(conn, scan_id)
        conn.execute(
            """
            UPDATE mobile_scans
            SET status = 'cancelled', completed_at_utc = ?
            WHERE id = ?
            """,
            (_to_text(now), scan_id),
        )
        return "cancelled"


def delete_scan(database: Database, scan_id: int) -> bool:
    with write_transaction(database) as conn:
        cursor = conn.execute(
            "DELETE FROM mobile_scans WHERE id = ?",
            (scan_id,),
        )
        return cursor.rowcount > 0


def _rebuild_duplicate_groups(
    conn: sqlite3.Connection, scan_id: int, now_text: str
) -> tuple[int, int]:
    """Rebuild exact duplicate groups for one scan. Returns (count, size)."""

    conn.execute(
        "DELETE FROM mobile_duplicate_groups WHERE mobile_scan_id = ?",
        (scan_id,),
    )

    rows = conn.execute(
        """
        SELECT id, sha256, size_bytes
        FROM mobile_scan_assets
        WHERE mobile_scan_id = ? AND upload_state != 'failed'
        ORDER BY id ASC
        """,
        (scan_id,),
    ).fetchall()

    by_hash: dict[str, list[sqlite3.Row]] = {}
    for row in rows:
        by_hash.setdefault(row["sha256"], []).append(row)

    group_count = 0
    duplicate_total = 0
    for file_hash, members in by_hash.items():
        if len(members) < 2:
            continue
        sizes = [int(member["size_bytes"]) for member in members]
        total = sum(sizes)
        duplicate = total - int(members[0]["size_bytes"])
        cursor = conn.execute(
            """
            INSERT INTO mobile_duplicate_groups
                (mobile_scan_id, file_hash, file_count, total_size_bytes,
                 duplicate_size_bytes, created_at_utc)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            (scan_id, file_hash, len(members), total, duplicate, now_text),
        )
        group_id = cursor.lastrowid
        for member in members:
            conn.execute(
                """
                INSERT INTO mobile_duplicate_group_assets
                    (group_id, asset_id, mobile_scan_id)
                VALUES (?, ?, ?)
                """,
                (group_id, int(member["id"]), scan_id),
            )
        group_count += 1
        duplicate_total += duplicate

    return group_count, duplicate_total


def finalize_scan(database: Database, scan_id: int, now: datetime) -> sqlite3.Row:
    """Compute the terminal status, rebuild groups and recompute totals.

    Idempotent: groups are deleted and rebuilt inside the transaction, so a
    retried finalize cannot duplicate groups or double-count.
    """

    with write_transaction(database) as conn:
        row = conn.execute(
            "SELECT status FROM mobile_scans WHERE id = ?",
            (scan_id,),
        ).fetchone()
        if row is None:
            raise IngestionError(404, "unknown_scan", "The scan was not found.")
        if row["status"] == "cancelled":
            raise IngestionError(
                409, "scan_cancelled", "A cancelled scan cannot be finalized."
            )

        _recompute_totals(conn, scan_id)
        totals = conn.execute(
            """
            SELECT files_found, files_ingested, files_failed
            FROM mobile_scans WHERE id = ?
            """,
            (scan_id,),
        ).fetchone()

        if int(totals["files_found"]) == 0:
            raise IngestionError(422, "empty_scan", "The scan has no assets.")

        group_count, duplicate_total = _rebuild_duplicate_groups(
            conn, scan_id, _to_text(now)
        )

        ingested = int(totals["files_ingested"])
        failed = int(totals["files_failed"])
        if ingested == 0 and failed > 0:
            status = "failed"
        elif failed > 0:
            status = "partial"
        else:
            status = "completed"

        conn.execute(
            """
            UPDATE mobile_scans
            SET status = ?, duplicate_group_count = ?, duplicate_size_bytes = ?,
                completed_at_utc = ?
            WHERE id = ?
            """,
            (status, group_count, duplicate_total, _to_text(now), scan_id),
        )

        return conn.execute(
            "SELECT * FROM mobile_scans WHERE id = ?",
            (scan_id,),
        ).fetchone()


# ---------------------------------------------------------------------------
# Content uploads
# ---------------------------------------------------------------------------


def commit_upload(
    database: Database,
    scan_id: int,
    asset_id: int,
    content: ExtractedContentInput,
    *,
    retention_days: int,
    now: datetime,
) -> bool:
    """Persist a verified upload atomically.

    The scan must still be ``ingesting`` and the asset must still be
    ``metadata_only`` inside the transaction, otherwise nothing is written and
    ``False`` is returned.
    """

    with write_transaction(database) as conn:
        scan = conn.execute(
            "SELECT status FROM mobile_scans WHERE id = ?",
            (scan_id,),
        ).fetchone()
        if scan is None or scan["status"] != "ingesting":
            return False
        asset = conn.execute(
            """
            SELECT upload_state FROM mobile_scan_assets
            WHERE id = ? AND mobile_scan_id = ?
            """,
            (asset_id, scan_id),
        ).fetchone()
        if asset is None or asset["upload_state"] != "metadata_only":
            return False
        if content.extraction_status == "error":
            # A failed extraction is never persisted; the asset stays
            # ``metadata_only`` and no content row is written.
            return False

        upload_state = "extracted"
        conn.execute(
            """
            UPDATE mobile_scan_assets
            SET upload_state = ?, hash_source = 'server_verified'
            WHERE id = ? AND mobile_scan_id = ?
            """,
            (upload_state, asset_id, scan_id),
        )
        expires = now.timestamp() + retention_days * 86400
        expires_text = _to_text(
            datetime.fromtimestamp(expires, tz=timezone.utc)
        )
        conn.execute(
            """
            INSERT INTO mobile_asset_contents
                (asset_id, file_type, extraction_method, extraction_status,
                 extracted_text, character_count, word_count, error_message,
                 extracted_at_utc, retention_expires_at_utc)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(asset_id) DO UPDATE SET
                file_type = excluded.file_type,
                extraction_method = excluded.extraction_method,
                extraction_status = excluded.extraction_status,
                extracted_text = excluded.extracted_text,
                character_count = excluded.character_count,
                word_count = excluded.word_count,
                error_message = excluded.error_message,
                extracted_at_utc = excluded.extracted_at_utc,
                retention_expires_at_utc = excluded.retention_expires_at_utc
            """,
            (
                asset_id,
                content.file_type,
                content.extraction_method,
                content.extraction_status,
                content.extracted_text,
                content.character_count,
                content.word_count,
                content.error_message,
                _to_text(now),
                expires_text,
            ),
        )
        _recompute_totals(conn, scan_id)
        return True


def mark_upload_failed(database: Database, scan_id: int, asset_id: int) -> None:
    """Mark an asset's upload as failed and recompute counters."""

    with write_transaction(database) as conn:
        conn.execute(
            """
            UPDATE mobile_scan_assets
            SET upload_state = 'failed', hash_source = 'device_reported'
            WHERE id = ? AND mobile_scan_id = ? AND upload_state = 'metadata_only'
            """,
            (asset_id, scan_id),
        )
        _recompute_totals(conn, scan_id)


# ---------------------------------------------------------------------------
# Retention
# ---------------------------------------------------------------------------


def purge_expired_content(database: Database, now: datetime) -> int:
    """Delete extracted text whose own retention timestamp has passed.

    Only the specific expired content rows are touched, and their assets return
    to ``uploaded`` (verified bytes, no retained text). Returns rows removed.
    """

    now_text = _to_text(now)
    with write_transaction(database) as conn:
        expired = conn.execute(
            """
            SELECT asset_id FROM mobile_asset_contents
            WHERE retention_expires_at_utc IS NOT NULL
              AND retention_expires_at_utc <= ?
            """,
            (now_text,),
        ).fetchall()
        if not expired:
            return 0
        asset_ids = [int(row["asset_id"]) for row in expired]

        for asset_id in asset_ids:
            conn.execute(
                "DELETE FROM mobile_asset_contents WHERE asset_id = ?",
                (asset_id,),
            )
            conn.execute(
                """
                UPDATE mobile_scan_assets
                SET upload_state = 'uploaded'
                WHERE id = ? AND upload_state = 'extracted'
                """,
                (asset_id,),
            )

        scans = conn.execute(
            """
            SELECT DISTINCT mobile_scan_id FROM mobile_scan_assets
            WHERE id IN ({})
            """.format(",".join("?" for _ in asset_ids)),
            asset_ids,
        ).fetchall()
        for row in scans:
            _recompute_totals(conn, int(row["mobile_scan_id"]))
        return len(asset_ids)


# ---------------------------------------------------------------------------
# Duplicates read
# ---------------------------------------------------------------------------


def get_duplicate_groups(
    database: Database, scan_id: int
) -> list[dict[str, object]]:
    with database.get_connection() as connection:
        groups = connection.execute(
            """
            SELECT * FROM mobile_duplicate_groups
            WHERE mobile_scan_id = ?
            ORDER BY id ASC
            """,
            (scan_id,),
        ).fetchall()

        result: list[dict[str, object]] = []
        for group in groups:
            members = connection.execute(
                """
                SELECT a.id AS asset_id, a.label, a.size_bytes, a.sha256
                FROM mobile_duplicate_group_assets ga
                JOIN mobile_scan_assets a ON a.id = ga.asset_id
                WHERE ga.group_id = ? AND ga.mobile_scan_id = ?
                ORDER BY a.id ASC
                """,
                (int(group["id"]), scan_id),
            ).fetchall()
            result.append(
                {
                    "id": int(group["id"]),
                    "fileHash": group["file_hash"],
                    "fileCount": int(group["file_count"]),
                    "totalSizeBytes": int(group["total_size_bytes"]),
                    "duplicateSizeBytes": int(group["duplicate_size_bytes"]),
                    "assets": [
                        {
                            "assetId": int(member["asset_id"]),
                            "label": member["label"],
                            "sizeBytes": int(member["size_bytes"]),
                            "sha256": member["sha256"],
                        }
                        for member in members
                    ],
                }
            )
        return result


# ---------------------------------------------------------------------------
# Read-only queries (Phase 6)
# ---------------------------------------------------------------------------

# Fixed allow-listed sort fragments. Values are never interpolated from input.
_ASSET_SORT = {
    "assetId": "a.id",
    "size": "a.size_bytes",
    "label": "a.label",
}
_SEARCH_IN = frozenset({"label", "extension", "content", "all"})


@contextmanager
def read_transaction(database: Database) -> Iterator[sqlite3.Connection]:
    """Open an explicit deferred read transaction.

    ``BEGIN`` (not ``BEGIN IMMEDIATE``) acquires no write lock. Both the count
    and the page query observe one consistent snapshot: SQLite holds a read
    transaction from the first ``SELECT`` until ``COMMIT``. The connection is
    always closed, and any error rolls the transaction back.
    """

    connection = database.get_connection()
    connection.isolation_level = None
    try:
        connection.execute("BEGIN")
        try:
            yield connection
        except BaseException:
            connection.execute("ROLLBACK")
            raise
        else:
            connection.execute("COMMIT")
    finally:
        connection.close()


def _scan_where(
    status: str | None,
    platform: str | None,
    client_scan_id: str | None,
) -> tuple[str, list[object]]:
    clauses: list[str] = []
    params: list[object] = []
    if status is not None:
        clauses.append("status = ?")
        params.append(status)
    if platform is not None:
        clauses.append("platform = ?")
        params.append(platform)
    if client_scan_id is not None:
        clauses.append("client_scan_id = ?")
        params.append(client_scan_id)
    where = (" WHERE " + " AND ".join(clauses)) if clauses else ""
    return where, params


def list_scans(
    database: Database,
    *,
    status: str | None = None,
    platform: str | None = None,
    client_scan_id: str | None = None,
    limit: int | None,
    offset: int,
) -> tuple[list[sqlite3.Row], int]:
    """Return ``(page, total)`` for mobile scans, newest (id DESC) first.

    ``limit=None`` returns every matching row. The count and page run inside one
    read transaction so both observe the same snapshot.
    """

    where, params = _scan_where(status, platform, client_scan_id)
    with read_transaction(database) as conn:
        total = int(
            conn.execute(
                f"SELECT COUNT(*) AS n FROM mobile_scans{where}", params
            ).fetchone()["n"]
        )
        if limit is None:
            rows = conn.execute(
                f"SELECT * FROM mobile_scans{where} ORDER BY id DESC",
                params,
            ).fetchall()
        else:
            rows = conn.execute(
                f"SELECT * FROM mobile_scans{where} "
                "ORDER BY id DESC LIMIT ? OFFSET ?",
                (*params, limit, offset),
            ).fetchall()
        return list(rows), total


def _asset_where(
    scan_id: int,
    *,
    upload_state: str | None,
    extension: str | None,
    min_size_bytes: int | None,
    max_size_bytes: int | None,
    q: str | None,
    search_in: str,
) -> tuple[str, str, list[object]]:
    """Build ``(join, where, params)`` for an asset query.

    Table aliases: ``a`` = ``mobile_scan_assets``, ``c`` =
    ``mobile_asset_contents``. The search uses ``instr`` (not ``LIKE``) so
    ``%`` and ``_`` are literal, and every value is bound.
    """

    clauses: list[str] = ["a.mobile_scan_id = ?"]
    params: list[object] = [scan_id]
    join = ""

    if upload_state is not None:
        clauses.append("a.upload_state = ?")
        params.append(upload_state)
    if extension is not None:
        clauses.append("a.extension = ?")
        params.append(extension)
    if min_size_bytes is not None:
        clauses.append("a.size_bytes >= ?")
        params.append(min_size_bytes)
    if max_size_bytes is not None:
        clauses.append("a.size_bytes <= ?")
        params.append(max_size_bytes)

    if q is not None:
        if search_in in {"content", "all"}:
            join = (
                " LEFT JOIN mobile_asset_contents c"
                " ON c.asset_id = a.id"
            )
        label_match = "instr(lower(a.label), lower(?)) > 0"
        extension_match = (
            "instr(lower(COALESCE(a.extension, '')), lower(?)) > 0"
        )
        content_match = (
            "instr(lower(COALESCE(c.extracted_text, '')), lower(?)) > 0"
        )
        if search_in == "label":
            clauses.append(label_match)
            params.append(q)
        elif search_in == "extension":
            clauses.append(extension_match)
            params.append(q)
        elif search_in == "content":
            clauses.append(content_match)
            params.append(q)
        else:  # "all"
            clauses.append(
                f"({label_match} OR {extension_match} OR {content_match})"
            )
            params.extend([q, q, q])

    where = " WHERE " + " AND ".join(clauses)
    return join, where, params


def list_assets_page(
    database: Database,
    scan_id: int,
    *,
    upload_state: str | None = None,
    extension: str | None = None,
    min_size_bytes: int | None = None,
    max_size_bytes: int | None = None,
    q: str | None = None,
    search_in: str = "label",
    sort: str = "assetId",
    order: str = "asc",
    limit: int | None,
    offset: int,
) -> tuple[list[sqlite3.Row], int]:
    """Return ``(page, total)`` for a scan's assets under filters/search."""

    if search_in not in _SEARCH_IN:
        raise ValueError("unsupported search scope")
    sort_column = _ASSET_SORT.get(sort)
    if sort_column is None:
        raise ValueError("unsupported sort")
    direction = "DESC" if order.lower() == "desc" else "ASC"

    join, where, params = _asset_where(
        scan_id,
        upload_state=upload_state,
        extension=extension,
        min_size_bytes=min_size_bytes,
        max_size_bytes=max_size_bytes,
        q=q,
        search_in=search_in,
    )
    from_clause = f"FROM mobile_scan_assets a{join}"

    with read_transaction(database) as conn:
        total = int(
            conn.execute(
                f"SELECT COUNT(*) AS n {from_clause}{where}", params
            ).fetchone()["n"]
        )
        if limit is None:
            rows = conn.execute(
                f"SELECT a.* {from_clause}{where} "
                f"ORDER BY {sort_column} {direction}, a.id ASC",
                params,
            ).fetchall()
        else:
            rows = conn.execute(
                f"SELECT a.* {from_clause}{where} "
                f"ORDER BY {sort_column} {direction}, a.id ASC "
                "LIMIT ? OFFSET ?",
                (*params, limit, offset),
            ).fetchall()
        return list(rows), total


def get_asset_detail(
    database: Database, scan_id: int, asset_id: int
) -> tuple[sqlite3.Row | None, sqlite3.Row | None]:
    """Return ``(asset_row, content_row)`` scoped by both ids.

    Either may be ``None``. The content row is ``None`` when no content was
    ever stored (metadata-only, failed, or retained-out).
    """

    with read_transaction(database) as conn:
        asset = conn.execute(
            """
            SELECT * FROM mobile_scan_assets
            WHERE id = ? AND mobile_scan_id = ?
            """,
            (asset_id, scan_id),
        ).fetchone()
        if asset is None:
            return None, None
        content = conn.execute(
            """
            SELECT c.* FROM mobile_asset_contents c
            JOIN mobile_scan_assets a ON a.id = c.asset_id
            WHERE a.id = ? AND a.mobile_scan_id = ?
            """,
            (asset_id, scan_id),
        ).fetchone()
        return asset, content


def get_asset_content(
    database: Database, scan_id: int, asset_id: int
) -> tuple[sqlite3.Row | None, sqlite3.Row | None]:
    """Return ``(asset_state_row, content_row)`` scoped by both ids.

    The asset row carries ``upload_state`` so the router can map availability
    truthfully; the content row is ``None`` when absent.
    """

    with read_transaction(database) as conn:
        asset = conn.execute(
            """
            SELECT id, upload_state FROM mobile_scan_assets
            WHERE id = ? AND mobile_scan_id = ?
            """,
            (asset_id, scan_id),
        ).fetchone()
        if asset is None:
            return None, None
        content = conn.execute(
            "SELECT * FROM mobile_asset_contents WHERE asset_id = ?",
            (asset_id,),
        ).fetchone()
        return asset, content


def list_duplicate_groups_page(
    database: Database,
    scan_id: int,
    *,
    include_assets: bool,
    min_file_count: int,
    limit: int | None,
    offset: int,
) -> tuple[list[dict[str, object]], int]:
    """Return ``(page, total)`` of exact duplicate groups for one scan."""

    with read_transaction(database) as conn:
        total = int(
            conn.execute(
                """
                SELECT COUNT(*) AS n FROM mobile_duplicate_groups
                WHERE mobile_scan_id = ? AND file_count >= ?
                """,
                (scan_id, min_file_count),
            ).fetchone()["n"]
        )
        if limit is None:
            groups = conn.execute(
                """
                SELECT * FROM mobile_duplicate_groups
                WHERE mobile_scan_id = ? AND file_count >= ?
                ORDER BY id ASC
                """,
                (scan_id, min_file_count),
            ).fetchall()
        else:
            groups = conn.execute(
                """
                SELECT * FROM mobile_duplicate_groups
                WHERE mobile_scan_id = ? AND file_count >= ?
                ORDER BY id ASC LIMIT ? OFFSET ?
                """,
                (scan_id, min_file_count, limit, offset),
            ).fetchall()

        result: list[dict[str, object]] = []
        for group in groups:
            members: list[sqlite3.Row] = []
            if include_assets:
                members = conn.execute(
                    """
                    SELECT a.id AS asset_id, a.label, a.size_bytes, a.sha256
                    FROM mobile_duplicate_group_assets ga
                    JOIN mobile_scan_assets a ON a.id = ga.asset_id
                    WHERE ga.group_id = ? AND ga.mobile_scan_id = ?
                    ORDER BY a.id ASC
                    """,
                    (int(group["id"]), scan_id),
                ).fetchall()
            result.append(
                {
                    "id": int(group["id"]),
                    "fileHash": group["file_hash"],
                    "fileCount": int(group["file_count"]),
                    "totalSizeBytes": int(group["total_size_bytes"]),
                    "duplicateSizeBytes": int(group["duplicate_size_bytes"]),
                    "assets": [
                        {
                            "assetId": int(member["asset_id"]),
                            "label": member["label"],
                            "sizeBytes": int(member["size_bytes"]),
                            "sha256": member["sha256"],
                        }
                        for member in members
                    ],
                }
            )
        return result, total
