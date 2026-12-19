"""Meta routes: liveness and capability reporting."""

from __future__ import annotations

from fastapi import APIRouter, Depends, Request

from api import API_VERSION
from api.auth import active_config, require_auth
from api.deps import get_capabilities
from api.schemas.health import CapabilitiesResponse, HealthResponse, UploadLimits

router = APIRouter(tags=["meta"])

# Mirrors ScanService's hard-coded near-duplicate threshold. Reported so the
# client does not have to guess.
FIXED_NEAR_DUPLICATE_THRESHOLD = 8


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
        contentExtraction=caps.content_extraction,
        ocr=caps.ocr,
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
    )
