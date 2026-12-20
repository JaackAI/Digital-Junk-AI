import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  EMPTY_SHA256,
  MAX_ASSET_UPLOAD_ATTEMPTS,
  applyUploadConsent,
  canFinalizeWithUploads,
  classifyUploadEligibility,
  describeUploadBlock,
  describeUploadState,
  hasUploadConsent,
  isEmptySha256,
  markBlockingAssetsSkipped,
  parseUploadOutcome,
  reconcileState,
  remainingUploadCandidates,
  stateForUploadResponse,
  summarizeUploads,
} from '../uploadPlan.ts';
import {
  buildScanSession,
  type ScanSession,
  type ScanSessionAsset,
} from '../scanSession.ts';
import type { MobileAssetDetail, MobileUploadResponse } from '@/services/api/types';

const CLIENT_SCAN_ID = 'f0e1d2c3-b4a5-4968-8778-99aabbccddee';

function assetId(index: number): string {
  return `3f2b1c4d-5e6f-4a7b-8c9d-${index.toString(16).padStart(12, '0')}`;
}

function metadata(index: number, overrides: Record<string, unknown> = {}) {
  return {
    clientAssetId: assetId(index),
    label: `file-${index}.txt`,
    extension: '.txt',
    mimeType: 'text/plain',
    sizeBytes: 100,
    sha256: index.toString(16).padStart(2, '0').repeat(32).slice(0, 64),
    modifiedAtDeviceMs: 1_700_000_000_000,
    createdAtDeviceMs: null,
    ...overrides,
  };
}

function buildSession(count = 1): ScanSession {
  return buildScanSession({
    clientScanId: CLIENT_SCAN_ID,
    nowMs: 1_700_000_000_000,
    discovery: {
      folderUri: 'content://com.example/tree/primary',
      folderLabel: 'Downloads',
      assets: Array.from({ length: count }, (_, index) => ({
        metadata: metadata(index),
        local: { uri: `content://com.example/document/file-${index}`, relativePath: `f-${index}.txt` },
      })),
      failures: [],
      skipped: [],
      directoriesVisited: 1,
      hashedFiles: count,
      truncated: false,
    },
  });
}

function withAsset(
  session: ScanSession,
  index: number,
  patch: Partial<ScanSessionAsset>
): ScanSession {
  return {
    ...session,
    assets: session.assets.map((asset, position) =>
      position === index ? { ...asset, ...patch } : asset
    ),
  };
}

function detail(overrides: Partial<MobileAssetDetail> = {}): MobileAssetDetail {
  return {
    assetId: 5,
    clientAssetId: assetId(0),
    label: 'a.txt',
    extension: '.txt',
    mimeType: 'text/plain',
    sizeBytes: 100,
    sha256: metadata(0).sha256,
    hashSource: 'device_reported',
    uploadState: 'metadata_only',
    modifiedAtDeviceMs: null,
    createdAtDeviceMs: null,
    content: {
      available: false,
      extractionStatus: 'not_extracted',
      characterCount: 0,
      wordCount: 0,
      extractedAt: null,
      retentionExpiresAt: null,
    },
    ...overrides,
  };
}

function uploadResponse(overrides: Partial<MobileUploadResponse> = {}): MobileUploadResponse {
  return {
    scanId: 1,
    assetId: 5,
    uploadState: 'extracted',
    hashSource: 'server_verified',
    extractionStatus: 'success',
    characterCount: 10,
    wordCount: 2,
    ...overrides,
  };
}

/* -------------------------------- consent -------------------------------- */

test('consent defaults to not_requested and grants scope only when granted', () => {
  const session = buildSession(1);
  assert.equal(session.uploadConsent, 'not_requested');
  assert.equal(session.uploadScope, null);
  assert.equal(hasUploadConsent(session), false);

  const granted = applyUploadConsent(session, 'granted', 123);
  assert.equal(granted.uploadConsent, 'granted');
  assert.equal(granted.uploadScope, 'content_extraction');
  assert.equal(granted.uploadConsentAtMs, 123);
  assert.equal(hasUploadConsent(granted), true);

  const declined = applyUploadConsent(session, 'declined', 456);
  assert.equal(declined.uploadConsent, 'declined');
  assert.equal(declined.uploadScope, null);
  assert.equal(hasUploadConsent(declined), false);
});

/* ------------------------------- eligibility ----------------------------- */

test('eligibility requires consent and a supported extension', () => {
  const session = buildSession(1);
  const asset = session.assets[0];

  const noConsent = classifyUploadEligibility(asset, {
    maxBytesPerFile: 1000,
    consent: 'not_requested',
  });
  assert.equal(noConsent.eligible, false);
  assert.equal(noConsent.state, 'not_selected');

  const unsupported = classifyUploadEligibility(
    { ...asset, metadata: { ...asset.metadata, extension: '.png' } },
    { maxBytesPerFile: 1000, consent: 'granted' }
  );
  assert.equal(unsupported.eligible, false);
  assert.equal(unsupported.state, 'skipped_unsupported');

  const ok = classifyUploadEligibility(asset, { maxBytesPerFile: 1000, consent: 'granted' });
  assert.equal(ok.eligible, true);
  assert.equal(ok.state, 'pending');
});

