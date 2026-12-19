"""Validation for mobile-supplied metadata.

Nothing here touches the filesystem. Client-supplied strings are display-only:
they are bounded, stripped of path separators and control characters, and are
never used as a filesystem path or as a server-side identifier.
"""

from __future__ import annotations

import re

from api.repository.mobile_ingestion import AssetInput, IngestionError

_SHA256_RE = re.compile(r"^[0-9a-f]{64}$")
_EXTENSION_RE = re.compile(r"^\.[a-z0-9]{1,15}$")
_CONTROL_RE = re.compile(r"[\x00-\x1f\x7f]")
_MAX_LABEL_LENGTH = 255
_MAX_CLIENT_ASSET_ID_LENGTH = 256
_MAX_CLIENT_SCAN_ID_LENGTH = 128
_MAX_MIME_LENGTH = 255
_MAX_APP_VERSION_LENGTH = 64
_MAX_PLATFORM_LENGTH = 32
_MAX_DEVICE_LABEL_LENGTH = 128


def normalize_sha256(value: str) -> str:
    if not isinstance(value, str):
        raise IngestionError(422, "hash_invalid", "sha256 must be a string.")
    normalized = value.strip().lower()
    if not _SHA256_RE.fullmatch(normalized):
        raise IngestionError(
            422,
            "hash_invalid",
            "sha256 must be exactly 64 lowercase hexadecimal characters.",
        )
    return normalized


def validate_client_scan_id(value: str) -> str:
    if not isinstance(value, str):
        raise IngestionError(
            422, "invalid_client_scan_id", "clientScanId must be a string."
        )
    text = value.strip()
    if not text or len(text) > _MAX_CLIENT_SCAN_ID_LENGTH or _CONTROL_RE.search(text):
        raise IngestionError(
            422,
            "invalid_client_scan_id",
            "clientScanId must be 1-128 characters without control characters.",
        )
    return text


def validate_client_asset_id(value: str) -> str:
    if not isinstance(value, str):
        raise IngestionError(
            422, "invalid_client_asset_id", "clientAssetId must be a string."
        )
    text = value.strip()
    if not text or len(text) > _MAX_CLIENT_ASSET_ID_LENGTH or _CONTROL_RE.search(text):
        raise IngestionError(
            422,
            "invalid_client_asset_id",
            "clientAssetId must be 1-256 characters without control characters.",
        )
    return text


def validate_label(value: str) -> str:
    """Sanitise a display-only label. It is never a server path."""

    if not isinstance(value, str):
        raise IngestionError(422, "invalid_label", "label must be a string.")
    text = value.strip()
    if not text or len(text) > _MAX_LABEL_LENGTH or _CONTROL_RE.search(text):
        raise IngestionError(
            422,
            "invalid_label",
            "label must be 1-255 characters without control characters.",
        )
    if "/" in text or "\\" in text:
        raise IngestionError(
            422,
            "invalid_label",
            "label must not contain path separators.",
        )
    return text


def validate_extension(value: str | None) -> str | None:
    if value is None:
        return None
    if not isinstance(value, str):
        raise IngestionError(
            422, "invalid_extension", "extension must be a string or null."
        )
    text = value.strip().lower()
    if not text:
        return None
    if not _EXTENSION_RE.fullmatch(text):
        raise IngestionError(
            422,
            "invalid_extension",
            "extension must be a dot followed by 1-15 lowercase letters/digits.",
        )
    return text


def validate_mime_type(value: str | None) -> str | None:
    if value is None:
        return None
    if not isinstance(value, str):
        raise IngestionError(
            422, "invalid_mime_type", "mimeType must be a string or null."
        )
    text = value.strip()
    if not text:
        return None
    if len(text) > _MAX_MIME_LENGTH or _CONTROL_RE.search(text):
        raise IngestionError(
            422,
            "invalid_mime_type",
            "mimeType must be at most 255 characters without control characters.",
        )
    return text


def validate_epoch_ms(value: int | None, field: str) -> int | None:
    if value is None:
        return None
    if isinstance(value, bool) or not isinstance(value, int):
        raise IngestionError(
            422, "invalid_timestamp", f"{field} must be integer epoch milliseconds."
        )
    if value < 0:
        raise IngestionError(
            422, "invalid_timestamp", f"{field} must not be negative."
        )
    return value


def build_asset_input(payload) -> AssetInput:
    """Validate one asset payload and return a normalised ``AssetInput``."""

    size_bytes = payload.sizeBytes
    if isinstance(size_bytes, bool) or not isinstance(size_bytes, int):
        raise IngestionError(
            422, "size_invalid", "sizeBytes must be a non-negative integer."
        )
    if size_bytes < 0:
        raise IngestionError(
            422, "size_invalid", "sizeBytes must be non-negative."
        )

    return AssetInput(
        client_asset_id=validate_client_asset_id(payload.clientAssetId),
        label=validate_label(payload.label),
        extension=validate_extension(payload.extension),
        mime_type=validate_mime_type(payload.mimeType),
        size_bytes=size_bytes,
        sha256=normalize_sha256(payload.sha256),
        modified_at_device_ms=validate_epoch_ms(
            payload.modifiedAtDeviceMs, "modifiedAtDeviceMs"
        ),
        created_at_device_ms=validate_epoch_ms(
            payload.createdAtDeviceMs, "createdAtDeviceMs"
        ),
    )


def validate_scan_metadata(
    platform: str, app_version: str | None, device_label: str | None
) -> tuple[str, str | None, str | None]:
    if not isinstance(platform, str):
        raise IngestionError(422, "invalid_platform", "platform must be a string.")
    platform_text = platform.strip()
    if (
        not platform_text
        or len(platform_text) > _MAX_PLATFORM_LENGTH
        or _CONTROL_RE.search(platform_text)
    ):
        raise IngestionError(
            422,
            "invalid_platform",
            "platform must be 1-32 characters without control characters.",
        )

    version_text = None
    if app_version is not None:
        version_text = app_version.strip() or None
        if version_text is not None and (
            len(version_text) > _MAX_APP_VERSION_LENGTH
            or _CONTROL_RE.search(version_text)
        ):
            raise IngestionError(
                422,
                "invalid_app_version",
                "appVersion must be at most 64 characters.",
            )

    label_text = None
    if device_label is not None:
        label_text = device_label.strip() or None
        if label_text is not None and (
            len(label_text) > _MAX_DEVICE_LABEL_LENGTH
            or _CONTROL_RE.search(label_text)
        ):
            raise IngestionError(
                422,
                "invalid_device_label",
                "deviceLabel must be at most 128 characters.",
            )

    return platform_text, version_text, label_text
