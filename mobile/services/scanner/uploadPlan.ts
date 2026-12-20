/**
 * Pure upload planning, reconciliation and honesty rules.
 *
 * This module owns every decision that can be made without I/O:
 *   - which assets may be uploaded (consent, extension, size, zero-byte);
 *   - how a server asset-detail response maps to a durable local state;
 *   - how a raw upload HTTP response is classified (success, terminal
 *     verification failure, retryable, ambiguous);
 *   - when finalization must be blocked;
 *   - the plain-language copy shown to the user.
 *
 * It imports no native module and performs no network access, so it is fully
 * unit-testable under node:test. The authoritative server contract lives in
 * `api/routers/mobile.py` (`_content_state`, `_content_summary`) and
 * `api/schemas/mobile.py` (`MobileAssetDetailResponse`).
 */

import type {
  MobileAssetDetail,
  MobileUploadResponse,
} from '@/services/api/types';

import { isValidSha256 } from './deviceFileMetadata.ts';
import type {
  ScanSession,
  ScanSessionAsset,
  UploadAssetState,
  UploadConsent,
} from './scanSession.ts';

/* -------------------------------------------------------------------------- */
/* Constants                                                                  */
/* -------------------------------------------------------------------------- */

/** Extensions the backend can extract text from (`api/uploads.py`). */
export const SUPPORTED_CONTENT_EXTENSIONS: ReadonlySet<string> = new Set([
  '.txt',
  '.pdf',
  '.docx',
  '.csv',
  '.xlsx',
]);

/**
 * SHA-256 of the empty byte string. A file that hashed to this really was empty
 * when hashed; that is a client fact only. Whether it yields text is decided by
 * the backend after the normal upload workflow.
 */
export const EMPTY_SHA256 =
  'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

/** Attempts per asset before parking it as `unresolved`. 1 try + 2 retries. */
export const MAX_ASSET_UPLOAD_ATTEMPTS = 3;

/** States that are finished for this scan; no automatic action remains. */
const SETTLED_UPLOAD_STATES: ReadonlySet<UploadAssetState> = new Set([
  'extracted',
  'no_text',
  'uploaded_expired',
  'verification_failed',
  'extraction_failed',
  'skipped_unsupported',
  'skipped_size_unknown',
  'skipped_oversize',
  'skipped_unresolved',
  // `not_selected` is settled when consent was not granted (metadata-only).
  'not_selected',
]);

/**
 * States that prevent finalization: the local view is not yet confirmed and a
 * retry (or explicit user decision) is still possible.
 */
const BLOCKING_UPLOAD_STATES: ReadonlySet<UploadAssetState> = new Set([
  'pending',
  'uploading',
  'unresolved',
  'interrupted',
]);

/** States an automatic attempt may start from. */
const RETRYABLE_UPLOAD_STATES: ReadonlySet<UploadAssetState> = new Set([
  'not_selected',
  'pending',
  'unresolved',
  'interrupted',
  'extraction_failed',
]);

/* -------------------------------------------------------------------------- */
/* Consent                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * Apply a per-scan consent decision to the session. Upload plan state is not
 * touched here: the controller re-plans after consent, so a declined scan keeps
 * every asset metadata-only and never requests a ticket.
 */
export function applyUploadConsent(
  session: ScanSession,
  consent: UploadConsent,
  nowMs: number
): ScanSession {
  if (consent === 'not_requested') {
    return {
      ...session,
      uploadConsent: 'not_requested',
      uploadConsentAtMs: null,
      uploadScope: null,
    };
  }
  return {
    ...session,
    uploadConsent: consent,
    uploadConsentAtMs: nowMs,
    uploadScope: consent === 'granted' ? 'content_extraction' : null,
  };
}

/** True only when the persisted consent allows bytes to leave the device. */
export function hasUploadConsent(session: ScanSession): boolean {
  return (
    session.uploadConsent === 'granted' &&
    session.uploadScope === 'content_extraction'
  );
}

/* -------------------------------------------------------------------------- */
/* Eligibility                                                                */
/* -------------------------------------------------------------------------- */

export type UploadEligibilityReason =
  | 'consent_not_granted'
  | 'eligible'
  | 'eligible_zero_byte'
  | 'unsupported_extension'
  | 'oversize'
  | 'size_unknown'
  | 'attempts_exhausted';

export interface UploadEligibility {
  eligible: boolean;
  state: UploadAssetState;
  reason: UploadEligibilityReason;
}

export interface EligibilityOptions {
  maxBytesPerFile: number;
  consent: UploadConsent;
  maxAttempts?: number;
}

