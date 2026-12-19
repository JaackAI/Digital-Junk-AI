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
    # Always present and always a job id. ``scanId`` is the database scan id
    # and may be ``None`` while the scanner is still enumerating the directory;
    # clients must poll the job endpoints in that case, never the scan ones.
    jobId: str
    scanId: int | None
    source: str = "desktop"
    rootId: str
    status: str
    acceptedOptions: dict[str, bool]
    ignoredOptions: list[IgnoredOption]
    # Behaviour that is fixed by the existing scanner (not client-selectable).
    fixed: dict[str, object]
    startedAt: ApiTimestamp | None


class ScanProgressResponse(BaseModel):
    # ``scanId`` is a database scan id. It is ``None`` on a job endpoint while
    # the scan row does not exist yet.
    scanId: int | None = None
    jobId: str | None = None
    status: str
    phase: str
    processed: int
    total: int
    currentFile: str | None = None
    startedAt: ApiTimestamp | None = None
    completedAt: ApiTimestamp | None = None
    error: dict[str, str] | None = None


class JobDetailResponse(BaseModel):
    """State of a background desktop scan job, polled by ``jobId``."""

    jobId: str
    scanId: int | None = None
    source: str = "desktop"
    rootId: str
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
