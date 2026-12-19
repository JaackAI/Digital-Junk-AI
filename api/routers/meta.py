"""Meta routes: liveness and capability reporting."""

from __future__ import annotations

from fastapi import APIRouter, Depends, Request

from api import API_VERSION
from api.auth import active_config, require_auth
from api.deps import get_capabilities
from api.schemas.health import (
    CapabilitiesResponse,
    HealthResponse,
    MobileCapabilities,
    MobileNearDuplicateCapability,
    NearDuplicateProfile,
    TextExtractionFormats,
    UploadLimits,
)

router = APIRouter(tags=["meta"])

# Mirrors ScanService's hard-coded near-duplicate threshold. Reported so the
# client does not have to guess.
FIXED_NEAR_DUPLICATE_THRESHOLD = 8

# The perceptual-hash profile that the existing desktop detector uses:
# imagehash.phash with the default hash_size=8 (64 bits, 16 hex chars),
# compared by Hamming distance against the fixed threshold.
NEAR_DUPLICATE_PROFILE = NearDuplicateProfile(
    algorithm="phash",
    library="imagehash",
    version="5.0.3",
    bitLength=64,
    hashSize=8,
    hashFormat="hex",
    distanceMetric="hamming",
    threshold=FIXED_NEAR_DUPLICATE_THRESHOLD,
)


@router.get("/health", response_model=HealthResponse)
def health(request: Request) -> HealthResponse:
    config = active_config(request)
    return HealthResponse(
        status="ok",
        version=API_VERSION,
        bindScope=config.bind_scope,
        authRequired=config.auth_required,
    )


@router.get(
    "/capabilities",
    response_model=CapabilitiesResponse,
    dependencies=[Depends(require_auth)],
)
def capabilities(request: Request) -> CapabilitiesResponse:
    config = active_config(request)
    caps = get_capabilities()
    return CapabilitiesResponse(
        # Deprecated aliases retained for backward compatibility.
        contentExtraction=caps.text_extraction,
        ocr=caps.pdf_ocr_fallback,
        nearDuplicates=caps.near_duplicates,
        fixedNearDuplicateThreshold=FIXED_NEAR_DUPLICATE_THRESHOLD,
        uploadLimits=UploadLimits(
            maxFiles=config.max_upload_files,
            maxBytesPerFile=config.max_bytes_per_file,
            maxTotalBytes=config.max_total_bytes,
        ),
        authRequired=config.auth_required,
        debug=config.debug,
        configuredServerTimeZone=config.configured_time_zone,
        textExtraction=caps.text_extraction,
        textExtractionFormats=TextExtractionFormats(
            **caps.text_extraction_formats
        ),
        pdfOcrFallback=caps.pdf_ocr_fallback,
        nearDuplicateProfile=NEAR_DUPLICATE_PROFILE,
        mobile=MobileCapabilities(
            metadataIngestion=True,
            deviceSha256Reported=True,
            serverSha256VerifiedOnUpload=True,
            perceptualHashGeneration=False,
            nearDuplicates=MobileNearDuplicateCapability(
                available=False,
                reason="requires_compatible_perceptual_hashes",
            ),
            contentUpload="explicit_opt_in",
            contentRetentionDays=config.mobile_content_retention_days,
        ),
    )
