import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  ScanController,
  type ClassifiedError,
  type ContentUploader,
  type DiscoveryOutcome,
  type PickOutcome,
  type ScanApi,
  type ScanControllerDeps,
  type ScanDiscovery,
} from '../scanController.ts';
import {
  UploadController,
  type UploadApiClient,
  type UploadTransportLike,
} from '../uploadController.ts';
import { buildScanSession, type ScanSession } from '../scanSession.ts';
import { createMemoryScanSessionStore } from '../scanSessionStore.ts';
import {
  EMPTY_SHA256,
  applyUploadConsent,
  canFinalizeWithUploads,
} from '../uploadPlan.ts';
import type {
  MobileAssetBatchResult,
  MobileAssetDetail,
  MobileAssetListResponse,
  MobileScan,
  MobileScanStatus,
  MobileUploadResponse,
  MobileUploadTicket,
} from '@/services/api/types';

const CLIENT_SCAN_ID = 'f0e1d2c3-b4a5-4968-8778-99aabbccddee';
const LIMITS = {
  maxFiles: 5000,
  maxBytesPerFile: 100 * 1024 * 1024,
  maxTotalBytes: 2 * 1024 ** 3,
};

function assetId(index: number): string {
  return `3f2b1c4d-5e6f-4a7b-8c9d-${index.toString(16).padStart(12, '0')}`;
}

function metadata(index: number) {
  return {
    clientAssetId: assetId(index),
    label: `file-${index}.txt`,
    extension: '.txt',
    mimeType: 'text/plain',
    sizeBytes: 10 + index,
    sha256: index.toString(16).padStart(2, '0').repeat(32).slice(0, 64),
    modifiedAtDeviceMs: 1_700_000_000_000,
    createdAtDeviceMs: null as number | null,
  };
}

function discoveryResult(
  count: number,
  patch?: (value: ReturnType<typeof metadata>) => ReturnType<typeof metadata>
): DiscoveryOutcome {
  return {
    status: 'completed',
    result: {
      folderUri: 'content://com.example/tree/primary',
      folderLabel: 'Downloads',
      assets: Array.from({ length: count }, (_, index) => {
        const base = metadata(index);
        return {
          metadata: patch ? patch(base) : base,
          local: {
            uri: `content://com.example/document/file-${index}`,
            relativePath: `nested/file-${index}.txt`,
          },
        };
      }),
      failures: [],
      skipped: [],
      directoriesVisited: 1,
      hashedFiles: count,
      truncated: false,
    },
  };
}

function fakeScan(
  scanId: number,
  status: MobileScanStatus,
  counts: { found?: number; ingested?: number; failed?: number } = {}
): MobileScan {
  return {
    scanId,
    clientScanId: `client-${scanId}`,
    source: 'mobile',
    platform: 'android',
    appVersion: null,
    deviceLabel: null,
    status,
    filesFound: counts.found ?? 0,
    filesIngested: counts.ingested ?? 0,
    filesFailed: counts.failed ?? 0,
    totalSizeBytes: 0,
    duplicateGroupCount: 0,
    duplicateSizeBytes: 0,
    nearDuplicateGroupCount: 0,
    nearDuplicateSizeBytes: 0,
    createdAt: null,
    completedAt: null,
  };
}

function classify(error: unknown): ClassifiedError {
  const candidate = error as {
    kind?: string;
    code?: string | null;
    message?: string;
    status?: number;
  };
  if (candidate && typeof candidate.kind === 'string') {
    return {
      kind: candidate.kind as ClassifiedError['kind'],
      code: candidate.code ?? null,
      status: candidate.status ?? null,
      message: candidate.message ?? candidate.kind,
    };
  }
  return { kind: 'unknown', code: null, status: null, message: 'unexpected' };
}

class FakeScanApi implements ScanApi {
  createScanCalls = 0;
  ingestCalls: { scanId: number; ids: string[] }[] = [];
  finalizeCalls = 0;
  cancelCalls = 0;
  lastScanId = 11;
  private readonly count: number;

  constructor(count: number) {
    this.count = count;
  }

  async createScan(): Promise<MobileScan> {
    this.createScanCalls += 1;
    return fakeScan(11, 'ingesting');
  }

