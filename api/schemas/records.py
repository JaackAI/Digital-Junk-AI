"""Response schemas for data adapted from existing database records.

These mirror the shapes agreed in Milestone 2. They are only constructed by
the adapters in :mod:`api.adapters.records`; no endpoint mutates data in this
phase.
"""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel

from api.schemas.timestamps import ApiTimestamp

StorageCategory = Literal[
    "Images",
    "Video",
    "Audio",
    "Documents",
    "Archives",
    "Code",
    "Other",
]

ScanSource = Literal["desktop", "mobile"]
ScanStatus = Literal["completed", "partial", "failed", "running"]


class StorageByExtension(BaseModel):
    extension: str
    files: int
    sizeBytes: int


class StorageByCategory(BaseModel):
    category: StorageCategory
    files: int
    sizeBytes: int


class StorageSummary(BaseModel):
    totalFiles: int
    totalSizeBytes: int


class DuplicateSummary(BaseModel):
    duplicateGroupCount: int
    duplicateFileCount: int
    duplicateStorageBytes: int


class NearDuplicateSummary(BaseModel):
    nearDuplicateGroupCount: int
    nearDuplicateFileCount: int
    nearDuplicateStorageBytes: int


class DuplicateFile(BaseModel):
    id: int
    fileId: int
    filePath: str
    sizeBytes: int


class DuplicateGroup(BaseModel):
    id: int
    scanId: int
    fileHash: str
    fileCount: int
    totalSizeBytes: int
    duplicateSizeBytes: int
    createdAt: ApiTimestamp | None
    files: list[DuplicateFile] = []


class NearDuplicateFile(BaseModel):
    id: int
    fileId: int
    filePath: str
    sizeBytes: int
    perceptualHash: str
    similarityDistance: int


class NearDuplicateGroup(BaseModel):
    id: int
    scanId: int
    representativeHash: str
    fileCount: int
    totalSizeBytes: int
    duplicateSizeBytes: int
    similarityThreshold: int
    createdAt: ApiTimestamp | None
    files: list[NearDuplicateFile] = []


class ScanRecord(BaseModel):
    id: int
    source: ScanSource
    # Nullable label. For desktop records this is the stored directory string;
    # it is never presented as a phone path for mobile records.
    directoryPath: str | None
    locationLabel: str | None = None
    filesFound: int
    filesProcessed: int
    filesFailed: int
    totalSizeBytes: int
    status: ScanStatus
    startedAt: ApiTimestamp | None
    completedAt: ApiTimestamp | None
    # Historical value from the legacy columns, always timezone-unknown
    # unless the caller supplied an explicit zone.
    legacyStartedAt: ApiTimestamp | None = None


class FileRecord(BaseModel):
    id: int
    filePath: str
    fileName: str
    extension: str | None
    category: StorageCategory
    sizeBytes: int
    createdAt: ApiTimestamp | None
    modifiedAt: ApiTimestamp | None
    accessedAt: ApiTimestamp | None
    mimeType: str | None
