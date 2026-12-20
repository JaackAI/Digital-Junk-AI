/**
 * Pure scan-session model, persistence format and helpers.
 *
 * A session is the durable record of one user-initiated scan. It owns the
 * stable device identifiers (`clientScanId`, every `clientAssetId`) and the
 * write-ahead state needed to survive an app restart between batch requests.
 *
 * Privacy boundary:
 *   - `metadata` is the only part of an asset that may reach the API.
 *   - `localUri` / `localRelativePath` exist only in this local record (and in
 *     the stored JSON). `toMobileAssetInput` never copies them and tests assert
 *     that serialised payloads contain no URI or path.
 *
 * This module imports no native modules so it can be unit-tested in node:test.
 */

import type { MobileAssetInput, MobileScanStatus } from '@/services/api/types';

import {
  isValidClientAssetId,
  isValidSha256,
  type DeviceFileMetadata,
} from './deviceFileMetadata.ts';

/** Bumped only for an incompatible on-disk shape. Stored key carries the same. */
export const SCAN_SESSION_VERSION = 1;

/**
 * Per-scan upload consent. Stored in the session (never in global settings) so
 * a restart can honour exactly what the user agreed to for this scan.
 */
export type UploadConsent = 'not_requested' | 'granted' | 'declined';

/** The only content-upload purpose the backend accepts. */
export type UploadScope = 'content_extraction';

/**
 * Durable per-asset upload status.
 *
 * `uploading` is a write-ahead marker: it is persisted before a ticket is
 * requested. States in `BLOCKING_UPLOAD_STATES` (see `uploadPlan.ts`) prevent
 * finalization; everything else is either confirmed or an honest, settled skip.
 */
export type UploadAssetState =
  | 'not_selected'
  | 'pending'
  | 'uploading'
  | 'extracted'
  | 'no_text'
  | 'uploaded_expired'
  | 'verification_failed'
  | 'extraction_failed'
  | 'interrupted'
  | 'unresolved'
  | 'skipped_unsupported'
  | 'skipped_size_unknown'
  | 'skipped_oversize'
  | 'skipped_unresolved';

/** Maximum assets per ingest request, enforced by the backend. */
export const MAX_BATCH_SIZE = 500;

/**
 * Coarse lifecycle of a scan. Every value is shown to the user verbatim, so the
 * names deliberately describe what is actually happening (no fabricated
 * percentages and no "completed" until the backend confirms it).
 */
export type ScanPhase =
  | 'idle'
  | 'folder_selection'
  | 'discovery'
  | 'discovered'
  | 'empty'
  | 'creating_scan'
  | 'registration'
  | 'awaiting_consent'
  | 'uploading'
  | 'waiting_for_reconciliation'
  | 'finalizing'
  | 'cancelling'
  | 'completed'
  | 'partial'
  | 'failed'
  | 'cancelled'
  | 'unknown'
  | 'auth_required'
  | 'interrupted';

export type BatchState = 'pending' | 'sent' | 'confirmed';

export interface ScanSessionAsset {
  /** Opaque, stable for the lifetime of the scan. */
  clientAssetId: string;
  /** API-safe metadata only. */
  metadata: DeviceFileMetadata;
  /** LOCAL ONLY. Never serialise into an API request. */
  localUri: string;
  /** LOCAL ONLY, relative to the picked folder. */
  localRelativePath: string;
  batchIndex: number;
  /** Server id resolved by reconciliation; null until the server is consulted. */
  serverAssetId: number | null;
  /** Durable upload lifecycle state (see `UploadAssetState`). */
  uploadState: UploadAssetState;
  /** Machine-readable explanation of the current upload state; never a path. */
  uploadReason: string | null;
  /** Persisted so a restart cannot reset the bounded retry budget. */
  uploadAttempts: number;
}

export interface ScanSessionBatch {
  index: number;
  /** Ordered, stable asset ids that make up this batch. */
  assetIds: string[];
  state: BatchState;
  attempt: number;
}

export interface LocalDiscoveryFailure {
  label: string;
  /** LOCAL ONLY. */
  relativePath: string;
  reason: string;
  message: string;
}

