import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  UploadController,
  type UploadApiClient,
  type UploadCredentials,
  type UploadTransportLike,
} from '../uploadController.ts';
import {
  MAX_ASSET_UPLOAD_ATTEMPTS,
  canFinalizeWithUploads,
  markBlockingAssetsSkipped,
} from '../uploadPlan.ts';
import {
  buildScanSession,
  type ScanSession,
} from '../scanSession.ts';
import type {
  MobileAssetDetail,
  MobileAssetListResponse,
  MobileUploadTicket,
  MobileUploadResponse,
} from '@/services/api/types';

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
    sizeBytes: 100 + index,
    sha256: index.toString(16).padStart(2, '0').repeat(32).slice(0, 64),
    modifiedAtDeviceMs: 1_700_000_000_000,
    createdAtDeviceMs: null,
    ...overrides,
  };
}

function buildSession(count = 1, consent: 'granted' | 'declined' | 'not_requested' = 'granted'): ScanSession {
  const session = buildScanSession({
    clientScanId: CLIENT_SCAN_ID,
    nowMs: 1_700_000_000_000,
    discovery: {
      folderUri: 'content://com.example/tree/primary',
      folderLabel: 'Downloads',
      assets: Array.from({ length: count }, (_, index) => ({
        metadata: metadata(index),
        local: {
          uri: `content://com.example/document/file-${index}`,
          relativePath: `nested/file-${index}.txt`,
        },
      })),
      failures: [],
      skipped: [],
      directoriesVisited: 1,
      hashedFiles: count,
      truncated: false,
    },
  });
  session.backendScanId = 11;
  session.status = 'uploading';
  session.uploadConsent = consent;
  session.uploadScope = consent === 'granted' ? 'content_extraction' : null;
  // Default: server ids already known (as if registration + listing resolved).
  session.assets = session.assets.map((asset, index) => ({
    ...asset,
    serverAssetId: 500 + index,
    uploadState: consent === 'granted' ? 'pending' : 'not_selected',
    uploadReason: null,
    uploadAttempts: 0,
  }));
  return session;
}