  async ingestBatch(
    scanId: number,
    request: { assets: { clientAssetId: string }[] }
  ): Promise<MobileAssetBatchResult> {
    this.lastScanId = scanId;
    const ids = request.assets.map((asset) => asset.clientAssetId);
    this.ingestCalls.push({ scanId, ids });
    const total = this.ingestCalls.flatMap((call) => call.ids).length;
    return {
      scanId,
      inserted: ids.length,
      duplicatesIgnored: 0,
      filesFound: total,
      filesIngested: total,
      filesFailed: 0,
      totalSizeBytes: 0,
    };
  }

  async finalizeScan(): Promise<MobileScan> {
    this.finalizeCalls += 1;
    return fakeScan(this.lastScanId, 'completed', {
      found: this.count,
      ingested: this.count,
    });
  }

  async cancelScan(): Promise<MobileScan> {
    this.cancelCalls += 1;
    return fakeScan(this.lastScanId, 'cancelled');
  }

  async getScan(): Promise<MobileScan> {
    return fakeScan(this.lastScanId, 'ingesting');
  }

  async findScanByClientId(): Promise<MobileScan | null> {
    return null;
  }
}

class FakeDiscovery implements ScanDiscovery {
  discoverCalls = 0;
  private readonly pickResult: PickOutcome;
  private readonly discoverResult: DiscoveryOutcome;

  constructor(pickResult: PickOutcome, discoverResult: DiscoveryOutcome) {
    this.pickResult = pickResult;
    this.discoverResult = discoverResult;
  }

  async pickFolder(): Promise<PickOutcome> {
    return this.pickResult;
  }

  async discoverFolder(): Promise<DiscoveryOutcome> {
    this.discoverCalls += 1;
    return this.discoverResult;
  }
}

function uploadResponse(overrides: Partial<MobileUploadResponse> = {}): MobileUploadResponse {
  return {
    scanId: 11,
    assetId: 500,
    uploadState: 'extracted',
    hashSource: 'server_verified',
    extractionStatus: 'success',
    characterCount: 10,
    wordCount: 2,
    ...overrides,
  };
}

function ticket(assetIdValue: number): MobileUploadTicket {
  return {
    ticket: `ticket-${assetIdValue}`,
    scanId: 11,
    assetId: assetIdValue,
    purpose: 'content_extraction',
    expiresAt: {
      raw: '2026-01-01T00:00:00Z',
      iso: '2026-01-01T00:00:00Z',
      kind: 'utc',
      offset: 'Z',
      zone: 'UTC',
      assumedZone: false,
      resolution: 'test',
      epochMs: 0,
    },
  };
}

function detailFor(index: number): MobileAssetDetail {
  return {
    assetId: 500 + index,
    clientAssetId: assetId(index),
    label: `file-${index}.txt`,
    extension: '.txt',
    mimeType: 'text/plain',
    sizeBytes: 10 + index,
    sha256: metadata(index).sha256,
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
  };
}

class FakeUploadApi implements UploadApiClient {
  ticketCalls: number[] = [];
  listCalls = 0;
  private readonly count: number;

  constructor(count: number) {
    this.count = count;
  }

  async issueUploadTicket(_scanId: number, assetIdValue: number): Promise<MobileUploadTicket> {
    this.ticketCalls.push(assetIdValue);
    return ticket(assetIdValue);
  }

  async listAssets(): Promise<MobileAssetListResponse> {
    this.listCalls += 1;
    const assets = Array.from({ length: this.count }, (_, index) => ({
      assetId: 500 + index,
      clientAssetId: assetId(index),
      label: `file-${index}.txt`,
      extension: '.txt',
      mimeType: 'text/plain',
      sizeBytes: 10 + index,
      sha256: metadata(index).sha256,
      hashSource: 'device_reported',
      uploadState: 'metadata_only',
      modifiedAtDeviceMs: null,
      createdAtDeviceMs: null,
    }));
    return {
      scanId: 11,
      assets,
      limit: this.count,
      offset: 0,
      total: this.count,
      hasMore: false,
    };
  }

  async getAsset(_scanId: number, assetIdValue: number): Promise<MobileAssetDetail> {
    return detailFor(assetIdValue - 500);
  }
}

class FakeTransport implements UploadTransportLike {
  calls: string[] = [];
  behavior: () => Promise<{ status: number; body: string }>;

