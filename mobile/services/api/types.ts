/**
 * TypeScript representations of the Digital Junk AI FastAPI contracts.
 *
 * Every type here is derived from the implemented backend schemas
 * (`api/schemas/*.py`) and the response shapes assembled in the routers
 * (`api/routers/meta.py`, `api/routers/mobile.py`). Nothing is speculative:
 * property names, nullability and enum values match the server exactly.
 *
 * Desktop and mobile scans are deliberately separate contracts:
 *   - desktop `ScanRecord` (see `@/types`) is served by `/api/scans`;
 *   - mobile `MobileScan` is served by `/api/mobile/scans`.
 * They share a status vocabulary only in part (mobile adds `ingesting`,
 * `cancelled` and `unknown`), so they are not merged here.
 */

/** Mirrors `api/schemas/timestamps.py::ApiTimestamp`. */
export type ApiTimestampKind =
  | 'utc'
  | 'naive_server_local'
  | 'device_reported';

export interface ApiTimestamp {
  /** The value exactly as stored/reported, never rewritten. */
  raw: string;
  /** Best-effort ISO rendering (equal to `raw` unless interpreted). */
  iso: string;
  kind: ApiTimestampKind;
  /** Only present when the offset is genuinely known. */
  offset: string | null;
  /** IANA zone when known/assumed; never inferred from the process. */
  zone: string | null;
  /** True when `zone` is a caller-supplied assumption, not recorded data. */
  assumedZone: boolean;
  /** Machine-readable explanation of how the value was derived. */
  resolution: string;
  /** Only populated for real instants (utc or explicitly interpreted). */
  epochMs: number | null;
}

/* -------------------------------------------------------------------------- */
/* Health & capabilities (`api/schemas/health.py`)                            */
/* -------------------------------------------------------------------------- */

/** `GET /api/health` — public liveness probe; minimal by design. */
export interface HealthResponse {
  status: string;
  version: string;
  bindScope: string;
  authRequired: boolean;
}

export interface UploadLimits {
  maxFiles: number;
  maxBytesPerFile: number;
  maxTotalBytes: number;
}

export interface TextExtractionFormats {
  txt: boolean;
  csv: boolean;
  pdfSelectableText: boolean;
  docx: boolean;
  xlsx: boolean;
}

export interface NearDuplicateProfile {
  algorithm: string;
  library: string;
  version: string;
  bitLength: number;
  hashSize: number;
  hashFormat: string;
  distanceMetric: string;
  threshold: number;
}

export interface MobileNearDuplicateCapability {
  available: boolean;
  reason: string | null;
}

export interface MobileCapabilities {
  metadataIngestion: boolean;
  deviceSha256Reported: boolean;
  serverSha256VerifiedOnUpload: boolean;
  perceptualHashGeneration: boolean;
  nearDuplicates: MobileNearDuplicateCapability;
  /** e.g. `"explicit_opt_in"`; the server owns this string. */
  contentUpload: string;
  contentRetentionDays: number;
}

/** `GET /api/capabilities` — requires authentication. */
export interface CapabilitiesResponse {
  /** Deprecated alias of `textExtraction`. */
  contentExtraction: boolean;
  /** Deprecated alias of `pdfOcrFallback`. */
  ocr: boolean;
  nearDuplicates: boolean;
  fixedNearDuplicateThreshold: number;
  uploadLimits: UploadLimits;
  authRequired: boolean;
  debug: boolean;
  /** Reported only when configured; not a claim about the process zone. */
  configuredServerTimeZone: string | null;
  textExtraction: boolean;
  textExtractionFormats: TextExtractionFormats;
  pdfOcrFallback: boolean;
  nearDuplicateProfile: NearDuplicateProfile;
  mobile: MobileCapabilities;
}

/* -------------------------------------------------------------------------- */
/* Mobile scans (`api/schemas/mobile.py`)                                      */
/* -------------------------------------------------------------------------- */

export type MobileScanStatus =
  | 'ingesting'
  | 'completed'
  | 'partial'
  | 'failed'
  | 'cancelled'
  | 'unknown';

/** `MobileScanResponse`. */
export interface MobileScan {
  scanId: number;
  clientScanId: string;
  /** Always `"mobile"` for mobile scans. */
  source: string;
  platform: string;
  appVersion: string | null;
  deviceLabel: string | null;
  status: MobileScanStatus;
  filesFound: number;
  filesIngested: number;
  filesFailed: number;
  totalSizeBytes: number;
  duplicateGroupCount: number;
  duplicateSizeBytes: number;
  nearDuplicateGroupCount: number;
  nearDuplicateSizeBytes: number;
  createdAt: ApiTimestamp | null;
  completedAt: ApiTimestamp | null;
}

/**
 * Pagination envelope shared by the Phase 6 list responses. The router always
 * populates these fields (falling back to `total` when paging is omitted), so
 * they are non-null in every emitted response.
 */
export interface PageEnvelope {
  limit: number;
  offset: number;
  total: number;
  hasMore: boolean;
}

/** `MobileScanListResponse`. */
export interface MobileScanListResponse extends PageEnvelope {
  scans: MobileScan[];
}

export type MobileUploadState =
  | 'metadata_only'
  | 'uploaded'
  | 'extracted'
  | 'failed';

/** `MobileAssetResponse`. */
export interface MobileAsset {
  assetId: number;
  clientAssetId: string;
  label: string;
  extension: string | null;
  mimeType: string | null;
  sizeBytes: number;
  sha256: string;
  /** Server-owned vocabulary (e.g. `"device_reported"`, `"server_verified"`). */
  hashSource: string;
  uploadState: MobileUploadState;
  modifiedAtDeviceMs: number | null;
  createdAtDeviceMs: number | null;
}