/** True only for exactly the empty-string digest (case-insensitive). */
export function isEmptySha256(sha256: string): boolean {
  return typeof sha256 === 'string' && sha256.toLowerCase() === EMPTY_SHA256;
}

/**
 * Decide whether one asset may start an upload attempt.
 *
 * Zero-byte handling: only the empty digest proves the file was empty when
 * hashed. Such a file is eligible and uploaded as an empty body — `no_text` is
 * never claimed locally. A reported size of 0 with a non-empty digest means the
 * provider did not report a trustworthy size; uploading would trigger the
 * server's terminal size mismatch, so it is skipped instead.
 */
export function classifyUploadEligibility(
  asset: ScanSessionAsset,
  options: EligibilityOptions
): UploadEligibility {
  if (options.consent !== 'granted') {
    return { eligible: false, state: 'not_selected', reason: 'consent_not_granted' };
  }

  const maxAttempts = options.maxAttempts ?? MAX_ASSET_UPLOAD_ATTEMPTS;
  if (asset.uploadAttempts >= maxAttempts) {
    return { eligible: false, state: 'unresolved', reason: 'attempts_exhausted' };
  }

  const extension = asset.metadata.extension;
  if (!extension || !SUPPORTED_CONTENT_EXTENSIONS.has(extension)) {
    return {
      eligible: false,
      state: 'skipped_unsupported',
      reason: 'unsupported_extension',
    };
  }

  if (asset.metadata.sizeBytes > options.maxBytesPerFile) {
    return { eligible: false, state: 'skipped_oversize', reason: 'oversize' };
  }

  if (asset.metadata.sizeBytes === 0) {
    if (!isValidSha256(asset.metadata.sha256) || !isEmptySha256(asset.metadata.sha256)) {
      return {
        eligible: false,
        state: 'skipped_size_unknown',
        reason: 'size_unknown',
      };
    }
    return { eligible: true, state: 'pending', reason: 'eligible_zero_byte' };
  }

  return { eligible: true, state: 'pending', reason: 'eligible' };
}

/* -------------------------------------------------------------------------- */
/* State predicates                                                           */
/* -------------------------------------------------------------------------- */

export function isSettledUploadState(state: UploadAssetState): boolean {
  return SETTLED_UPLOAD_STATES.has(state);
}

export function isBlockingUploadState(state: UploadAssetState): boolean {
  return BLOCKING_UPLOAD_STATES.has(state);
}

export function isRetryableUploadState(state: UploadAssetState): boolean {
  return RETRYABLE_UPLOAD_STATES.has(state);
}

/** Finalization is allowed only when no asset is pending, uploading or unresolved. */
export function canFinalizeWithUploads(session: ScanSession): boolean {
  return session.assets.every((asset) => !isBlockingUploadState(asset.uploadState));
}

/** Assets an automatic pass may still work on. */
export function remainingUploadCandidates(session: ScanSession): ScanSessionAsset[] {
  return session.assets.filter(
    (asset) =>
      isRetryableUploadState(asset.uploadState) &&
      asset.uploadAttempts < MAX_ASSET_UPLOAD_ATTEMPTS
  );
}

/**
 * Explicit "finish without these files": the user accepts that unresolved
 * assets stay metadata-only. This is the only way to finalize past a blocked
 * upload, and it never claims the files were extracted.
 */
export function markBlockingAssetsSkipped(session: ScanSession): ScanSession {
  return {
    ...session,
    assets: session.assets.map((asset) =>
      isBlockingUploadState(asset.uploadState)
        ? {
            ...asset,
            uploadState: 'skipped_unresolved',
            uploadReason: 'user_excluded_unresolved',
          }
        : asset
    ),
  };
}

/* -------------------------------------------------------------------------- */
/* Reconciliation                                                             */
/* -------------------------------------------------------------------------- */

export interface ReconcileResult {
  /** A durable local state derived from the server's own verdict. */
  state: UploadAssetState;
  reason: string;
}

/**
 * Map an authoritative asset-detail response to a durable local state.
 *
 * `uploadState === 'extracted'` is deliberately not trusted on its own: the
 * backend can report `not_extracted` for an inconsistent row, and the content
 * summary carries the real outcome (`success`, `no_text`, `error`, `expired`).
 * Whenever the two disagree the asset becomes `unresolved`, never `extracted`.
 */
