"""Timestamp adapters.

Rules enforced here (see the approved Phase 2 scope):

* Historical naive timestamps are **timezone-unknown**. We never append ``Z``,
  never invent an offset and never assign an epoch to them.
* A naive value is interpreted **only** when the caller passes an explicit,
  valid IANA timezone (``interpret_as_zone``). The result is marked as
  ``assumedZone`` with ``resolution="interpreted_with_explicit_zone"`` so the
  interpretation is visible rather than disguised as recorded data.
* Newly captured API events use ``datetime.now(timezone.utc)`` and are reported
  as ``kind="utc"``.
* Device-reported values stay unconverted (``kind="device_reported"``) unless
  the caller explicitly requests interpretation.
* Unparseable values raise :class:`TimestampParseError`; nothing is guessed.
"""

from __future__ import annotations

from datetime import datetime, timezone
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from api.errors import ApiError
from api.schemas.timestamps import ApiTimestamp

NAIVE_KIND = "naive_server_local"
UTC_KIND = "utc"
DEVICE_KIND = "device_reported"


class TimestampParseError(ValueError):
    """Raised when a value cannot be parsed without guessing."""


def now_utc() -> ApiTimestamp:
    """Capture the current instant for a new API event."""

    return from_utc(datetime.now(timezone.utc))


def from_utc(value: datetime | str) -> ApiTimestamp:
    """Build a ``utc`` timestamp from an offset-aware value.

    A naive value is rejected here: use :func:`from_naive_server_local` instead
    so that the lack of timezone is preserved rather than guessed.
    """

    dt = _coerce_datetime(value)

    if dt.tzinfo is None or dt.utcoffset() is None:
        raise TimestampParseError(
            "from_utc requires an offset-aware timestamp; "
            "naive values must use from_naive_server_local."
        )

    utc_dt = dt.astimezone(timezone.utc)
    return ApiTimestamp(
        raw=_raw_string(value),
        iso=utc_dt.isoformat(),
        kind=UTC_KIND,
        offset=_format_offset(utc_dt.utcoffset()),
        zone=None,
        assumedZone=False,
        resolution="captured_utc",
        epochMs=_epoch_ms(utc_dt),
    )


def from_naive_server_local(
    value: datetime | str,
    interpret_as_zone: str | None = None,
) -> ApiTimestamp:
    """Preserve a historical naive timestamp.

    Without ``interpret_as_zone`` the result has ``offset=None``,
    ``epochMs=None`` and ``resolution="timezone_unknown"``.

    With an explicit valid IANA zone the value is interpreted, but the origin
    (naive) is kept as the ``kind`` and the interpretation is flagged via
    ``assumedZone`` and ``resolution``.
    """

    dt = _coerce_datetime(value)

    if _is_aware(dt):
        # Already offset-aware; treat as a real instant rather than naive.
        return from_utc(dt)

    raw = _raw_string(value)

    if interpret_as_zone is None:
        return ApiTimestamp(
            raw=raw,
            iso=raw,
            kind=NAIVE_KIND,
            offset=None,
            zone=None,
            # No assumption has been made: the zone is simply unknown.
            assumedZone=False,
            resolution="timezone_unknown",
            epochMs=None,
        )

    zone = _resolve_zone(interpret_as_zone)
    interpreted = dt.replace(tzinfo=zone)
    return ApiTimestamp(
        raw=raw,
        iso=interpreted.isoformat(),
        kind=NAIVE_KIND,
        offset=_format_offset(interpreted.utcoffset()),
        zone=zone.key,
        assumedZone=True,
        resolution="interpreted_with_explicit_zone",
        epochMs=_epoch_ms(interpreted),
    )