/** `MobileAssetListResponse`. */
export interface MobileAssetListResponse extends PageEnvelope {
  scanId: number;
  assets: MobileAsset[];
}

/**
 * `MobileAssetContentSummary`. Availability summary only; never carries the
 * extracted text itself.
 */
export interface MobileAssetContentSummary {
  available: boolean;
  /** Server-owned string; `"success"` only when text is present. */
  extractionStatus: string;
  characterCount: number;
  wordCount: number;
  extractedAt: ApiTimestamp | null;
  retentionExpiresAt: ApiTimestamp | null;
}

/** `MobileAssetDetailResponse` — asset fields plus a content summary. */
export interface MobileAssetDetail extends MobileAsset {
  content: MobileAssetContentSummary;
}

/**
 * Why content is (un)available. Mirrors `_content_state` in
 * `api/routers/mobile.py`.
 */
export type MobileContentReason =
  | 'available'
  | 'empty'
  | 'extraction_failed'
  | 'expired'
  | 'not_uploaded'
  | 'upload_failed'
  | 'not_extracted';

/** `MobileAssetContentResponse` — requires authentication. */
export interface MobileAssetContent {
  scanId: number;
  assetId: number;
  available: boolean;
  reason: MobileContentReason;
  extractionStatus: string;
  extractedText: string | null;
  characterCount: number;
  wordCount: number;
  truncated: boolean;
  extractedAt: ApiTimestamp | null;
  retentionExpiresAt: ApiTimestamp | null;
}

/* -------------------------------------------------------------------------- */
/* Mobile duplicates (`api/schemas/mobile.py`)                                 */
/* -------------------------------------------------------------------------- */

export interface MobileDuplicateAsset {
  assetId: number;
  label: string;
  sizeBytes: number;
  sha256: string;
}

export interface MobileDuplicateGroup {
  id: number;
  fileHash: string;
  fileCount: number;
  totalSizeBytes: number;
  duplicateSizeBytes: number;
  /** Kept as an empty array when `includeAssets` is false. */
  assets: MobileDuplicateAsset[];
}

/** `MobileDuplicateListResponse`. */
export interface MobileDuplicateListResponse extends PageEnvelope {
  scanId: number;
  groups: MobileDuplicateGroup[];
}

/* -------------------------------------------------------------------------- */
/* Mobile ingestion request/response types                                    */
/* -------------------------------------------------------------------------- */

/**
 * `CreateMobileScanRequest` (`api/schemas/mobile.py`). Device ids are opaque and
 * used only for idempotency. The backend rejects unknown fields.
 */
export interface CreateMobileScanRequest {
  clientScanId: string;
  platform: string;
  appVersion?: string | null;
  deviceLabel?: string | null;
}

/** `MobileAssetInput` — API-safe metadata only; no URIs or paths. */
export interface MobileAssetInput {
  clientAssetId: string;
  label: string;
  extension: string | null;
  mimeType: string | null;
  sizeBytes: number;
  sha256: string;
  modifiedAtDeviceMs: number | null;
  createdAtDeviceMs: number | null;
}

/** `MobileAssetBatchRequest` — at most 500 assets. */
export interface MobileAssetBatchRequest {
  assets: MobileAssetInput[];
}

/** `MobileAssetBatchResult`. */
export interface MobileAssetBatchResult {
  scanId: number;
  inserted: number;
  duplicatesIgnored: number;
  filesFound: number;
  filesIngested: number;
  filesFailed: number;
  totalSizeBytes: number;
}

/**
 * `UploadTicketRequest`. The only accepted purpose is `content_extraction`,
 * which is why content upload is always explicit opt-in.
 */
export interface IssueUploadTicketRequest {
  purpose: 'content_extraction';
}

/** `UploadTicketResponse`. Short-lived and single-use; never persisted. */
export interface MobileUploadTicket {
  ticket: string;
  scanId: number;
  assetId: number;
  purpose: string;
  expiresAt: ApiTimestamp;
}

/**
 * `UploadResponse`. `extractionStatus` is the server's own verdict; the mobile
 * client never upgrades it (and the response exposes no per-file OCR method).
 */
export interface MobileUploadResponse {
  scanId: number;
  assetId: number;
  uploadState: string;
  hashSource: string;
  extractionStatus: string;
  characterCount: number;
  wordCount: number;
}

/* -------------------------------------------------------------------------- */
/* Query parameter types (validated by `api/security/mobile_query.py`)         */
/* -------------------------------------------------------------------------- */

export type MobileSearchIn = 'label' | 'extension' | 'content' | 'all';
export type MobileAssetSort = 'assetId' | 'size' | 'label';
export type SortOrder = 'asc' | 'desc';

export interface ListScansQuery {
  limit?: number;
  offset?: number;
  status?: Exclude<MobileScanStatus, 'unknown'>;
  platform?: string;
  clientScanId?: string;
}

export interface ListAssetsQuery {
  limit?: number;
  offset?: number;
  q?: string;
  searchIn?: MobileSearchIn;
  uploadState?: MobileUploadState;
  /** Must be a dot followed by 1–15 lowercase letters/digits (e.g. `.jpg`). */
  extension?: string;
  minSizeBytes?: number;
  maxSizeBytes?: number;
  sort?: MobileAssetSort;
  order?: SortOrder;
}

export interface ListDuplicatesQuery {
  limit?: number;
  offset?: number;
  includeAssets?: boolean;
  minFileCount?: number;
}

export interface GetAssetContentQuery {
  /** 1–200000; the server caps the returned text length. */
  maxCharacters?: number;
}