export function reconcileState(
  detail: Pick<MobileAssetDetail, 'uploadState'> & {
    content?: MobileAssetDetail['content'] | null;
  }
): ReconcileResult {
  if (detail.uploadState === 'failed') {
    return { state: 'verification_failed', reason: 'server_verification_failed' };
  }

  const content = detail.content;
  if (content) {
    if (content.available && content.extractionStatus === 'success') {
      return { state: 'extracted', reason: 'server_extracted' };
    }
    if (content.extractionStatus === 'no_text') {
      return { state: 'no_text', reason: 'server_no_text' };
    }
    if (content.extractionStatus === 'error') {
      return { state: 'extraction_failed', reason: 'server_extraction_failed' };
    }
    if (content.extractionStatus === 'expired') {
      return { state: 'uploaded_expired', reason: 'server_content_expired' };
    }
    // `not_extracted` is consistent with an asset that was never uploaded.
    if (detail.uploadState === 'metadata_only') {
      return { state: 'pending', reason: 'server_metadata_only' };
    }
  }

  if (detail.uploadState === 'metadata_only') {
    return { state: 'pending', reason: 'server_metadata_only' };
  }
  if (detail.uploadState === 'uploaded') {
    // Retention purge flipped `extracted` → `uploaded`; text is gone.
    return { state: 'uploaded_expired', reason: 'server_content_expired' };
  }
  if (detail.uploadState === 'extracted') {
    // Inconsistent: extracted without an available content row.
    return { state: 'unresolved', reason: 'server_content_unavailable' };
  }
  return { state: 'unresolved', reason: 'server_state_unrecognised' };
}

/* -------------------------------------------------------------------------- */
/* Upload response parsing                                                    */
/* -------------------------------------------------------------------------- */

export type UploadErrorClass =
  | 'terminal_verification'
  | 'extraction_failed'
  | 'unsupported'
  | 'retryable'
  | 'conflict'
  | 'auth'
  | 'unexpected';

export type UploadOutcome =
  | { kind: 'success'; response: MobileUploadResponse }
  | {
      kind: 'http_error';
      status: number;
      code: string | null;
      message: string;
      classification: UploadErrorClass;
    }
  | { kind: 'ambiguous'; status: number; message: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseBody(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    return null;
  }
}

function isUploadResponse(value: unknown): value is MobileUploadResponse {
  return (
    isRecord(value) &&
    typeof value.scanId === 'number' &&
    typeof value.assetId === 'number' &&
    typeof value.uploadState === 'string' &&
    typeof value.extractionStatus === 'string'
  );
}

function errorEnvelope(payload: unknown): { code: string | null; message: string } {
  if (isRecord(payload) && isRecord(payload.error)) {
    const { code, message } = payload.error;
    return {
      code: typeof code === 'string' ? code : null,
      message: typeof message === 'string' ? message : 'Upload failed.',
    };
  }
  return { code: null, message: 'Upload failed.' };
}

/**
 * Classify the transport's status/body. `success` is only returned for a 2xx
 * with a parseable upload response; every other status is classified so the
 * controller knows whether a retry is safe.
 */
export function parseUploadOutcome(result: { status: number; body: string }): UploadOutcome {
  const payload = parseBody(result.body);

  if (result.status >= 200 && result.status < 300) {
    if (isUploadResponse(payload)) {
      return { kind: 'success', response: payload };
    }
    return { kind: 'ambiguous', status: result.status, message: 'Unreadable upload response.' };
  }

  if (result.status === 0 || result.status >= 500) {
    return {
      kind: 'ambiguous',
      status: result.status,
      message: 'The server did not confirm the upload.',
    };
  }

  const { code, message } = errorEnvelope(payload);

  if (result.status === 401 || result.status === 403) {
    return { kind: 'http_error', status: result.status, code, message, classification: 'auth' };
  }

  switch (code) {
    case 'upload_too_large':
    case 'upload_size_mismatch':
    case 'upload_hash_mismatch':
      return {
        kind: 'http_error',
        status: result.status,
        code,
        message,
        classification: 'terminal_verification',
      };
    case 'extraction_failed':
      return {
        kind: 'http_error',
        status: result.status,
        code,
        message,
        classification: 'extraction_failed',
      };
    case 'unsupported_content_type':
      return {
        kind: 'http_error',
        status: result.status,
        code,
        message,
        classification: 'unsupported',
      };
    case 'upload_interrupted':
    case 'upload_cancelled':
    case 'invalid_or_expired_ticket':
      return {
        kind: 'http_error',
        status: result.status,
        code,
        message,
        classification: 'retryable',
      };
    case 'upload_in_progress':
    case 'scan_not_ingesting':
    case 'asset_not_uploadable':
      return {
        kind: 'http_error',
        status: result.status,
        code,
        message,
        classification: 'conflict',
      };
    default:
      break;
  }

  if (result.status === 409) {
    return { kind: 'http_error', status: result.status, code, message, classification: 'conflict' };
  }
  if (result.status === 404) {
    // A fresh ticket can recover an expired/consumed one; a missing asset cannot
    // be distinguished here, so reconciliation decides.
    return { kind: 'http_error', status: result.status, code, message, classification: 'retryable' };
  }
  return { kind: 'http_error', status: result.status, code, message, classification: 'unexpected' };
}