test('oversize files are skipped rather than uploaded', () => {
  const session = buildSession(1);
  const result = classifyUploadEligibility(
    { ...session.assets[0], metadata: { ...session.assets[0].metadata, sizeBytes: 2000 } },
    { maxBytesPerFile: 1000, consent: 'granted' }
  );
  assert.equal(result.eligible, false);
  assert.equal(result.state, 'skipped_oversize');
});

test('a zero-byte file with the empty digest is eligible as an empty upload', () => {
  const session = buildSession(1);
  const asset: ScanSessionAsset = {
    ...session.assets[0],
    metadata: { ...session.assets[0].metadata, sizeBytes: 0, sha256: EMPTY_SHA256 },
  };
  const result = classifyUploadEligibility(asset, {
    maxBytesPerFile: 1000,
    consent: 'granted',
  });
  assert.equal(result.eligible, true);
  assert.equal(result.reason, 'eligible_zero_byte');
  assert.equal(isEmptySha256(EMPTY_SHA256.toUpperCase()), true);
});

test('a zero-byte report with a non-empty digest is skipped as size unknown', () => {
  const session = buildSession(1);
  const asset: ScanSessionAsset = {
    ...session.assets[0],
    metadata: { ...session.assets[0].metadata, sizeBytes: 0 },
  };
  const result = classifyUploadEligibility(asset, {
    maxBytesPerFile: 1000,
    consent: 'granted',
  });
  assert.equal(result.eligible, false);
  assert.equal(result.state, 'skipped_size_unknown');
});

test('exhausted attempt budget makes an asset ineligible and unresolved', () => {
  const session = buildSession(1);
  const asset: ScanSessionAsset = {
    ...session.assets[0],
    uploadAttempts: MAX_ASSET_UPLOAD_ATTEMPTS,
  };
  const result = classifyUploadEligibility(asset, {
    maxBytesPerFile: 1000,
    consent: 'granted',
  });
  assert.equal(result.eligible, false);
  assert.equal(result.state, 'unresolved');
  assert.equal(result.reason, 'attempts_exhausted');
});

/* ---------------------------- reconciliation ---------------------------- */

test('reconcile: extracted with available success content is extracted', () => {
  const verdict = reconcileState(
    detail({
      uploadState: 'extracted',
      content: {
        available: true,
        extractionStatus: 'success',
        characterCount: 5,
        wordCount: 1,
        extractedAt: null,
        retentionExpiresAt: null,
      },
    })
  );
  assert.equal(verdict.state, 'extracted');
});

test('reconcile: no_text is reported as no_text, never extracted', () => {
  const verdict = reconcileState(
    detail({
      uploadState: 'extracted',
      content: {
        available: false,
        extractionStatus: 'no_text',
        characterCount: 0,
        wordCount: 0,
        extractedAt: null,
        retentionExpiresAt: null,
      },
    })
  );
  assert.equal(verdict.state, 'no_text');
});

test('reconcile: extracted without available content is unresolved, not extracted', () => {
  const verdict = reconcileState(
    detail({
      uploadState: 'extracted',
      content: {
        available: false,
        extractionStatus: 'not_extracted',
        characterCount: 0,
        wordCount: 0,
        extractedAt: null,
        retentionExpiresAt: null,
      },
    })
  );
  assert.equal(verdict.state, 'unresolved');
});

test('reconcile: expired and failed content map to expired/extraction_failed', () => {
  assert.equal(
    reconcileState(
      detail({
        uploadState: 'uploaded',
        content: {
          available: false,
          extractionStatus: 'expired',
          characterCount: 0,
          wordCount: 0,
          extractedAt: null,
          retentionExpiresAt: null,
        },
      })
    ).state,
    'uploaded_expired'
  );

  assert.equal(
    reconcileState(
      detail({
        uploadState: 'metadata_only',
        content: {
          available: false,
          extractionStatus: 'error',
          characterCount: 0,
          wordCount: 0,
          extractedAt: null,
          retentionExpiresAt: null,
        },
      })
    ).state,
    'extraction_failed'
  );
});

test('reconcile: metadata_only is retryable and failed is terminal', () => {
  assert.equal(reconcileState(detail({ uploadState: 'metadata_only' })).state, 'pending');
  assert.equal(reconcileState(detail({ uploadState: 'failed' })).state, 'verification_failed');
  assert.equal(reconcileState(detail({ uploadState: 'uploaded' })).state, 'uploaded_expired');
});

/* ---------------------------- response parsing -------------------------- */

test('a 2xx upload response is parsed and its status is authoritative', () => {
  const outcome = parseUploadOutcome({
    status: 200,
    body: JSON.stringify(uploadResponse({ extractionStatus: 'no_text' })),
  });
  assert.equal(outcome.kind, 'success');
  if (outcome.kind === 'success') {
    assert.equal(stateForUploadResponse(outcome.response).state, 'no_text');
  }

  const success = parseUploadOutcome({ status: 200, body: JSON.stringify(uploadResponse()) });
  assert.equal(success.kind, 'success');
  if (success.kind === 'success') {
    assert.equal(stateForUploadResponse(success.response).state, 'extracted');
  }
});

