import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  MAX_BATCH_SIZE,
  SCAN_SESSION_VERSION,
  assetInputsForBatch,
  buildBatches,
  buildScanSession,
  countConfirmedAssets,
  describeLimitViolation,
  isActivePhase,
  isResumablePhase,
  isTerminalPhase,
  parseScanSession,
  phaseForBackendStatus,
  serializeScanSession,
  toMobileAssetInput,
  type BuildSessionInput,
  type ScanSession,
} from '../scanSession.ts';
import type { DeviceFileMetadata } from '../deviceFileMetadata.ts';

const CLIENT_SCAN_ID = 'f0e1d2c3-b4a5-4968-8778-99aabbccddee';

function assetId(index: number): string {
  const hex = index.toString(16).padStart(12, '0');
  return `3f2b1c4d-5e6f-4a7b-8c9d-${hex}`;
}

function metadata(index: number, overrides: Partial<DeviceFileMetadata> = {}) {
  return {
    clientAssetId: assetId(index),
    label: `file-${index}.txt`,
    extension: '.txt',
    mimeType: 'text/plain',
    sizeBytes: 100 + index,
    sha256: `${index.toString(16).padStart(2, '0')}`.repeat(32).slice(0, 64),
    modifiedAtDeviceMs: 1_700_000_000_000,
    createdAtDeviceMs: null,
    ...overrides,
  };
}

function discoveryWith(count: number) {
  return {
    folderUri: 'content://com.example.documents/tree/primary%3ADownloads',
    folderLabel: 'Downloads',
    assets: Array.from({ length: count }, (_, index) => ({
      metadata: metadata(index),
      local: {
        uri: `content://com.example.documents/document/file-${index}`,
        relativePath: `nested/file-${index}.txt`,
      },
    })),
    failures: [],
    skipped: [],
    directoriesVisited: 2,
    hashedFiles: count,
    truncated: false,
  };
}

function buildInput(count: number, batchSize?: number): BuildSessionInput {
  return {
    clientScanId: CLIENT_SCAN_ID,
    nowMs: 1_700_000_500_000,
    discovery: discoveryWith(count),
    batchSize,
  };
}

/* ------------------------------ construction ------------------------------ */