  constructor(
    behavior: () => Promise<{ status: number; body: string }> = async () => ({
      status: 200,
      body: JSON.stringify(uploadResponse()),
    })
  ) {
    this.behavior = behavior;
  }

  async upload(request: { uri: string }): Promise<{ status: number; body: string }> {
    this.calls.push(request.uri);
    return this.behavior();
  }
}

function rejectingStore(
  shouldReject: (session: ScanSession) => boolean
): ScanControllerDeps['store'] {
  const memory = createMemoryScanSessionStore();
  return {
    load: () => memory.load(),
    save: async (session) => {
      if (shouldReject(session)) {
        throw new Error('simulated storage write failure');
      }
      await memory.save(session);
    },
    clear: () => memory.clear(),
  };
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

interface Harness {
  scan: ScanController;
  upload: UploadController;
  scanApi: FakeScanApi;
  uploadApi: FakeUploadApi;
  transport: FakeTransport;
  store: ReturnType<typeof createMemoryScanSessionStore>;
  uploader: ContentUploader;
}

function makeHarness(options: {
  count: number;
  transport?: FakeTransport;
  store?: ScanControllerDeps['store'];
  discovery?: DiscoveryOutcome;
}): Harness {
  const store = options.store ?? createMemoryScanSessionStore();
  const scanApi = new FakeScanApi(options.count);
  const uploadApi = new FakeUploadApi(options.count);
  const transport = options.transport ?? new FakeTransport();
  let tick = 0;
  const now = () => 1_700_000_000_000 + tick++;

  const upload = new UploadController({
    api: uploadApi,
    transport,
    getCredentials: async () => ({ baseUrl: 'https://backend.example', token: 'bearer' }),
    save: (session) => store.save(session),
    now,
    maxBytesPerFile: LIMITS.maxBytesPerFile,
    cancelPollMs: 5,
  });

  const uploader: ContentUploader = {
    async run(session, { isCancelled }) {
      const next = await upload.run(session, { isCancelled });
      return { session: next, blockFinalize: !canFinalizeWithUploads(next) };
    },
  };

  const discovery = new FakeDiscovery(
    { status: 'picked', directory: {} },
    options.discovery ?? discoveryResult(options.count)
  );

  const deps: ScanControllerDeps = {
    api: scanApi,
    discovery,
    store,
    classifyError: classify,
    now,
    newClientScanId: () => CLIENT_SCAN_ID,
    platform: 'android',
    appVersion: null,
    deviceLabel: null,
    limits: LIMITS,
    contentUploader: uploader,
  };

  return {
    scan: new ScanController(deps),
    upload,
    scanApi,
    uploadApi,
    transport,
    store,
    uploader,
  };
}

function withConsent(session: ScanSession, consent: 'granted' | 'declined'): ScanSession {
  return applyUploadConsent(session, consent, 1_700_000_000_000);
}

test('discovery and registration pause at awaiting_consent before any upload', async () => {
  const h = makeHarness({ count: 2 });
  const result = await h.scan.start();

  assert.equal(result.status, 'finished');
  assert.equal(result.session?.status, 'awaiting_consent');
  assert.equal(result.session?.uploadConsent, 'not_requested');
  assert.equal(h.scanApi.createScanCalls, 1);
  assert.equal(h.scanApi.ingestCalls.length, 1);
  assert.equal(h.transport.calls.length, 0, 'no bytes before consent');
  assert.equal(h.scanApi.finalizeCalls, 0, 'no finalize before consent');
  assert.equal(h.store.peek()?.status, 'awaiting_consent', 'pause is durable');
});

test('granting consent uploads content and finalizes exactly once', async () => {
  const h = makeHarness({ count: 2 });
  const paused = await h.scan.start();
  const granted = withConsent(paused.session as ScanSession, 'granted');
  h.scan.setSession(granted);

  const result = await h.scan.resume(granted);

  assert.equal(h.transport.calls.length, 2, 'each asset uploaded once');
  assert.equal(h.uploadApi.ticketCalls.length, 2);
  assert.equal(h.scanApi.finalizeCalls, 1);
  assert.equal(result?.status, 'completed');
  assert.equal(result?.assets.every((asset) => asset.uploadState === 'extracted'), true);
});

test('declining consent finalizes metadata-only without uploading', async () => {
  const h = makeHarness({ count: 2 });
  const paused = await h.scan.start();
  const declined = withConsent(paused.session as ScanSession, 'declined');
  h.scan.setSession(declined);

  const result = await h.scan.resume(declined);

  assert.equal(h.transport.calls.length, 0);
  assert.equal(h.uploadApi.ticketCalls.length, 0);
  assert.equal(h.scanApi.finalizeCalls, 1);
  assert.equal(result?.status, 'completed');
  assert.equal(result?.assets.every((asset) => asset.uploadState === 'not_selected'), true);
});

test('a restart while awaiting consent never auto-grants or finalizes', async () => {
  const h = makeHarness({ count: 2 });
  const paused = await h.scan.start();
  assert.equal(paused.session?.status, 'awaiting_consent');

  const restarted = makeHarness({ count: 2, store: h.store });
  const resumed = await restarted.scan.resume();

  assert.equal(resumed?.status, 'awaiting_consent');
  assert.equal(resumed?.uploadConsent, 'not_requested', 'consent is never auto-granted');
  assert.equal(restarted.transport.calls.length, 0);
  assert.equal(restarted.scanApi.finalizeCalls, 0);
  assert.equal(h.store.peek()?.status, 'awaiting_consent');
});

test('cancelling while awaiting consent cancels the backend scan and never finalizes', async () => {
  const h = makeHarness({ count: 2 });
  const paused = await h.scan.start();
  assert.equal(paused.session?.status, 'awaiting_consent');

  const cancelled = await h.scan.cancel();

  assert.equal(h.scanApi.cancelCalls, 1);
  assert.equal(h.scanApi.finalizeCalls, 0);
  assert.equal(h.transport.calls.length, 0);
  assert.equal(cancelled?.status, 'cancelled');
});

test('a zero-byte file uploads an empty body and reports the server verdict', async () => {
  const zeroDiscovery = discoveryResult(1, (value) => ({
    ...value,
    sizeBytes: 0,
    sha256: EMPTY_SHA256,
  }));
  const transport = new FakeTransport(async () => ({
    status: 200,
    body: JSON.stringify(
      uploadResponse({ extractionStatus: 'no_text', characterCount: 0, wordCount: 0 })
    ),
  }));
  const h = makeHarness({ count: 1, discovery: zeroDiscovery, transport });

  const paused = await h.scan.start();
  const granted = withConsent(paused.session as ScanSession, 'granted');
  h.scan.setSession(granted);
  const result = await h.scan.resume(granted);

  assert.equal(h.uploadApi.ticketCalls.length, 1, 'zero-byte file uses the normal workflow');
  assert.equal(h.transport.calls.length, 1);
  assert.equal(result?.assets[0].uploadState, 'no_text');
  assert.equal(h.scanApi.finalizeCalls, 1);
});

test('a failed consent checkpoint stops the scan without uploading or finalizing', async () => {
  const store = rejectingStore((session) => session.status === 'awaiting_consent');
  const h = makeHarness({ count: 2, store });
  const result = await h.scan.start();

  assert.equal(result.session?.status, 'awaiting_consent');
  assert.equal(result.session?.error?.code, 'persist_failed');
  assert.equal(h.transport.calls.length, 0, 'nothing uploaded on an unsaved checkpoint');
  assert.equal(h.scanApi.finalizeCalls, 0, 'nothing finalized on an unsaved checkpoint');
});

test('concurrent resumes run one upload pass and one finalization', async () => {
  const gate = deferred();
  const transport = new FakeTransport(async () => {
    await gate.promise;
    return { status: 200, body: JSON.stringify(uploadResponse()) };
  });
  const h = makeHarness({ count: 2, transport });
  const paused = await h.scan.start();
  const granted = withConsent(paused.session as ScanSession, 'granted');
  h.scan.setSession(granted);

  const first = h.scan.resume(granted);
  const second = h.scan.resume(granted);
  gate.resolve();
  const [firstResult] = await Promise.all([first, second]);

  assert.equal(h.transport.calls.length, 2, 'one upload per asset, not two passes');
  assert.equal(h.scanApi.finalizeCalls, 1, 'finalized exactly once');
  assert.equal(firstResult?.status, 'completed');
});
