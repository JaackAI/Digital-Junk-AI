"""Response model for timestamps.

The backend has two eras of timestamp data:

* **New API events** captured with ``datetime.now(timezone.utc)``. These are
  real instants and are reported with ``kind="utc"``.
* **Historical values** written by the existing services as naive local
  ``datetime.now().isoformat()`` strings. Their original timezone is unknown.
  They are reported with ``kind="naive_server_local"`` and carry no offset and
  no epoch unless the caller explicitly supplies an IANA timezone.

Device-reported values (for example an Android file's modified time) are
reported with ``kind="device_reported"`` and are never converted implicitly.

See :mod:`api.adapters.timestamps` for the conversion rules.
"""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel

TimestampKind = Literal["utc", "naive_server_local", "device_reported"]


class ApiTimestamp(BaseModel):
    """A timestamp that is explicit about what is and is not known."""

    # The value exactly as stored/reported, never rewritten.
    raw: str
    # Best-effort ISO rendering (equal to ``raw`` unless interpreted).
    iso: str
    kind: TimestampKind
    # Offset is only present when it is genuinely known.
    offset: str | None = None
    # IANA zone when known/assumed. Never inferred from the process.
    zone: str | None = None
    # True when ``zone`` is a caller-supplied assumption, not recorded data.
    assumedZone: bool = False
    # Machine-readable explanation of how this value was derived.
    resolution: str
    # Only populated for real instants (utc or explicitly interpreted).
    epochMs: int | None = None
