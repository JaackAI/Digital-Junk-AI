"""Runtime configuration for the JSON API.

Environment variables (all optional):

- ``DJ_BIND_HOST``            bind address, default ``127.0.0.1``
- ``DJ_BIND_PORT``            port, default ``8000``
- ``DJ_DEBUG``                ``true``/``false``, default ``false``
- ``DJ_API_TOKEN``            bearer token required for LAN access
- ``DJ_AUTH_REQUIRED``        explicit override of the loopback/LAN rule
- ``DJ_CORS_ORIGINS``         comma-separated allowlist
- ``DJ_DATABASE_PATH``        SQLite path, default ``data/digital_junk_ai.db``
- ``DJ_SERVER_TIME_ZONE``     optional IANA name (reported, never assumed)
- ``DJ_MAX_UPLOAD_FILES``     mobile upload limit
- ``DJ_MAX_BYTES_PER_FILE``   mobile upload limit
- ``DJ_MAX_TOTAL_BYTES``      mobile upload limit
- ``DJ_SCAN_ROOTS``           comma-separated ``id=path`` allowlisted roots
                              (falls back to ``Downloads``/``Documents``/
                              ``Desktop`` under the home directory when present)
- ``DJ_UPLOAD_TICKET_TTL_SECONDS``  one-time upload ticket lifetime (default 900)
- ``DJ_UPLOAD_TEMP_DIR``      server-owned temp directory for mobile uploads
- ``DJ_UPLOAD_CHUNK_BYTES``   streamed upload chunk size (default 1 MiB)
- ``DJ_MOBILE_CONTENT_RETENTION_DAYS``  extracted-text retention (default 30)
- ``DJ_CLEANUP_INTERVAL_SECONDS``       background sweep interval (default 21600)

Secrets are read into ``ApiConfig`` but must never be logged or serialised.
"""

from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path

LOOPBACK_HOSTS = frozenset({"127.0.0.1", "::1", "localhost", "::ffff:127.0.0.1"})

DEFAULT_HOST = "127.0.0.1"
DEFAULT_PORT = 8000
DEFAULT_DATABASE_PATH = "data/digital_junk_ai.db"

DEFAULT_MAX_UPLOAD_FILES = 5_000
DEFAULT_MAX_BYTES_PER_FILE = 100 * 1024 * 1024
DEFAULT_MAX_TOTAL_BYTES = 2 * 1024 * 1024 * 1024

DEFAULT_UPLOAD_TICKET_TTL_SECONDS = 900
DEFAULT_UPLOAD_CHUNK_BYTES = 1024 * 1024
DEFAULT_MOBILE_CONTENT_RETENTION_DAYS = 30
DEFAULT_CLEANUP_INTERVAL_SECONDS = 6 * 60 * 60
MAX_MOBILE_BATCH_ASSETS = 500


def _env_bool(name: str, default: bool = False) -> bool:
    raw = os.environ.get(name)
    if raw is None or raw.strip() == "":
        return default
    return raw.strip().lower() in {"1", "true", "yes", "on"}


def _env_int(name: str, default: int) -> int:
    raw = os.environ.get(name)
    if raw is None or raw.strip() == "":
        return default
    try:
        return int(raw)
    except ValueError:
        return default


def is_loopback(host: str) -> bool:
    """Return True for addresses that are only reachable from this machine."""

    return host.strip().lower() in LOOPBACK_HOSTS


