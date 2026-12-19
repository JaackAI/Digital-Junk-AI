"""Schemas for mobile scan ingestion, upload tickets and results."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field

from api.schemas.timestamps import ApiTimestamp

MobileScanStatus = Literal[
    "ingesting", "completed", "partial", "failed", "cancelled", "unknown"
]


class CreateMobileScanRequest(BaseModel):
    clientScanId: str = Field(min_length=1, max_length=128)
    platform: str = Field(min_length=1, max_length=32)
    appVersion: str | None = Field(default=None, max_length=64)
    deviceLabel: str | None = Field(default=None, max_length=128)

    model_config = {"extra": "forbid"}


class MobileAssetInput(BaseModel):
    clientAssetId: str = Field(min_length=1, max_length=256)
    label: str = Field(min_length=1, max_length=255)
    extension: str | None = None
    mimeType: str | None = None
    sizeBytes: int = Field(ge=0)
    sha256: str
    modifiedAtDeviceMs: int | None = Field(default=None, ge=0)
    createdAtDeviceMs: int | None = Field(default=None, ge=0)

    model_config = {"extra": "forbid"}


class MobileAssetBatchRequest(BaseModel):
    assets: list[MobileAssetInput] = Field(default_factory=list, max_length=500)

    model_config = {"extra": "forbid"}


class MobileAssetBatchResult(BaseModel):
    scanId: int
    inserted: int
    duplicatesIgnored: int
    filesFound: int
    filesIngested: int
    filesFailed: int
    totalSizeBytes: int


class MobileScanResponse(BaseModel):
    scanId: int
    clientScanId: str
    source: str = "mobile"
    platform: str
    appVersion: str | None = None
    deviceLabel: str | None = None
    status: MobileScanStatus
    filesFound: int
    filesIngested: int
    filesFailed: int
    totalSizeBytes: int
    duplicateGroupCount: int
    duplicateSizeBytes: int
    nearDuplicateGroupCount: int
    nearDuplicateSizeBytes: int
    createdAt: ApiTimestamp | None = None
    completedAt: ApiTimestamp | None = None


class MobileAssetResponse(BaseModel):
    assetId: int
    clientAssetId: str
    label: str
    extension: str | None = None
    mimeType: str | None = None
    sizeBytes: int
    sha256: str
    hashSource: str
    uploadState: str
    modifiedAtDeviceMs: int | None = None
    createdAtDeviceMs: int | None = None


class MobileAssetListResponse(BaseModel):
    scanId: int
    assets: list[MobileAssetResponse]
    # Phase 6 additive pagination envelope. Omitted by Phase 5 responses, so
    # old clients are unaffected.
    limit: int | None = None
    offset: int | None = None
    total: int | None = None
    hasMore: bool | None = None


class UploadTicketRequest(BaseModel):
    purpose: Literal["content_extraction"]

    model_config = {"extra": "forbid"}


class UploadTicketResponse(BaseModel):
    ticket: str
    scanId: int
    assetId: int
    purpose: str
    expiresAt: ApiTimestamp


class UploadResponse(BaseModel):
    scanId: int
    assetId: int
    uploadState: str
    hashSource: str
    extractionStatus: str
    characterCount: int
    wordCount: int


class MobileDuplicateAsset(BaseModel):
    assetId: int
    label: str
    sizeBytes: int
    sha256: str


class MobileDuplicateGroup(BaseModel):
    id: int
    fileHash: str
    fileCount: int
    totalSizeBytes: int
    duplicateSizeBytes: int
    assets: list[MobileDuplicateAsset] = []


class MobileDuplicateListResponse(BaseModel):
    scanId: int
    groups: list[MobileDuplicateGroup]
    limit: int | None = None
    offset: int | None = None
    total: int | None = None
    hasMore: bool | None = None


# ---------------------------------------------------------------------------
# Phase 6 read models
# ---------------------------------------------------------------------------


class MobileScanListResponse(BaseModel):
    scans: list[MobileScanResponse]
    limit: int | None = None
    offset: int | None = None
    total: int | None = None
    hasMore: bool | None = None


class MobileAssetContentSummary(BaseModel):
    """Availability summary; never carries extracted text."""

    available: bool
    extractionStatus: str
    characterCount: int = 0
    wordCount: int = 0
    extractedAt: ApiTimestamp | None = None
    retentionExpiresAt: ApiTimestamp | None = None


class MobileAssetDetailResponse(MobileAssetResponse):
    content: MobileAssetContentSummary


class MobileAssetContentResponse(BaseModel):
    scanId: int
    assetId: int
    available: bool
    reason: str
    extractionStatus: str
    extractedText: str | None = None
    characterCount: int = 0
    wordCount: int = 0
    truncated: bool = False
    extractedAt: ApiTimestamp | None = None
    retentionExpiresAt: ApiTimestamp | None = None
