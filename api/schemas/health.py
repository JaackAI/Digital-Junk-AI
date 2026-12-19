"""Health and capability schemas."""

from __future__ import annotations

from pydantic import BaseModel


class UploadLimits(BaseModel):
    maxFiles: int
    maxBytesPerFile: int
    maxTotalBytes: int


class HealthResponse(BaseModel):
    """Public liveness probe. Deliberately minimal: no paths, no secrets."""

    status: str
    version: str
    bindScope: str
    authRequired: bool


class CapabilitiesResponse(BaseModel):
    contentExtraction: bool
    ocr: bool
    nearDuplicates: bool
    fixedNearDuplicateThreshold: int
    uploadLimits: UploadLimits
    authRequired: bool
    debug: bool
    # Reported only when configured. This is NOT a claim that the Python
    # process timezone matches it.
    configuredServerTimeZone: str | None