test('buildScanSession keeps stable ids, ordering and local references', () => {
  const session = buildScanSession(buildInput(3));
  assert.equal(session.version, SCAN_SESSION_VERSION);
  assert.equal(session.clientScanId, CLIENT_SCAN_ID);
  assert.equal(session.status, 'discovered');
  assert.deepEqual(
    session.assets.map((asset) => asset.clientAssetId),
    [assetId(0), assetId(1), assetId(2)]
  );
  assert.equal(session.assets[0].localRelativePath, 'nested/file-0.txt');
  assert.match(session.assets[0].localUri, /^content:\/\//);
  assert.equal(session.batches.length, 1);
  assert.deepEqual(session.batches[0].assetIds, session.assets.map((a) => a.clientAssetId));
  assert.equal(session.batches[0].state, 'pending');
});

test('buildScanSession reports an empty discovery as `empty` and creates no batches', () => {
  const session = buildScanSession(buildInput(0));
  assert.equal(session.status, 'empty');
  assert.equal(session.assets.length, 0);
  assert.equal(session.batches.length, 0);
  assert.equal(session.backendScanId, null);
});

test('buildBatches respects the 500-asset ceiling', () => {
  const assets = buildScanSession(buildInput(1200)).assets;
  const batches = buildBatches(assets);
  assert.equal(batches.length, 3);
  assert.equal(batches[0].assetIds.length, MAX_BATCH_SIZE);
  assert.equal(batches[1].assetIds.length, MAX_BATCH_SIZE);
  assert.equal(batches[2].assetIds.length, 200);
  // No asset appears twice.
  const all = batches.flatMap((batch) => batch.assetIds);
  assert.equal(all.length, assets.length);
  assert.equal(new Set(all).size, assets.length);
});

test('buildBatches clamps an oversized requested batch size', () => {
  const assets = buildScanSession(buildInput(600)).assets;
  const batches = buildBatches(assets, 5000);
  assert.equal(batches.length, 2);
  assert.equal(batches[0].assetIds.length, MAX_BATCH_SIZE);
});

test('buildScanSession uses the requested smaller batch size', () => {
  const session = buildScanSession(buildInput(5, 2));
  assert.deepEqual(
    session.batches.map((batch) => batch.assetIds.length),
    [2, 2, 1]
  );
  assert.deepEqual(
    session.assets.map((asset) => asset.batchIndex),
    [0, 0, 1, 1, 2]
  );
});

/* ------------------------------ payload safety ---------------------------- */

test('toMobileAssetInput copies metadata only and never a URI or path', () => {
  const session = buildScanSession(buildInput(1));
  const asset = session.assets[0];
  const input = toMobileAssetInput(asset.metadata);
  assert.deepEqual(Object.keys(input).sort(), [
    'clientAssetId',
    'createdAtDeviceMs',
    'extension',
    'label',
    'mimeType',
    'modifiedAtDeviceMs',
    'sha256',
    'sizeBytes',
  ]);
  const serialized = JSON.stringify(input);
  assert.doesNotMatch(serialized, /content:\/\//);
  assert.doesNotMatch(serialized, /nested\//);
  assert.doesNotMatch(serialized, /localUri|localRelativePath/);
});

test('assetInputsForBatch serialises no local fields for any batch', () => {
  const session = buildScanSession(buildInput(7, 3));
  for (const batch of session.batches) {
    const inputs = assetInputsForBatch(session, batch);
    assert.equal(inputs.length, batch.assetIds.length);
    const serialized = JSON.stringify(inputs);
    assert.doesNotMatch(serialized, /content:\/\//);
    assert.doesNotMatch(serialized, /nested\//);
  }
});

test('assetInputsForBatch throws on a batch referencing a missing asset', () => {
  const session = buildScanSession(buildInput(1));
  const tampered: ScanSession = {
    ...session,
    batches: [{ index: 0, assetIds: [assetId(9)], state: 'pending', attempt: 0 }],
  };
  assert.throws(() => assetInputsForBatch(tampered, tampered.batches[0]));
});

/* ------------------------------ limits ------------------------------------ */

test('describeLimitViolation flags each backend ceiling', () => {
  const assets = buildScanSession(buildInput(3)).assets;
  assert.equal(
    describeLimitViolation(assets, {
      maxFiles: 10,
      maxBytesPerFile: 10_000,
      maxTotalBytes: 10_000,
    }),
    null
  );
  assert.match(
    describeLimitViolation(assets, {
      maxFiles: 2,
      maxBytesPerFile: 10_000,
      maxTotalBytes: 10_000,
    }) ?? '',
    /exceeds the backend limit of 2/
  );
  assert.match(
    describeLimitViolation(assets, {
      maxFiles: 10,
      maxBytesPerFile: 100,
      maxTotalBytes: 10_000,
    }) ?? '',
    /per-file size limit/
  );
  assert.match(
    describeLimitViolation(assets, {
      maxFiles: 10,
      maxBytesPerFile: 10_000,
      maxTotalBytes: 150,
    }) ?? '',
    /total size limit/
  );
});

/* ------------------------------ counters ---------------------------------- */

test('countConfirmedAssets counts only confirmed batches', () => {
  const session = buildScanSession(buildInput(5, 2));
  session.batches[0].state = 'confirmed';
  assert.equal(countConfirmedAssets(session), 2);
});

/* ------------------------------ phases ------------------------------------ */

test('phaseForBackendStatus never reports unknown as success', () => {
  assert.equal(phaseForBackendStatus('completed'), 'completed');
  assert.equal(phaseForBackendStatus('partial'), 'partial');
  assert.equal(phaseForBackendStatus('failed'), 'failed');
  assert.equal(phaseForBackendStatus('cancelled'), 'cancelled');
  assert.equal(phaseForBackendStatus('unknown'), 'unknown');
  assert.equal(phaseForBackendStatus('ingesting'), 'registration');
});

test('terminal and resumable phase classification', () => {
  assert.equal(isTerminalPhase('empty'), true);
  assert.equal(isTerminalPhase('completed'), true);
  assert.equal(isTerminalPhase('interrupted'), false);
  assert.equal(isResumablePhase('registration'), true);
  assert.equal(isResumablePhase('waiting_for_reconciliation'), true);
  assert.equal(isResumablePhase('auth_required'), true);
  assert.equal(isResumablePhase('completed'), false);
});

test('awaiting_consent is resumable and active but never terminal', () => {
  assert.equal(isResumablePhase('awaiting_consent'), true);
  assert.equal(isActivePhase('awaiting_consent'), true);
  assert.equal(isTerminalPhase('awaiting_consent'), false);
});

test('a persisted awaiting_consent session survives a restart', () => {
  const session: ScanSession = {
    ...buildScanSession(buildInput(2, 2)),
    status: 'awaiting_consent',
  };
  const parsed = parseScanSession(serializeScanSession(session));
  assert.ok(parsed);
  assert.equal(parsed?.status, 'awaiting_consent');
  assert.equal(parsed?.uploadConsent, 'not_requested');
});

/* ------------------------------ persistence ------------------------------- */

test('serialise → parse round-trips a session exactly', () => {
  const session = buildScanSession(buildInput(3, 2));
  const parsed = parseScanSession(serializeScanSession(session));
  assert.deepEqual(parsed, session);
});

test('parseScanSession preserves stable ids across a simulated restart', () => {
  const first = buildScanSession(buildInput(4, 2));
  const restored = parseScanSession(serializeScanSession(first));
  assert.ok(restored);
  assert.deepEqual(
    restored.assets.map((asset) => asset.clientAssetId),
    first.assets.map((asset) => asset.clientAssetId)
  );
  const second = buildScanSession(buildInput(4, 2));
  // A fresh session generates the same ids only because discovery is stubbed;
  // the guarantee under test is that parse never rewrites persisted ids.
  assert.deepEqual(
    restored.assets.map((asset) => asset.clientAssetId),
    second.assets.map((asset) => asset.clientAssetId)
  );
});

test('parseScanSession rejects an unsupported version', () => {
  const raw = JSON.parse(serializeScanSession(buildScanSession(buildInput(1))));
  raw.version = 99;
  assert.equal(parseScanSession(JSON.stringify(raw)), null);
});

test('parseScanSession rejects malformed JSON and non-objects', () => {
  assert.equal(parseScanSession('{not json'), null);
  assert.equal(parseScanSession('null'), null);
  assert.equal(parseScanSession('[]'), null);
  assert.equal(parseScanSession('"text"'), null);
});

test('parseScanSession rejects bad asset metadata', () => {
  const base = JSON.parse(serializeScanSession(buildScanSession(buildInput(1))));
  const badHash = structuredClone(base);
  badHash.assets[0].metadata.sha256 = 'not-a-hash';
  assert.equal(parseScanSession(JSON.stringify(badHash)), null);

  const badSize = structuredClone(base);
  badSize.assets[0].metadata.sizeBytes = -1;
  assert.equal(parseScanSession(JSON.stringify(badSize)), null);

  const idMismatch = structuredClone(base);
  idMismatch.assets[0].clientAssetId = assetId(9);
  assert.equal(parseScanSession(JSON.stringify(idMismatch)), null);
});

test('parseScanSession rejects a batch that references an unknown asset', () => {
  const raw = JSON.parse(serializeScanSession(buildScanSession(buildInput(2, 1))));
  raw.batches[0].assetIds = [assetId(42)];
  assert.equal(parseScanSession(JSON.stringify(raw)), null);
});

test('parseScanSession rejects duplicate client asset ids', () => {
  const raw = JSON.parse(serializeScanSession(buildScanSession(buildInput(1))));
  raw.assets.push(structuredClone(raw.assets[0]));
  assert.equal(parseScanSession(JSON.stringify(raw)), null);
});

test('parseScanSession rejects an unknown phase or backend status', () => {
  const badPhase = JSON.parse(serializeScanSession(buildScanSession(buildInput(1))));
  badPhase.status = 'teleporting';
  assert.equal(parseScanSession(JSON.stringify(badPhase)), null);

  const badStatus = JSON.parse(serializeScanSession(buildScanSession(buildInput(1))));
  badStatus.backendStatus = 'mystery';
  assert.equal(parseScanSession(JSON.stringify(badStatus)), null);
});

test('parseScanSession accepts legacy sessions missing counter fields', () => {
  const raw = JSON.parse(serializeScanSession(buildScanSession(buildInput(1))));
  delete raw.backendFilesFound;
  delete raw.backendFilesIngested;
  delete raw.backendFilesFailed;
  // Missing counters are treated as null rather than a hard failure, so an
  // interrupted scan is never lost; they remain null until the backend answers.
  const parsed = parseScanSession(JSON.stringify(raw));
  assert.ok(parsed);
  assert.equal(parsed.backendFilesFound, null);
});

test('persisted JSON contains local references but they are never in payloads', () => {
  const session = buildScanSession(buildInput(2));
  const stored = serializeScanSession(session);
  assert.match(stored, /content:\/\//);
  const inputs = session.batches.flatMap((batch) => assetInputsForBatch(session, batch));
  assert.doesNotMatch(JSON.stringify(inputs), /content:\/\//);
});