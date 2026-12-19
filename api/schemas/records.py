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
# ``unknown`` is a safe fallback: an unrecognised stored status is never
# reported as a successful ``completed`` scan.
ScanStatus = Literal["completed", "partial", "failed", "running", "unknown"]


class StorageByExtension(BaseModel):
    extension: str
    files: int
    sizeBytes: int


class StorageByCategory(BaseModel):
    category: StorageCategory
    files: int
    sizeBytes: int


class StorageSummary(BaseModel):
    """Mirrors the mobile ``StorageSummary`` contract.

    Totals come from the storage tables; duplicate/near-duplicate counts come
    from the existing summary methods. Nothing is fabricated: absent counters
    are zero.
    """

    totalFiles: int = 0
    totalSizeBytes: int = 0
    fileTypes: int = 0
    duplicateGroups: int = 0
    duplicateFiles: int = 0
    recoverableBytes: int = 0
    nearDuplicateGroups: int = 0
    nearDuplicateFiles: int = 0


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
    fileName: str
    sizeBytes: int
    # Not stored on duplicate_files; enriched only when known, else null.
    modifiedAt: ApiTimestamp | None = None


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
    groupId: int
    scanId: int
    representativeHash: str
    fileCount: int
    totalSizeBytes: int
    duplicateSizeBytes: int
    threshold: int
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
    # The status exactly as stored, when it did not match a known value.
    rawStatus: str | None = None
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