test('verification failures are terminal, not retried', () => {
  for (const code of ['upload_too_large', 'upload_size_mismatch', 'upload_hash_mismatch']) {
    const outcome = parseUploadOutcome({
      status: 422,
      body: JSON.stringify({ error: { code, message: 'nope' } }),
    });
    assert.equal(outcome.kind, 'http_error');
    if (outcome.kind === 'http_error') {
      assert.equal(outcome.classification, 'terminal_verification');
    }
  }
});

test('interrupted, cancelled and expired tickets are retryable', () => {
  for (const code of ['upload_interrupted', 'upload_cancelled', 'invalid_or_expired_ticket']) {
    const outcome = parseUploadOutcome({
      status: 409,
      body: JSON.stringify({ error: { code, message: 'retry' } }),
    });
    assert.equal(outcome.kind, 'http_error');
    if (outcome.kind === 'http_error') {
      assert.equal(outcome.classification, 'retryable');
    }
  }
});

test('extraction_failed and unsupported content are classified distinctly', () => {
  const extraction = parseUploadOutcome({
    status: 422,
    body: JSON.stringify({ error: { code: 'extraction_failed', message: 'x' } }),
  });
  assert.equal(extraction.kind === 'http_error' && extraction.classification, 'extraction_failed');

  const unsupported = parseUploadOutcome({
    status: 422,
    body: JSON.stringify({ error: { code: 'unsupported_content_type', message: 'x' } }),
  });
  assert.equal(unsupported.kind === 'http_error' && unsupported.classification, 'unsupported');
});

test('a 5xx or unreadable body is ambiguous, never success', () => {
  assert.equal(parseUploadOutcome({ status: 503, body: '' }).kind, 'ambiguous');
  assert.equal(parseUploadOutcome({ status: 200, body: 'not json' }).kind, 'ambiguous');
});

/* ------------------------ finalize gating & summary --------------------- */

test('unresolved, uploading and pending assets block finalization', () => {
  for (const state of ['pending', 'uploading', 'unresolved', 'interrupted'] as const) {
    const session = withAsset(buildSession(2), 0, { uploadState: state });
    assert.equal(canFinalizeWithUploads(session), false, state);
  }
  const settled = withAsset(buildSession(2), 0, { uploadState: 'extracted' });
  assert.equal(canFinalizeWithUploads(settled), true);
});

test('finish-without-unresolved marks blocking assets skipped and unblocks finalize', () => {
  const session = withAsset(buildSession(2), 0, { uploadState: 'unresolved' });
  assert.equal(canFinalizeWithUploads(session), false);
  const cleared = markBlockingAssetsSkipped(session);
  assert.equal(cleared.assets[0].uploadState, 'skipped_unresolved');
  assert.equal(cleared.assets[0].uploadReason, 'user_excluded_unresolved');
  assert.equal(canFinalizeWithUploads(cleared), true);
});

test('remainingUploadCandidates excludes settled and exhausted assets', () => {
  let session = buildSession(3);
  session = withAsset(session, 0, { uploadState: 'extracted' });
  session = withAsset(session, 1, { uploadState: 'unresolved', uploadAttempts: MAX_ASSET_UPLOAD_ATTEMPTS });
  session = withAsset(session, 2, { uploadState: 'pending', uploadAttempts: 1 });
  const remaining = remainingUploadCandidates(session);
  assert.equal(remaining.length, 1);
  assert.equal(remaining[0].clientAssetId, assetId(2));
});

test('summary counts each state and reports settled honestly', () => {
  let session = buildSession(4);
  session = withAsset(session, 0, { uploadState: 'extracted' });
  session = withAsset(session, 1, { uploadState: 'no_text' });
  session = withAsset(session, 2, { uploadState: 'verification_failed' });
  session = withAsset(session, 3, { uploadState: 'skipped_oversize' });
  const summary = summarizeUploads(session);
  assert.equal(summary.extracted, 1);
  assert.equal(summary.noText, 1);
  assert.equal(summary.verificationFailed, 1);
  assert.equal(summary.skipped, 1);
  assert.equal(summary.settled, true);
});

test('describeUploadState never claims text for a failed state', () => {
  assert.equal(describeUploadState('verification_failed'), 'Rejected by server verification');
  assert.equal(describeUploadState('unresolved'), 'Not confirmed');
  assert.notEqual(describeUploadState('no_text'), 'Text extracted');
});

test('describeUploadBlock is null when nothing blocks finalization', () => {
  assert.equal(describeUploadBlock(withAsset(buildSession(1), 0, { uploadState: 'extracted' })), null);
  assert.match(
    describeUploadBlock(withAsset(buildSession(1), 0, { uploadState: 'unresolved' })) ?? '',
    /1 file/
  );
});