export interface LocalSkippedEntry {
  label: string;
  /** LOCAL ONLY. */
  relativePath: string;
  reason: string;
  message: string;
}

export interface ScanSessionError {
  code: string;
  message: string;
}

export interface ScanSession {
  version: number;
  clientScanId: string;
  /** Mirrors the controller phase so a restart resumes honestly. */
  status: ScanPhase;
  createdAtMs: number;
  updatedAtMs: number;
  /** LOCAL ONLY: picked folder display name. */
  folderLabel: string;
  /** LOCAL ONLY: picked folder URI. */
  folderUri: string;
  /** Set once the backend scan exists; null before creation. */
  backendScanId: number | null;
  backendStatus: MobileScanStatus | null;
  /** Last backend-reported counters; null until the backend has answered. */
  backendFilesFound: number | null;
  backendFilesIngested: number | null;
  backendFilesFailed: number | null;
  /** A cancellation was requested but not necessarily confirmed yet. */
  cancelRequested: boolean;
  /** Per-scan content-upload consent; defaults to not requested. */
  uploadConsent: UploadConsent;
  /** When consent was granted/declined; null when never asked. */
  uploadConsentAtMs: number | null;
  /** What the consent covers; null unless consent was granted. */
  uploadScope: UploadScope | null;
  assets: ScanSessionAsset[];
  batches: ScanSessionBatch[];
  localFailures: LocalDiscoveryFailure[];
  skipped: LocalSkippedEntry[];
  directoriesVisited: number;
  hashedFiles: number;
  truncated: boolean;
  error: ScanSessionError | null;
}

export interface ScanLimits {
  maxFiles: number;
  maxBytesPerFile: number;
  maxTotalBytes: number;
}

export interface DiscoverySnapshotInput {
  folderUri: string;
  folderLabel: string;
  assets: { metadata: DeviceFileMetadata; local: { uri: string; relativePath: string } }[];
  failures: { label: string; relativePath: string; reason: string; message: string }[];
  skipped: { label: string; relativePath: string; reason: string; message: string }[];
  directoriesVisited: number;
  hashedFiles: number;
  truncated: boolean;
}

export interface BuildSessionInput {
  clientScanId: string;
  nowMs: number;
  discovery: DiscoverySnapshotInput;
  batchSize?: number;
}

/** The terminal phases: nothing further can be done to the scan. */
const TERMINAL_PHASES: ReadonlySet<ScanPhase> = new Set([
  'completed',
  'partial',
  'failed',
  'cancelled',
  'unknown',
  'empty',
]);

/** Phases from which a persisted session can be resumed on restart. */
const RESUMABLE_PHASES: ReadonlySet<ScanPhase> = new Set([
  'discovered',
  'creating_scan',
  'registration',
  'awaiting_consent',
  'uploading',
  'waiting_for_reconciliation',
  'finalizing',
  'cancelling',
  'interrupted',
  'auth_required',
]);

export function isTerminalPhase(phase: ScanPhase): boolean {
  return TERMINAL_PHASES.has(phase);
}

export function isResumablePhase(phase: ScanPhase): boolean {
  return RESUMABLE_PHASES.has(phase);
}

/** Phases during which a cancellation can meaningfully be requested. */
export function isActivePhase(phase: ScanPhase): boolean {
  return (
    phase === 'folder_selection' ||
    phase === 'discovery' ||
    phase === 'discovered' ||
    phase === 'creating_scan' ||
    phase === 'registration' ||
    phase === 'awaiting_consent' ||
    phase === 'uploading' ||
    phase === 'waiting_for_reconciliation' ||
    phase === 'finalizing'
  );
}

/** Map a backend scan status to the phase we are allowed to report. */
export function phaseForBackendStatus(status: MobileScanStatus): ScanPhase {
  switch (status) {
    case 'completed':
      return 'completed';
    case 'partial':
      return 'partial';
    case 'cancelled':
      return 'cancelled';
    case 'failed':
      return 'failed';
    // `unknown` and `ingesting` are never reported as terminal success. An
    // unrecognised stored status stays honestly `unknown`, not `failed`.
    case 'unknown':
      return 'unknown';
    case 'ingesting':
    default:
      return 'registration';
  }
}

