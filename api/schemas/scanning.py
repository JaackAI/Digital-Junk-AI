"""Schemas for desktop scan roots, requests and progress."""

from __future__ import annotations

from pydantic import BaseModel, Field

from api.schemas.records import ScanRecord
from api.schemas.timestamps import ApiTimestamp


class ScanRoot(BaseModel):
    id: str
    label: str


class ScanOptions(BaseModel):
    detectExactDuplicates: bool = True
    detectNearDuplicates: bool = True
    extractContent: bool = False

    model_config = {"extra": "forbid"}


class DesktopScanRequest(BaseModel):
    source: str = Field(default="desktop", pattern="^desktop$")
    rootId: str = Field(min_length=1)
    # Optional relative subdirectory inside the root. Absolute paths are
    # rejected. There is deliberately no arbitrary ``directoryPath`` field.
    relativePath: str | None = None
    options: ScanOptions = Field(default_factory=ScanOptions)

    model_config = {"extra": "forbid"}


class IgnoredOption(BaseModel):
    option: str
    reason: str


class DesktopScanAccepted(BaseModel):
    jobId: str
    scanId: int | None
    source: str = "desktop"
    rootId: str
    status: str
    acceptedOptions: dict[str, bool]
    ignoredOptions: list[IgnoredOption]
    fixed: dict[str, int]
    startedAt: ApiTimestamp | None


class ScanProgressResponse(BaseModel):
    scanId: int
    jobId: str | None = None
    status: str
    phase: str
    processed: int
    total: int
    currentFile: str | None = None
    startedAt: ApiTimestamp | None = None
    completedAt: ApiTimestamp | None = None
    error: dict[str, str] | None = None


class ScanDetailResponse(ScanRecord):
    jobId: str | None = None
    phase: str | None = None
