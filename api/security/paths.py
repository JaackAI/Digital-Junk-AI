"""Scan-root allowlist and path validation.

The API never accepts a client-supplied filesystem path. Clients choose an
opaque ``rootId``; this module resolves it to a configured directory and
verifies that a requested path stays inside that root after resolving
symlinks.
"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

from api.config import ApiConfig
from api.errors import ApiError


@dataclass(frozen=True)
class ScanRoot:
    id: str
    path: str
    label: str


def _label_for(root_id: str, path: str) -> str:
    # A friendly label is the final folder name; the full path is never
    # returned to clients.
    name = Path(path).name
    return name or root_id


def list_scan_roots(config: ApiConfig) -> list[ScanRoot]:
    roots: list[ScanRoot] = []
    for root_id, path in config.scan_roots:
        if Path(path).is_dir():
            roots.append(
                ScanRoot(id=root_id, path=path, label=_label_for(root_id, path))
            )
    return roots


def public_scan_roots(config: ApiConfig) -> list[dict[str, str]]:
    """Client-safe view: ids and labels only, never absolute paths."""

    return [
        {"id": root.id, "label": root.label}
        for root in list_scan_roots(config)
    ]


def resolve_root(config: ApiConfig, root_id: str) -> ScanRoot:
    """Return the configured root or raise a 404-style ``ApiError``.

    Unknown ids are rejected; the message never echoes filesystem paths.
    """

    for root in list_scan_roots(config):
        if root.id == root_id:
            return root

    raise ApiError(
        404,
        "unknown_scan_root",
        "The requested scan root is not available.",
    )


def validate_within_root(root: ScanRoot, candidate: str | Path) -> Path:
    """Resolve ``candidate`` and ensure it is inside ``root``.

    Symlinks are resolved before the containment check, so a link pointing
    outside the root is rejected. Traversal (``..``) is therefore also
    rejected because the resolved path escapes the root.
    """

    root_path = Path(root.path).resolve()
    resolved = Path(candidate).expanduser()

    try:
        resolved = resolved.resolve(strict=False)
    except OSError as exc:  # pragma: no cover - platform dependent
        raise ApiError(
            400,
            "invalid_path",
            "The path could not be resolved.",
        ) from exc

    if not _is_within(root_path, resolved):
        raise ApiError(
            400,
            "path_outside_root",
            "The requested path is outside the allowed scan root.",
        )

    return resolved


def validate_scan_directory(
    config: ApiConfig,
    root_id: str,
    relative_subpath: str | None = None,
) -> Path:
    """Resolve a scan target from a root id and optional relative subpath.

    ``relative_subpath`` is optional and is treated as relative to the root; an
    absolute value is rejected outright. The default is the root itself.
    """

    root = resolve_root(config, root_id)

    if relative_subpath is None or relative_subpath.strip() == "":
        target = Path(root.path)
    else:
        sub = relative_subpath.strip()
        if Path(sub).is_absolute():
            raise ApiError(
                400,
                "invalid_relative_path",
                "Only a relative subpath is allowed.",
            )
        target = Path(root.path) / sub

    resolved = validate_within_root(root, target)

    if not resolved.exists():
        raise ApiError(
            404,
            "scan_path_not_found",
            "The requested scan directory does not exist.",
        )
    if not resolved.is_dir():
        raise ApiError(
            400,
            "not_a_directory",
            "The requested scan path is not a directory.",
        )

    # Depth guard against pathological trees.
    relative_parts = resolved.relative_to(Path(root.path).resolve()).parts
    if len(relative_parts) > config.max_scan_depth:
        raise ApiError(
            400,
            "path_too_deep",
            "The requested scan directory is deeper than the allowed limit.",
        )

    return resolved


def _is_within(root: Path, candidate: Path) -> bool:
    try:
        candidate.relative_to(root)
        return True
    except ValueError:
        return False
