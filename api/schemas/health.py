"""Health and capability schemas."""

from __future__ import annotations

from pydantic import BaseModel


class UploadLimits(BaseModel):
    maxFiles: int
    maxBytesPerFile: int
    maxTotalBytes: int


class TextExtractionFormats(BaseModel):
    txt: bool
    csv: bool
    pdfSelectableText: bool
    docx: bool
    xlsx: bool


class NearDuplicateProfile(BaseModel):
    """The fixed desktop perceptual-hash profile.

    Mobile ingestion does not generate perceptual hashes in Phase 5; this
    describes the only profile compatible with the existing detector.
    """

    algorithm: str
    library: str
    version: str
    bitLength: int
    hashSize: int
    hashFormat: str
    distanceMetric: str
    threshold: int


class MobileNearDuplicateCapability(BaseModel):
    available: bool
    reason: str | None = None


class MobileCapabilities(BaseModel):
    metadataIngestion: bool
    deviceSha256Reported: bool
    serverSha256VerifiedOnUpload: bool
    perceptualHashGeneration: bool
    nearDuplicates: MobileNearDuplicateCapability
    contentUpload: str
    contentRetentionDays: int


class HealthResponse(BaseModel):
    """Public liveness probe. Deliberately minimal: no paths, no secrets."""

    status: str
    version: str
    bindScope: str
    authRequired: bool


class CapabilitiesResponse(BaseModel):
    # Phase 1–4 fields keep their exact types. ``contentExtraction`` and
    # ``ocr`` are deprecated aliases of ``textExtraction`` and
    # ``pdfOcrFallback`` respectively.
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
    # Phase 5 additive, accurately split capability reporting.
    textExtraction: bool
    textExtractionFormats: TextExtractionFormats
    pdfOcrFallback: bool
    nearDuplicateProfile: NearDuplicateProfile
    mobile: MobileCapabilities
