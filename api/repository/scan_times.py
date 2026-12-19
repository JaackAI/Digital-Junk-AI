"""Additive persistence for the API.

Only the previously approved additive tables are created here:

* ``scan_times`` — real UTC instants for desktop scans captured by the API.

Existing application tables (``scans``, ``files``, duplicates, …) are never
altered. All DDL lives in this module, not in ``app/database``.
"""

from __future__ import annotations

import sqlite3
from datetime import datetime, timezone

from app.database.database import Database

_SCAN_TIMES_DDL = """
CREATE TABLE IF NOT EXISTS scan_times (
    scan_id INTEGER PRIMARY KEY,
    started_at_utc TEXT NOT NULL,
    completed_at_utc TEXT,
    FOREIGN KEY (scan_id) REFERENCES scans(id) ON DELETE CASCADE
)
"""


def ensure_schema(database: Database) -> None:
    """Create the additive ``scan_times`` table if missing.

    Idempotent. Uses the application's own connection lifecycle so foreign
    keys are enabled and connections are closed correctly.
    """

    with database.get_connection() as connection:
        connection.execute(_SCAN_TIMES_DDL)
        connection.commit()


def record_scan_started(database: Database, scan_id: int, started_at_utc: datetime) -> None:
    """Record the authoritative UTC start for a desktop scan."""

    with database.get_connection() as connection:
        connection.execute(
            """
            INSERT INTO scan_times (scan_id, started_at_utc)
            VALUES (?, ?)
            ON CONFLICT(scan_id) DO UPDATE SET started_at_utc = excluded.started_at_utc
            """,
            (scan_id, _to_utc_text(started_at_utc)),
        )
        connection.commit()


def record_scan_completed(
    database: Database,
    scan_id: int,
    completed_at_utc: datetime,
) -> None:
    with database.get_connection() as connection:
        connection.execute(
            """
            UPDATE scan_times
            SET completed_at_utc = ?
            WHERE scan_id = ?
            """,
            (_to_utc_text(completed_at_utc), scan_id),
        )
        connection.commit()


def get_scan_times(database: Database, scan_id: int) -> tuple[str | None, str | None]:
    """Return ``(started_at_utc, completed_at_utc)`` or ``(None, None)``."""

    with database.get_connection() as connection:
        row = connection.execute(
            "SELECT started_at_utc, completed_at_utc FROM scan_times WHERE scan_id = ?",
            (scan_id,),
        ).fetchone()

    if row is None:
        return None, None
    return row[0], row[1]


def _to_utc_text(value: datetime) -> str:
    if value.tzinfo is None:
        raise ValueError("scan_times values must be offset-aware.")
    return value.astimezone(timezone.utc).isoformat()