function detailFor(index: number, overrides: Partial<MobileAssetDetail> = {}): MobileAssetDetail {
  return {
    assetId: 500 + index,
    clientAssetId: assetId(index),
    label: `file-${index}.txt`,
    extension: '.txt',
    mimeType: 'text/plain',
    sizeBytes: 100 + index,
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
    ...overrides,
  };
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

class FakeUploadApi implements UploadApiClient {
  ticketCalls: number[] = [];
  listCalls = 0;
  getCalls: number[] = [];
  behavior: {
    list?: () => Promise<MobileAssetListResponse>;
    get?: (assetId: number) => Promise<MobileAssetDetail>;
    ticket?: (assetId: number) => Promise<MobileUploadTicket>;
  };

  constructor(behavior: FakeUploadApi['behavior'] = {}) {
    this.behavior = behavior;
  }

  async issueUploadTicket(_scanId: number, assetIdValue: number): Promise<MobileUploadTicket> {
    this.ticketCalls.push(assetIdValue);
    if (this.behavior.ticket) {
      return this.behavior.ticket(assetIdValue);
    }
    return ticket(assetIdValue);
  }

  async listAssets(): Promise<MobileAssetListResponse> {
    this.listCalls += 1;
    if (this.behavior.list) {
      return this.behavior.list();
    }
    // Default: the server already holds the assets `buildSession` assigned ids
    // to (500 + index), so listing confirms them rather than marking them lost.
    const count = 8;
    const assets = Array.from({ length: count }, (_, index) => ({
      assetId: 500 + index,
      clientAssetId: assetId(index),
      label: `file-${index}.txt`,
      extension: '.txt',
      mimeType: 'text/plain',
      sizeBytes: 100 + index,
      sha256: metadata(index).sha256,
      hashSource: 'device_reported',
      uploadState: 'metadata_only',
      modifiedAtDeviceMs: null,
      createdAtDeviceMs: null,
    }));
    return {
      scanId: 11,
      assets,
      limit: count,
      offset: 0,
      total: count,
      hasMore: false,
    };
  }

  async getAsset(_scanId: number, assetIdValue: number): Promise<MobileAssetDetail> {
    this.getCalls.push(assetIdValue);
    if (this.behavior.get) {
      return this.behavior.get(assetIdValue);
    }
    return detailFor(assetIdValue - 500);
  }
}

class FakeTransport implements UploadTransportLike {
  calls: string[] = [];
  behavior: (uri: string) => Promise<{ status: number; body: string }>;

  constructor(behavior: FakeTransport['behavior'] = async () => ({ status: 200, body: '' })) {
    this.behavior = behavior;
  }

  async upload(request: { uri: string }): Promise<{ status: number; body: string }> {
    this.calls.push(request.uri);
    return this.behavior(request.uri);
  }
}

const CREDENTIALS: UploadCredentials = { baseUrl: 'https://backend.example', token: 'bearer' };

interface Harness {
  controller: UploadController;
  api: FakeUploadApi;
  transport: FakeTransport;
  saved: ScanSession[];
  store: { current: ScanSession | null };
}

function makeController(
  overrides: Partial<{
    api: FakeUploadApi;
    transport: FakeTransport;
    credentials: UploadCredentials | null;
    save: (session: ScanSession) => Promise<void>;
    maxBytesPerFile: number;
    maxAttempts: number;
  }> = {}
): Harness {
  const api = overrides.api ?? new FakeUploadApi();
  const transport = overrides.transport ?? new FakeTransport();
  const saved: ScanSession[] = [];
  const store = { current: null as ScanSession | null };
  let tick = 0;
  const save =
    overrides.save ??
    (async (session: ScanSession) => {
      saved.push(session);
      store.current = session;
    });

  const controller = new UploadController({
    api,
    transport,
    getCredentials: async () => overrides.credentials ?? CREDENTIALS,
    save,
    now: () => 1_700_000_100_000 + tick++,
    maxBytesPerFile: overrides.maxBytesPerFile ?? 100 * 1024 * 1024,
    maxAttempts: overrides.maxAttempts,
    cancelPollMs: 5,
  });
  return { controller, api, transport, saved, store };
}

/* ------------------------------ consent gating --------------------------- */

test('declined consent uploads nothing and preserves metadata-only', async () => {
  const { controller, api, transport } = makeController();
  const session = buildSession(2, 'declined');
  const result = await controller.run(session);
  assert.equal(api.ticketCalls.length, 0);
  assert.equal(transport.calls.length, 0);
  assert.equal(result.assets.every((asset) => asset.uploadState === 'not_selected'), true);
});

test('restart with granted consent proceeds; declined does not', async () => {
  const grantedHarness = makeController({
    transport: new FakeTransport(async () => ({ status: 200, body: JSON.stringify(uploadResponse()) })),
  });
  const granted = await grantedHarness.controller.run(buildSession(1, 'granted'));
  assert.equal(grantedHarness.transport.calls.length, 1);
  assert.equal(granted.assets[0].uploadState, 'extracted');

  const declinedHarness = makeController();
  const declined = await declinedHarness.controller.run(buildSession(1, 'declined'));
  assert.equal(declinedHarness.transport.calls.length, 0);
  assert.equal(declined.assets[0].uploadState, 'not_selected');
});

/* -------------------------- happy path & ordering ------------------------ */

test('write-ahead marker is saved before the ticket is requested', async () => {
  const order: string[] = [];
  const api = new FakeUploadApi();
  api.issueUploadTicket = async (_scanId, assetIdValue) => {
    order.push(`ticket:${assetIdValue}`);
    return ticket(assetIdValue);
  };
  const transport = new FakeTransport(async () => {
    order.push('upload');
    return { status: 200, body: JSON.stringify(uploadResponse()) };
  });
  const save = async (session: ScanSession) => {
    const uploading = session.assets.some((asset) => asset.uploadState === 'uploading');
    if (uploading) {
      order.push('save:uploading');
    }
  };
  const { controller } = makeController({ api, transport, save });
  await controller.run(buildSession(1, 'granted'));
  assert.deepEqual(order.slice(0, 3), ['save:uploading', 'ticket:500', 'upload']);
});

test('a rejected write-ahead save sends no ticket and no bytes', async () => {
  const api = new FakeUploadApi();
  const transport = new FakeTransport(async () => ({ status: 200, body: JSON.stringify(uploadResponse()) }));
  const save = async (session: ScanSession) => {
    if (session.assets.some((asset) => asset.uploadState === 'uploading')) {
      throw new Error('disk full');
    }
  };
  const { controller } = makeController({ api, transport, save });
  const result = await controller.run(buildSession(1, 'granted'));
  assert.equal(api.ticketCalls.length, 0, 'no ticket requested');
  assert.equal(transport.calls.length, 0, 'no bytes sent');
  assert.equal(result.assets[0].uploadState, 'unresolved');
  assert.equal(result.assets[0].uploadReason, 'persist_failed');
  assert.equal(result.error?.code, 'persist_failed');
});

test('a successful upload persists the confirmed server verdict', async () => {
  const { controller, transport } = makeController({
    transport: new FakeTransport(async () => ({ status: 200, body: JSON.stringify(uploadResponse()) })),
  });
  const result = await controller.run(buildSession(1, 'granted'));
  assert.equal(transport.calls.length, 1);
  assert.equal(result.assets[0].uploadState, 'extracted');
  assert.match(transport.calls[0], /^content:\/\//);
});

/* --------------------- lost response after server commit ----------------- */

test('lost response after commit reconciles to extracted without a second upload', async () => {
  const api = new FakeUploadApi({
    get: async (assetIdValue) =>
      detailFor(assetIdValue - 500, {
        uploadState: 'extracted',
        content: {
          available: true,
          extractionStatus: 'success',
          characterCount: 12,
          wordCount: 3,
          extractedAt: null,
          retentionExpiresAt: null,
        },
      }),
  });
  const transport = new FakeTransport(async () => {
    throw new Error('network reset');
  });
  const { controller } = makeController({ api, transport });
  const result = await controller.run(buildSession(1, 'granted'));
  assert.equal(transport.calls.length, 1, 'no second upload');
  assert.equal(api.ticketCalls.length, 1, 'no second ticket');
  assert.equal(api.getCalls.length >= 1, true);
  assert.equal(result.assets[0].uploadState, 'extracted');
});

test('lost response reconciles to no_text when the server extracted nothing', async () => {
  const api = new FakeUploadApi({
    get: async (assetIdValue) =>
      detailFor(assetIdValue - 500, {
        uploadState: 'extracted',
        content: {
          available: false,
          extractionStatus: 'no_text',
          characterCount: 0,
          wordCount: 0,
          extractedAt: null,
          retentionExpiresAt: null,
        },
      }),
  });
  const transport = new FakeTransport(async () => {
    throw new Error('timeout');
  });
  const { controller } = makeController({ api, transport });
  const result = await controller.run(buildSession(1, 'granted'));
  assert.equal(result.assets[0].uploadState, 'no_text');
});

/* --------------------------- ticket expiry / reuse ----------------------- */

test('an expired ticket is retried with a fresh ticket', async () => {
  let attempt = 0;
  const api = new FakeUploadApi({
    get: async (assetIdValue) => detailFor(assetIdValue - 500),
  });
  const transport = new FakeTransport(async () => {
    attempt += 1;
    if (attempt === 1) {
      return {
        status: 404,
        body: JSON.stringify({ error: { code: 'invalid_or_expired_ticket', message: 'expired' } }),
      };
    }
    return { status: 200, body: JSON.stringify(uploadResponse()) };
  });
  const { controller } = makeController({ api, transport });
  const result = await controller.run(buildSession(1, 'granted'));
  assert.equal(api.ticketCalls.length, 2, 'a fresh ticket per attempt');
  assert.equal(result.assets[0].uploadState, 'extracted');
});

/* --------------------------- verification failures ---------------------- */

test('a hash mismatch is terminal and never retried', async () => {
  const transport = new FakeTransport(async () => ({
    status: 422,
    body: JSON.stringify({ error: { code: 'upload_hash_mismatch', message: 'mismatch' } }),
  }));
  const { controller, api } = makeController({ transport });
  const result = await controller.run(buildSession(1, 'granted'));
  assert.equal(transport.calls.length, 1);
  assert.equal(api.ticketCalls.length, 1);
  assert.equal(result.assets[0].uploadState, 'verification_failed');
});

test('a size mismatch is terminal', async () => {
  const transport = new FakeTransport(async () => ({
    status: 422,
    body: JSON.stringify({ error: { code: 'upload_size_mismatch', message: 'mismatch' } }),
  }));
  const { controller } = makeController({ transport });
  const result = await controller.run(buildSession(1, 'granted'));
  assert.equal(result.assets[0].uploadState, 'verification_failed');
});

/* ------------------------------- zero byte ------------------------------- */

test('a zero-byte empty file uploads an empty body and reports the server verdict', async () => {
  const base = buildSession(1, 'granted');
  const session: ScanSession = {
    ...base,
    assets: [
      {
        ...base.assets[0],
        metadata: {
          ...base.assets[0].metadata,
          sizeBytes: 0,
          sha256: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
        },
      },
    ],
  };
  const transport = new FakeTransport(async () => ({
    status: 200,
    body: JSON.stringify(uploadResponse({ extractionStatus: 'no_text', characterCount: 0, wordCount: 0 })),
  }));
  const { controller, api } = makeController({ transport });
  const result = await controller.run(session);
  assert.equal(api.ticketCalls.length, 1, 'went through the normal ticket workflow');
  assert.equal(transport.calls.length, 1);
  assert.equal(result.assets[0].uploadState, 'no_text');
});

test('a zero-size file with a non-empty digest is skipped without uploading', async () => {
  const base = buildSession(1, 'granted');
  const session: ScanSession = {
    ...base,
    assets: [{ ...base.assets[0], metadata: { ...base.assets[0].metadata, sizeBytes: 0 } }],
  };
  const { controller, transport, api } = makeController();
  const result = await controller.run(session);
  assert.equal(transport.calls.length, 0);
  assert.equal(api.ticketCalls.length, 0);
  assert.equal(result.assets[0].uploadState, 'skipped_size_unknown');
});

/* -------------------------- retries & finalization ----------------------- */

test('repeated ambiguous uploads are bounded and end unresolved, blocking finalize', async () => {
  const api = new FakeUploadApi({ get: async (assetIdValue) => detailFor(assetIdValue - 500) });
  const transport = new FakeTransport(async () => {
    throw new Error('timeout');
  });
  const { controller } = makeController({ api, transport, maxAttempts: 2 });
  const result = await controller.run(buildSession(1, 'granted'));
  assert.equal(transport.calls.length, 2, 'bounded to maxAttempts');
  assert.equal(api.ticketCalls.length, 2);
  assert.equal(result.assets[0].uploadState, 'unresolved');
  assert.equal(result.status, 'waiting_for_reconciliation');
});

test('retry exhaustion is persisted in the attempt budget', async () => {
  const api = new FakeUploadApi({ get: async (assetIdValue) => detailFor(assetIdValue - 500) });
  const transport = new FakeTransport(async () => {
    throw new Error('timeout');
  });
  const { controller } = makeController({ api, transport });
  const result = await controller.run(buildSession(1, 'granted'));
  assert.equal(result.assets[0].uploadAttempts, MAX_ASSET_UPLOAD_ATTEMPTS);
});

test('finish-without-unresolved unblocks finalization', async () => {
  const api = new FakeUploadApi({ get: async (assetIdValue) => detailFor(assetIdValue - 500) });
  const transport = new FakeTransport(async () => {
    throw new Error('timeout');
  });
  const { controller } = makeController({ api, transport });
  const blocked = await controller.run(buildSession(1, 'granted'));
  assert.equal(blocked.status, 'waiting_for_reconciliation');

  const cleared = markBlockingAssetsSkipped(blocked);
  assert.equal(cleared.assets[0].uploadState, 'skipped_unresolved');
});

/* ------------------------------ extraction ------------------------------ */

test('an extraction failure retries once then settles honestly', async () => {
  const transport = new FakeTransport(async () => ({
    status: 422,
    body: JSON.stringify({ error: { code: 'extraction_failed', message: 'boom' } }),
  }));
  const { controller, api } = makeController({ transport });
  const result = await controller.run(buildSession(1, 'granted'));
  assert.equal(transport.calls.length, 2, 'one retry');
  assert.equal(api.ticketCalls.length, 2);
  assert.equal(result.assets[0].uploadState, 'extraction_failed');
});

/* ------------------------------ cancellation ---------------------------- */

test('cancellation during upload aborts the native task and never finalizes', async () => {
  let cancel = false;
  const api = new FakeUploadApi();
  // Transport simulates the native abort signal firing.
  const transport: UploadTransportLike = {
    upload: (request) =>
      new Promise((resolve, reject) => {
        const interval = setInterval(() => {
          if (request.signal?.aborted) {
            clearInterval(interval);
            cancel = true;
            const error = new Error('aborted');
            error.name = 'AbortError';
            reject(error);
          }
        }, 5);
      }),
  };
  const { controller } = makeController({ api, transport });
  const runPromise = controller.run(buildSession(1, 'granted'), {
    isCancelled: () => cancel,
  });
  // Flip the external cancel flag shortly after the upload starts.
  setTimeout(() => {
    cancel = true;
  }, 20);
  const result = await runPromise;
  assert.equal(result.assets[0].uploadState, 'interrupted');
  assert.equal(result.assets[0].uploadReason, 'cancelled_by_user');
  // The uploader stops without finalizing; the real ScanController performs the
  // cancel transition, so here we assert the asset is left blocking finalize.
  assert.equal(canFinalizeWithUploads(result), false);
});

/* ---------------------------- reconciliation ---------------------------- */

test('listing resolves server ids before tickets are issued', async () => {
  const base = buildSession(1, 'granted');
  const unresolved: ScanSession = {
    ...base,
    assets: base.assets.map((asset) => ({ ...asset, serverAssetId: null })),
  };
  const api = new FakeUploadApi({
    list: async () => ({
      scanId: 11,
      assets: [
        {
          assetId: 777,
          clientAssetId: assetId(0),
          label: 'file-0.txt',
          extension: '.txt',
          mimeType: 'text/plain',
          sizeBytes: 100,
          sha256: metadata(0).sha256,
          hashSource: 'device_reported',
          uploadState: 'metadata_only',
          modifiedAtDeviceMs: null,
          createdAtDeviceMs: null,
        },
      ],
      limit: 1,
      offset: 0,
      total: 1,
      hasMore: false,
    }),
  });
  const transport = new FakeTransport(async () => ({
    status: 200,
    body: JSON.stringify(uploadResponse({ assetId: 777 })),
  }));
  const { controller } = makeController({ api, transport });
  const result = await controller.run(unresolved);
  assert.equal(api.listCalls, 1);
  assert.equal(api.ticketCalls[0], 777);
  assert.equal(result.assets[0].uploadState, 'extracted');
});

test('a reconciliation GET failure parks assets unresolved, never success', async () => {
  const api = new FakeUploadApi({
    get: async () => {
      throw { status: 500, code: 'server_error' };
    },
  });
  const transport = new FakeTransport(async () => {
    throw new Error('timeout');
  });
  const { controller } = makeController({ api, transport });
  const result = await controller.run(buildSession(1, 'granted'));
  assert.equal(result.assets[0].uploadState, 'unresolved');
  assert.equal(result.assets[0].uploadReason, 'reconcile_failed');
});

/* -------------------------------- secrets ------------------------------- */

test('tickets and tokens never appear in the persisted session', async () => {
  const { controller, saved } = makeController({
    transport: new FakeTransport(async () => ({
      status: 200,
      body: JSON.stringify(uploadResponse()),
    })),
  });
  const result = await controller.run(buildSession(1, 'granted'));
  const serialized = JSON.stringify(result);
  assert.doesNotMatch(serialized, /ticket-500/);
  assert.doesNotMatch(serialized, /bearer/);
  const allSaved = saved.map((session) => JSON.stringify(session)).join('|');
  assert.doesNotMatch(allSaved, /ticket-500/);
  assert.doesNotMatch(allSaved, /bearer/);
});