@dataclass(frozen=True)
class ApiConfig:
    bind_host: str = DEFAULT_HOST
    bind_port: int = DEFAULT_PORT
    debug: bool = False
    api_token: str | None = None
    auth_required: bool = False
    cors_origins: tuple[str, ...] = field(default_factory=tuple)
    database_path: str = DEFAULT_DATABASE_PATH
    configured_time_zone: str | None = None
    max_upload_files: int = DEFAULT_MAX_UPLOAD_FILES
    max_bytes_per_file: int = DEFAULT_MAX_BYTES_PER_FILE
    max_total_bytes: int = DEFAULT_MAX_TOTAL_BYTES
    # ``id -> absolute directory``. The API never accepts a client path; scans
    # are requested by these opaque ids only.
    scan_roots: tuple[tuple[str, str], ...] = field(default_factory=tuple)
    max_scan_depth: int = 32
    # Mobile ingestion. The temp directory is server-owned; mobile clients never
    # choose a filesystem location.
    upload_ticket_ttl_seconds: int = DEFAULT_UPLOAD_TICKET_TTL_SECONDS
    upload_temp_dir: str | None = None
    upload_chunk_bytes: int = DEFAULT_UPLOAD_CHUNK_BYTES
    mobile_content_retention_days: int = DEFAULT_MOBILE_CONTENT_RETENTION_DAYS
    cleanup_interval_seconds: int = DEFAULT_CLEANUP_INTERVAL_SECONDS

    @property
    def loopback(self) -> bool:
        return is_loopback(self.bind_host)

    @property
    def bind_scope(self) -> str:
        return "loopback" if self.loopback else "lan"

    def public_dict(self) -> dict[str, object]:
        """Non-secret view of the configuration, safe to expose."""

        return {
            "bindScope": self.bind_scope,
            "debug": self.debug,
            "authRequired": self.auth_required,
            "configuredServerTimeZone": self.configured_time_zone,
            "databasePath": self.database_path,
            "uploadLimits": {
                "maxFiles": self.max_upload_files,
                "maxBytesPerFile": self.max_bytes_per_file,
                "maxTotalBytes": self.max_total_bytes,
            },
        }

    @classmethod
    def from_env(cls) -> "ApiConfig":
        host = (os.environ.get("DJ_BIND_HOST") or DEFAULT_HOST).strip() or DEFAULT_HOST
        token = os.environ.get("DJ_API_TOKEN")
        token = token.strip() if token and token.strip() else None

        explicit_auth = os.environ.get("DJ_AUTH_REQUIRED")
        if explicit_auth is not None and explicit_auth.strip() != "":
            auth_required = _env_bool("DJ_AUTH_REQUIRED", False)
        else:
            # Fail closed: anything reachable off-device needs authentication.
            auth_required = not is_loopback(host)

        raw_origins = os.environ.get("DJ_CORS_ORIGINS", "")
        origins = tuple(
            origin.strip()
            for origin in raw_origins.split(",")
            if origin.strip()
        )

        return cls(
            bind_host=host,
            bind_port=_env_int("DJ_BIND_PORT", DEFAULT_PORT),
            debug=_env_bool("DJ_DEBUG", False),
            api_token=token,
            auth_required=auth_required,
            cors_origins=origins,
            database_path=(
                os.environ.get("DJ_DATABASE_PATH") or DEFAULT_DATABASE_PATH
            ),
            configured_time_zone=(
                os.environ.get("DJ_SERVER_TIME_ZONE") or None
            ),
            max_upload_files=_env_int(
                "DJ_MAX_UPLOAD_FILES", DEFAULT_MAX_UPLOAD_FILES
            ),
            max_bytes_per_file=_env_int(
                "DJ_MAX_BYTES_PER_FILE", DEFAULT_MAX_BYTES_PER_FILE
            ),
            max_total_bytes=_env_int(
                "DJ_MAX_TOTAL_BYTES", DEFAULT_MAX_TOTAL_BYTES
            ),
            scan_roots=_parse_scan_roots(os.environ.get("DJ_SCAN_ROOTS")),
            max_scan_depth=_env_int("DJ_MAX_SCAN_DEPTH", 32),
            upload_ticket_ttl_seconds=_env_int(
                "DJ_UPLOAD_TICKET_TTL_SECONDS",
                DEFAULT_UPLOAD_TICKET_TTL_SECONDS,
            ),
            upload_temp_dir=(
                os.environ.get("DJ_UPLOAD_TEMP_DIR") or None
            ),
            upload_chunk_bytes=_env_int(
                "DJ_UPLOAD_CHUNK_BYTES", DEFAULT_UPLOAD_CHUNK_BYTES
            ),
            mobile_content_retention_days=_env_int(
                "DJ_MOBILE_CONTENT_RETENTION_DAYS",
                DEFAULT_MOBILE_CONTENT_RETENTION_DAYS,
            ),
            cleanup_interval_seconds=_env_int(
                "DJ_CLEANUP_INTERVAL_SECONDS",
                DEFAULT_CLEANUP_INTERVAL_SECONDS,
            ),
        )


def _parse_scan_roots(raw: str | None) -> tuple[tuple[str, str], ...]:
    """Parse ``id=path,id=path``. Existing directories only.

    When no roots are configured, common user folders are offered read access
    as a convenience. Missing folders are skipped, so nothing outside the
    home directory can ever be reached by default.
    """

    roots: list[tuple[str, str]] = []

    if raw and raw.strip():
        for entry in raw.split(","):
            entry = entry.strip()
            if not entry:
                continue
            root_id, _, path_text = entry.partition("=")
            root_id = root_id.strip()
            path_text = path_text.strip()
            if not root_id or not path_text:
                continue
            resolved = Path(path_text).expanduser()
            if resolved.is_dir():
                roots.append((root_id, str(resolved.resolve())))
    else:
        home = Path.home()
        for root_id, folder in (
            ("downloads", "Downloads"),
            ("documents", "Documents"),
            ("desktop", "Desktop"),
        ):
            candidate = home / folder
            if candidate.is_dir():
                roots.append((root_id, str(candidate.resolve())))

    return tuple(roots)


def validate_bind_safety(config: ApiConfig) -> None:
    """Refuse to expose an unauthenticated API beyond loopback.

    Called during application creation so a misconfigured server fails before
    it starts listening.
    """

    if not config.loopback and not config.auth_required:
        raise RuntimeError(
            "Refusing to bind to a non-loopback address without authentication. "
            "Set DJ_API_TOKEN and enable auth (default for LAN binds)."
        )

    if not config.loopback and not config.api_token:
        raise RuntimeError(
            "Refusing to expose the API on the LAN without DJ_API_TOKEN."
        )