def from_device_reported(
    value: datetime | str | None,
    interpret_as_zone: str | None = None,
) -> ApiTimestamp | None:
    """Preserve a device-reported timestamp.

    ``None`` stays ``None``. No epoch or offset is added unless the caller
    explicitly supplies an IANA zone.
    """

    if value is None:
        return None

    dt = _coerce_datetime(value)

    if _is_aware(dt):
        # The device gave an offset; it is genuinely known.
        return from_utc(dt).model_copy(
            update={"kind": DEVICE_KIND, "resolution": "device_reported"}
        )

    raw = _raw_string(value)

    if interpret_as_zone is None:
        return ApiTimestamp(
            raw=raw,
            iso=raw,
            kind=DEVICE_KIND,
            offset=None,
            zone=None,
            # The device value is recorded, not an assumption about a zone.
            assumedZone=False,
            resolution="device_reported",
            epochMs=None,
        )

    zone = _resolve_zone(interpret_as_zone)
    interpreted = dt.replace(tzinfo=zone)
    return ApiTimestamp(
        raw=raw,
        iso=interpreted.isoformat(),
        kind=DEVICE_KIND,
        offset=_format_offset(interpreted.utcoffset()),
        zone=zone.key,
        assumedZone=True,
        resolution="interpreted_with_explicit_zone",
        epochMs=_epoch_ms(interpreted),
    )


def from_db_value(
    value: datetime | str | None,
    interpret_as_zone: str | None = None,
) -> ApiTimestamp | None:
    """Adapt a value read from SQLite.

    Offset-aware values become ``utc``; naive values are preserved as
    ``naive_server_local``. ``None`` stays ``None``.
    """

    if value is None:
        return None

    dt = _coerce_datetime(value)
    if _is_aware(dt):
        return from_utc(dt)
    return from_naive_server_local(value, interpret_as_zone)


def from_device_epoch_ms(value: int | None) -> ApiTimestamp | None:
    """Represent an absolute epoch-millisecond value reported by a device.

    Expo exposes ``modificationTime`` as milliseconds since the Unix epoch.
    That is an absolute instant, so the value is reported as
    ``kind="device_reported"`` with an exact ``epochMs`` and no invented
    timezone: ``zone`` and ``offset`` are ``None`` and ``assumedZone`` is
    ``False``. The value is never relabelled as server-captured UTC.
    """

    if value is None:
        return None
    if isinstance(value, bool) or not isinstance(value, int):
        raise TimestampParseError(
            "Device epoch timestamps must be integer milliseconds."
        )

    dt = datetime.fromtimestamp(value / 1000, tz=timezone.utc)
    return ApiTimestamp(
        raw=str(value),
        iso=dt.isoformat(),
        kind=DEVICE_KIND,
        offset=None,
        zone=None,
        assumedZone=False,
        resolution="device_epoch_ms",
        epochMs=value,
    )


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def _coerce_datetime(value: datetime | str) -> datetime:
    if isinstance(value, datetime):
        return value
    if isinstance(value, str):
        text = value.strip()
        if not text:
            raise TimestampParseError("Timestamp string is empty.")
        try:
            return datetime.fromisoformat(text)
        except ValueError as exc:
            raise TimestampParseError(
                f"Unparseable timestamp: {value!r}"
            ) from exc
    raise TimestampParseError(
        f"Unsupported timestamp type: {type(value).__name__}"
    )


def _raw_string(value: datetime | str) -> str:
    if isinstance(value, datetime):
        return value.isoformat()
    return value


def _is_aware(dt: datetime) -> bool:
    return dt.tzinfo is not None and dt.utcoffset() is not None


def _epoch_ms(dt: datetime) -> int:
    return int(round(dt.timestamp() * 1000))


def _format_offset(offset) -> str | None:
    if offset is None:
        return None
    total_seconds = int(offset.total_seconds())
    sign = "+" if total_seconds >= 0 else "-"
    total_seconds = abs(total_seconds)
    hours, remainder = divmod(total_seconds, 3600)
    minutes = remainder // 60
    return f"{sign}{hours:02d}:{minutes:02d}"


def _resolve_zone(name: str) -> ZoneInfo:
    if not isinstance(name, str) or not name.strip():
        raise ApiError(
            422,
            "invalid_timezone",
            "interpretNaiveAsZone must be a valid IANA timezone name.",
        )
    try:
        return ZoneInfo(name.strip())
    except (ZoneInfoNotFoundError, ValueError, TypeError) as exc:
        raise ApiError(
            422,
            "invalid_timezone",
            f"Unknown IANA timezone: {name!r}",
        ) from exc