/** Build the ordered batches (≤ 500) for a set of assets. */
export function buildBatches(
  assets: ScanSessionAsset[],
  batchSize: number = MAX_BATCH_SIZE
): ScanSessionBatch[] {
  const size = Math.max(1, Math.min(MAX_BATCH_SIZE, Math.floor(batchSize)));
  const batches: ScanSessionBatch[] = [];
  for (let start = 0; start < assets.length; start += size) {
    const assetIds = assets
      .slice(start, start + size)
      .map((asset) => asset.clientAssetId);
    batches.push({
      index: batches.length,
      assetIds,
      state: 'pending',
      attempt: 0,
    });
  }
  return batches;
}

/**
 * Turn a completed discovery into a persisted session. Asset order and every
 * `clientAssetId` come straight from discovery and are never regenerated.
 */
export function buildScanSession(input: BuildSessionInput): ScanSession {
  const batchSize = input.batchSize ?? MAX_BATCH_SIZE;
  const assets: ScanSessionAsset[] = input.discovery.assets.map((asset, index) => ({
    clientAssetId: asset.metadata.clientAssetId,
    metadata: asset.metadata,
    localUri: asset.local.uri,
    localRelativePath: asset.local.relativePath,
    batchIndex: Math.floor(index / batchSize),
    serverAssetId: null,
    uploadState: 'not_selected',
    uploadReason: null,
    uploadAttempts: 0,
  }));

  return {
    version: SCAN_SESSION_VERSION,
    clientScanId: input.clientScanId,
    status: assets.length > 0 ? 'discovered' : 'empty',
    createdAtMs: input.nowMs,
    updatedAtMs: input.nowMs,
    folderLabel: input.discovery.folderLabel,
    folderUri: input.discovery.folderUri,
    backendScanId: null,
    backendStatus: null,
    backendFilesFound: null,
    backendFilesIngested: null,
    backendFilesFailed: null,
    cancelRequested: false,
    uploadConsent: 'not_requested',
    uploadConsentAtMs: null,
    uploadScope: null,
    assets,
    batches: buildBatches(assets, batchSize),
    localFailures: input.discovery.failures.map((failure) => ({ ...failure })),
    skipped: input.discovery.skipped.map((entry) => ({ ...entry })),
    directoriesVisited: input.discovery.directoriesVisited,
    hashedFiles: input.discovery.hashedFiles,
    truncated: input.discovery.truncated,
    error: null,
  };
}

/**
 * API-safe projection of one asset. Deliberately constructs a fresh object so a
 * local URI or relative path can never ride along.
 */
export function toMobileAssetInput(metadata: DeviceFileMetadata): MobileAssetInput {
  return {
    clientAssetId: metadata.clientAssetId,
    label: metadata.label,
    extension: metadata.extension,
    mimeType: metadata.mimeType,
    sizeBytes: metadata.sizeBytes,
    sha256: metadata.sha256,
    modifiedAtDeviceMs: metadata.modifiedAtDeviceMs,
    createdAtDeviceMs: metadata.createdAtDeviceMs,
  };
}

export function assetInputsForBatch(
  session: ScanSession,
  batch: ScanSessionBatch
): MobileAssetInput[] {
  const byId = new Map(session.assets.map((asset) => [asset.clientAssetId, asset]));
  const inputs: MobileAssetInput[] = [];
  for (const id of batch.assetIds) {
    const asset = byId.get(id);
    if (!asset) {
      throw new Error('Session batch references an unknown asset.');
    }
    inputs.push(toMobileAssetInput(asset.metadata));
  }
  return inputs;
}

/** Count assets whose batch has been confirmed by the backend. */
export function countConfirmedAssets(session: ScanSession): number {
  const confirmed = new Set<string>();
  for (const batch of session.batches) {
    if (batch.state === 'confirmed') {
      for (const id of batch.assetIds) {
        confirmed.add(id);
      }
    }
  }
  return confirmed.size;
}

export function countConfirmedBatches(session: ScanSession): number {
  return session.batches.filter((batch) => batch.state === 'confirmed').length;
}

/**
 * Pre-flight check against the backend's advertised limits. Returns an honest
 * message (never a path) when the discovery cannot be registered at all.
 */