/** Durable state implied by a successful upload response. */
export function stateForUploadResponse(response: MobileUploadResponse): ReconcileResult {
  if (response.extractionStatus === 'success') {
    return { state: 'extracted', reason: 'upload_extracted' };
  }
  if (response.extractionStatus === 'no_text') {
    return { state: 'no_text', reason: 'upload_no_text' };
  }
  return { state: 'unresolved', reason: 'upload_status_unrecognised' };
}

/* -------------------------------------------------------------------------- */
/* Summaries & copy                                                           */
/* -------------------------------------------------------------------------- */

export interface UploadSummary {
  /** Files the user opted in to upload (eligible or attempted). */
  selected: number;
  extracted: number;
  noText: number;
  verificationFailed: number;
  extractionFailed: number;
  expired: number;
  unresolved: number;
  interrupted: number;
  skipped: number;
  notSelected: number;
  pending: number;
  /** True when nothing can still change automatically. */
  settled: boolean;
}

export function summarizeUploads(session: ScanSession): UploadSummary {
  const summary: UploadSummary = {
    selected: 0,
    extracted: 0,
    noText: 0,
    verificationFailed: 0,
    extractionFailed: 0,
    expired: 0,
    unresolved: 0,
    interrupted: 0,
    skipped: 0,
    notSelected: 0,
    pending: 0,
    settled: false,
  };

  for (const asset of session.assets) {
    switch (asset.uploadState) {
      case 'not_selected':
        summary.notSelected += 1;
        break;
      case 'pending':
      case 'uploading':
        summary.pending += 1;
        summary.selected += 1;
        break;
      case 'extracted':
        summary.extracted += 1;
        summary.selected += 1;
        break;
      case 'no_text':
        summary.noText += 1;
        summary.selected += 1;
        break;
      case 'verification_failed':
        summary.verificationFailed += 1;
        summary.selected += 1;
        break;
      case 'extraction_failed':
        summary.extractionFailed += 1;
        summary.selected += 1;
        break;
      case 'uploaded_expired':
        summary.expired += 1;
        summary.selected += 1;
        break;
      case 'unresolved':
        summary.unresolved += 1;
        summary.selected += 1;
        break;
      case 'interrupted':
        summary.interrupted += 1;
        summary.selected += 1;
        break;
      case 'skipped_unsupported':
      case 'skipped_size_unknown':
      case 'skipped_oversize':
      case 'skipped_unresolved':
        summary.skipped += 1;
        break;
      default:
        break;
    }
  }

  summary.settled = canFinalizeWithUploads(session);
  return summary;
}

/** Plain-language status for one asset; never implies text that is not there. */
export function describeUploadState(state: UploadAssetState): string {
  switch (state) {
    case 'not_selected':
      return 'Metadata only';
    case 'pending':
      return 'Waiting to upload';
    case 'uploading':
      return 'Uploading';
    case 'extracted':
      return 'Text extracted';
    case 'no_text':
      return 'Uploaded, no text found';
    case 'uploaded_expired':
      return 'Text expired on the server';
    case 'verification_failed':
      return 'Rejected by server verification';
    case 'extraction_failed':
      return 'Text extraction failed';
    case 'interrupted':
      return 'Upload interrupted';
    case 'unresolved':
      return 'Not confirmed';
    case 'skipped_unsupported':
      return 'Type not supported for text';
    case 'skipped_size_unknown':
      return 'Size unknown; not uploaded';
    case 'skipped_oversize':
      return 'Too large to upload';
    case 'skipped_unresolved':
      return 'Left as metadata only';
    default:
      return 'Unknown';
  }
}

/** Message shown when finalization is blocked by unresolved uploads. */
export function describeUploadBlock(session: ScanSession): string | null {
  const blocking = session.assets.filter((asset) => isBlockingUploadState(asset.uploadState));
  if (blocking.length === 0) {
    return null;
  }
  return `${blocking.length} file${blocking.length === 1 ? '' : 's'} could not be confirmed by the server. Retry, or finish without them.`;
}