export function describeLimitViolation(
  assets: ScanSessionAsset[],
  limits: ScanLimits
): string | null {
  if (assets.length > limits.maxFiles) {
    return `This folder contains ${assets.length} files, which exceeds the backend limit of ${limits.maxFiles}.`;
  }
  let total = 0;
  for (const asset of assets) {
    if (asset.metadata.sizeBytes > limits.maxBytesPerFile) {
      return 'At least one file exceeds the backend per-file size limit.';
    }
    total += asset.metadata.sizeBytes;
  }
  if (total > limits.maxTotalBytes) {
    return 'The selected files exceed the backend total size limit.';
  }
  return null;
}

/* -------------------------------------------------------------------------- */
/* Persistence format                                                         */
/* -------------------------------------------------------------------------- */

export function serializeScanSession(session: ScanSession): string {
  return JSON.stringify(session);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

const PHASES: ReadonlySet<string> = new Set<ScanPhase>([
  'idle',
  'folder_selection',
  'discovery',
  'discovered',
  'empty',
  'creating_scan',
  'registration',
  'awaiting_consent',
  'uploading',
  'waiting_for_reconciliation',
  'finalizing',
  'cancelling',
  'completed',
  'partial',
  'failed',
  'cancelled',
  'auth_required',
  'interrupted',
]);

const BACKEND_STATUSES: ReadonlySet<string> = new Set<MobileScanStatus>([
  'ingesting',
  'completed',
  'partial',
  'failed',
  'cancelled',
  'unknown',
]);

const BATCH_STATES: ReadonlySet<string> = new Set<BatchState>([
  'pending',
  'sent',
  'confirmed',
]);

const UPLOAD_CONSENTS: ReadonlySet<string> = new Set<UploadConsent>([
  'not_requested',
  'granted',
  'declined',
]);

const UPLOAD_SCOPES: ReadonlySet<string> = new Set<UploadScope>(['content_extraction']);

const UPLOAD_STATES: ReadonlySet<string> = new Set<UploadAssetState>([
  'not_selected',
  'pending',
  'uploading',
  'extracted',
  'no_text',
  'uploaded_expired',
  'verification_failed',
  'extraction_failed',
  'interrupted',
  'unresolved',
  'skipped_unsupported',
  'skipped_size_unknown',
  'skipped_oversize',
  'skipped_unresolved',
]);

function parseFailure(value: unknown): LocalDiscoveryFailure | null {
  if (!isRecord(value)) {
    return null;
  }
  const { label, relativePath, reason, message } = value;
  if (
    typeof label !== 'string' ||
    typeof relativePath !== 'string' ||
    typeof reason !== 'string' ||
    typeof message !== 'string'
  ) {
    return null;
  }
  return { label, relativePath, reason, message };
}

function parseMetadata(value: unknown): DeviceFileMetadata | null {
  if (!isRecord(value)) {
    return null;
  }
  const {
    clientAssetId,
    label,
    extension,
    mimeType,
    sizeBytes,
    sha256,
    modifiedAtDeviceMs,
    createdAtDeviceMs,
  } = value;
  if (typeof clientAssetId !== 'string' || !isValidClientAssetId(clientAssetId)) {
    return null;
  }
  if (typeof label !== 'string' || label.length === 0) {
    return null;
  }
  if (extension !== null && typeof extension !== 'string') {
    return null;
  }
  if (mimeType !== null && typeof mimeType !== 'string') {
    return null;
  }
  if (!isFiniteNonNegativeInteger(sizeBytes)) {
    return null;
  }
  if (typeof sha256 !== 'string' || !isValidSha256(sha256)) {
    return null;
  }
  const timestampOk = (candidate: unknown): candidate is number | null =>
    candidate === null || isFiniteNonNegativeInteger(candidate);
  if (!timestampOk(modifiedAtDeviceMs) || !timestampOk(createdAtDeviceMs)) {
    return null;
  }
  return {
    clientAssetId,
    label,
    extension,
    mimeType,
    sizeBytes,
    sha256,
    modifiedAtDeviceMs,
    createdAtDeviceMs,
  };
}

function parseAsset(value: unknown): ScanSessionAsset | null {
  if (!isRecord(value)) {
    return null;
  }
  const metadata = parseMetadata(value.metadata);
  if (!metadata) {
    return null;
  }
  const { clientAssetId, localUri, localRelativePath, batchIndex } = value;
  if (typeof clientAssetId !== 'string' || clientAssetId !== metadata.clientAssetId) {
    return null;
  }
  if (typeof localUri !== 'string' || typeof localRelativePath !== 'string') {
    return null;
  }
  if (!isFiniteNonNegativeInteger(batchIndex)) {
    return null;
  }
  // Additive upload fields: absent in Stage 5 records, defaulted here so those
  // sessions still load. A present but invalid value rejects the whole record.
  const uploadState = value.uploadState === undefined ? 'not_selected' : value.uploadState;
  if (typeof uploadState !== 'string' || !UPLOAD_STATES.has(uploadState)) {
    return null;
  }
  const uploadReason = value.uploadReason === undefined ? null : value.uploadReason;
  if (uploadReason !== null && typeof uploadReason !== 'string') {
    return null;
  }
  const uploadAttempts = value.uploadAttempts === undefined ? 0 : value.uploadAttempts;
  if (!isFiniteNonNegativeInteger(uploadAttempts)) {
    return null;
  }
  const serverAssetId = value.serverAssetId === undefined ? null : value.serverAssetId;
  if (serverAssetId !== null && !isFiniteNonNegativeInteger(serverAssetId)) {
    return null;
  }
  return {
    clientAssetId,
    metadata,
    localUri,
    localRelativePath,
    batchIndex,
    serverAssetId,
    uploadState: uploadState as UploadAssetState,
    uploadReason,
    uploadAttempts,
  };
}

function parseBatch(value: unknown): ScanSessionBatch | null {
  if (!isRecord(value)) {
    return null;
  }
  const { index, assetIds, state, attempt } = value;
  if (!isFiniteNonNegativeInteger(index)) {
    return null;
  }
  if (!Array.isArray(assetIds) || assetIds.length === 0) {
    return null;
  }
  if (!assetIds.every((id) => typeof id === 'string' && id.length > 0)) {
    return null;
  }
  if (typeof state !== 'string' || !BATCH_STATES.has(state)) {
    return null;
  }
  if (!isFiniteNonNegativeInteger(attempt)) {
    return null;
  }
  return { index, assetIds: [...assetIds] as string[], state: state as BatchState, attempt };
}

/**
 * Safely parse a persisted session. Any malformed, unsupported-version or
 * internally inconsistent record yields `null`; this never throws and never
 * partially trusts untrusted JSON.
 */
export function parseScanSession(raw: string): ScanSession | null {
  let candidate: unknown;
  try {
    candidate = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(candidate)) {
    return null;
  }
  if (candidate.version !== SCAN_SESSION_VERSION) {
    return null;
  }
  const {
    clientScanId,
    status,
    createdAtMs,
    updatedAtMs,
    folderLabel,
    folderUri,
    backendScanId,
    backendStatus,
    backendFilesFound,
    backendFilesIngested,
    backendFilesFailed,
    cancelRequested,
    uploadConsent,
    uploadConsentAtMs,
    uploadScope,
    assets,
    batches,
    localFailures,
    skipped,
    directoriesVisited,
    hashedFiles,
    truncated,
    error,
  } = candidate;

  if (typeof clientScanId !== 'string' || clientScanId.trim().length === 0) {
    return null;
  }
  if (typeof status !== 'string' || !PHASES.has(status)) {
    return null;
  }
  if (!isFiniteNonNegativeInteger(createdAtMs) || !isFiniteNonNegativeInteger(updatedAtMs)) {
    return null;
  }
  if (typeof folderLabel !== 'string' || typeof folderUri !== 'string') {
    return null;
  }
  if (backendScanId !== null && !isFiniteNonNegativeInteger(backendScanId)) {
    return null;
  }
  if (backendStatus !== null) {
    if (typeof backendStatus !== 'string' || !BACKEND_STATUSES.has(backendStatus)) {
      return null;
    }
  }
  // Absent counters (older record or a scan the backend never answered) are
  // normalised to null rather than rejected, so an interrupted session is not
  // discarded. A present but invalid value is still rejected.
  const optionalCounter = (value: unknown): number | null => {
    if (value === null || value === undefined) {
      return null;
    }
    return isFiniteNonNegativeInteger(value) ? value : NaN;
  };
  const resolvedFound = optionalCounter(backendFilesFound);
  const resolvedIngested = optionalCounter(backendFilesIngested);
  const resolvedFailed = optionalCounter(backendFilesFailed);
  if (
    Number.isNaN(resolvedFound) ||
    Number.isNaN(resolvedIngested) ||
    Number.isNaN(resolvedFailed)
  ) {
    return null;
  }
  if (typeof cancelRequested !== 'boolean') {
    return null;
  }
  // Upload consent is additive: Stage 5 records had none, so absent values are
  // normalised rather than rejected (metadata-only stays the default).
  const resolvedConsent =
    uploadConsent === undefined ? 'not_requested' : uploadConsent;
  if (typeof resolvedConsent !== 'string' || !UPLOAD_CONSENTS.has(resolvedConsent)) {
    return null;
  }
  const resolvedConsentAt =
    uploadConsentAtMs === undefined ? null : uploadConsentAtMs;
  if (resolvedConsentAt !== null && !isFiniteNonNegativeInteger(resolvedConsentAt)) {
    return null;
  }
  const resolvedScope = uploadScope === undefined ? null : uploadScope;
  if (resolvedScope !== null) {
    if (typeof resolvedScope !== 'string' || !UPLOAD_SCOPES.has(resolvedScope)) {
      return null;
    }
  }
  if (!isFiniteNonNegativeInteger(directoriesVisited) || !isFiniteNonNegativeInteger(hashedFiles)) {
    return null;
  }
  if (typeof truncated !== 'boolean') {
    return null;
  }
  if (!Array.isArray(assets) || !Array.isArray(batches)) {
    return null;
  }

  const parsedAssets: ScanSessionAsset[] = [];
  for (const item of assets) {
    const asset = parseAsset(item);
    if (!asset) {
      return null;
    }
    parsedAssets.push(asset);
  }

  const ids = new Set(parsedAssets.map((asset) => asset.clientAssetId));
  if (ids.size !== parsedAssets.length) {
    return null;
  }

  const parsedBatches: ScanSessionBatch[] = [];
  for (const item of batches) {
    const batch = parseBatch(item);
    if (!batch) {
      return null;
    }
    if (!batch.assetIds.every((id) => ids.has(id))) {
      return null;
    }
    parsedBatches.push(batch);
  }

  const parsedFailures: LocalDiscoveryFailure[] = [];
  if (!Array.isArray(localFailures)) {
    return null;
  }
  for (const item of localFailures) {
    const failure = parseFailure(item);
    if (!failure) {
      return null;
    }
    parsedFailures.push(failure);
  }

  const parsedSkipped: LocalSkippedEntry[] = [];
  if (!Array.isArray(skipped)) {
    return null;
  }
  for (const item of skipped) {
    const entry = parseFailure(item);
    if (!entry) {
      return null;
    }
    parsedSkipped.push(entry);
  }

  let parsedError: ScanSessionError | null = null;
  if (error !== null) {
    if (!isRecord(error) || typeof error.code !== 'string' || typeof error.message !== 'string') {
      return null;
    }
    parsedError = { code: error.code, message: error.message };
  }

  return {
    version: SCAN_SESSION_VERSION,
    clientScanId,
    status: status as ScanPhase,
    createdAtMs,
    updatedAtMs,
    folderLabel,
    folderUri,
    backendScanId,
    backendStatus: backendStatus as MobileScanStatus | null,
    backendFilesFound: resolvedFound,
    backendFilesIngested: resolvedIngested,
    backendFilesFailed: resolvedFailed,
    cancelRequested,
    uploadConsent: resolvedConsent as UploadConsent,
    uploadConsentAtMs: resolvedConsentAt,
    uploadScope: resolvedScope as UploadScope | null,
    assets: parsedAssets,
    batches: parsedBatches,
    localFailures: parsedFailures,
    skipped: parsedSkipped,
    directoriesVisited,
    hashedFiles,
    truncated,
    error: parsedError,
  };
}
