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
import { buildScanSession, type ScanSession } from '../scanSession.ts';
import type {
  MobileAssetDetail,
  MobileAssetListResponse,
  MobileUploadResponse,
  MobileUploadTicket,
} from '@/services/api/types';

const CLIENT_SCAN_ID = 'f0e1d2c3-b4a5-4968-8778-99aabbccddee';

function assetId(index: number): string {
  return `3f2b1c4d-5e6f-4a7b-8c9d-${index.toString(16).padStart(12, '0')}`;
}

function metadata(index: number) {
  return {
    clientAssetId: assetId(index),
    label: `file-${index}.txt`,
    extension: '.txt',
    mimeType: 'text/plain',
    sizeBytes: 100 + index,
    sha256: index.toString(16).padStart(2, '0').repeat(32).slice(0, 64),
    modifiedAtDeviceMs: 1_700_000_000_000,
    createdAtDeviceMs: null as number | null,
  };
}

function buildSession(
  count = 1,
  consent: 'granted' | 'declined' = 'granted'
): ScanSession {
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
  session.assets = session.assets.map((asset, index) => ({
    ...asset,
    serverAssetId: 500 + index,
    uploadState: consent === 'granted' ? 'pending' : 'not_selected',
    uploadReason: null,
    uploadAttempts: 0,
  }));
  return session;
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

function detailFor(
  index: number,
  overrides: Partial<MobileAssetDetail> = {}
): MobileAssetDetail {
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

class FakeUploadApi implements UploadApiClient {
  ticketCalls: number[] = [];
  listCalls = 0;
  getCalls: number[] = [];
  behavior: {
    list?: () => Promise<MobileAssetListResponse>;
    get?: (assetId: number) => Promise<MobileAssetDetail>;
  };

  constructor(behavior: FakeUploadApi['behavior'] = {}) {
    this.behavior = behavior;
  }

  async issueUploadTicket(_scanId: number, assetIdValue: number): Promise<MobileUploadTicket> {
    this.ticketCalls.push(assetIdValue);
    return ticket(assetIdValue);
  }

  async listAssets(): Promise<MobileAssetListResponse> {
    this.listCalls += 1;
    if (this.behavior.list) {
      return this.behavior.list();
    }
    const assets = Array.from({ length: 8 }, (_, index) => ({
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
      limit: assets.length,
      offset: 0,
      total: assets.length,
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

const CREDENTIALS: UploadCredentials = { baseUrl: 'https://backend.example', token: 'bearer' };

interface Harness {
  controller: UploadController;
  api: FakeUploadApi;
  transport: FakeTransport;
  saved: ScanSession[];
}

function makeController(
  overrides: {
    api?: FakeUploadApi;
    transport?: FakeTransport;
    maxAttempts?: number;
    save?: (session: ScanSession) => Promise<void>;
  } = {}
): Harness {
  const api = overrides.api ?? new FakeUploadApi();
  const transport = overrides.transport ?? new FakeTransport();
  const saved: ScanSession[] = [];
  let tick = 0;
  const save =
    overrides.save ??
    (async (session: ScanSession) => {
      saved.push(session);
    });

  const controller = new UploadController({
    api,
    transport,
    getCredentials: async () => CREDENTIALS,
    save,
    now: () => 1_700_000_100_000 + tick++,
    maxBytesPerFile: 100 * 1024 * 1024,
    maxAttempts: overrides.maxAttempts,
    cancelPollMs: 5,
  });
  return { controller, api, transport, saved };
}

test('a network timeout is ambiguous and never reported as success', async () => {
  const api = new FakeUploadApi({ get: async (id) => detailFor(id - 500) });
  const transport = new FakeTransport(async () => {
    throw new Error('timeout');
  });
  const { controller } = makeController({ api, transport, maxAttempts: 1 });
  const result = await controller.run(buildSession(1, 'granted'));

  assert.equal(result.assets[0].uploadState, 'unresolved');
  assert.notEqual(result.assets[0].uploadState, 'extracted');
  assert.equal(canFinalizeWithUploads(result), false);
});

test('an interrupted upload that the server did not commit reconciles before retry', async () => {
  // Server reports metadata_only (nothing committed), so a retry is safe.
  const api = new FakeUploadApi({ get: async (id) => detailFor(id - 500) });
  let attempt = 0;
  const transport = new FakeTransport(async () => {
    attempt += 1;
    if (attempt === 1) {
      throw new Error('connection reset');
    }
    return { status: 200, body: JSON.stringify(uploadResponse()) };
  });
  const { controller } = makeController({ api, transport });
  const result = await controller.run(buildSession(1, 'granted'));

  assert.equal(transport.calls.length, 2, 'retried once after reconciling');
  assert.ok(api.getCalls.length >= 1, 'reconciled from server state before retrying');
  assert.equal(result.assets[0].uploadState, 'extracted');
});

test('an ambiguous response reconciles instead of blindly re-uploading when already committed', async () => {
  const api = new FakeUploadApi({
    get: async (id) =>
      detailFor(id - 500, {
        uploadState: 'extracted',
        content: {
          available: true,
          extractionStatus: 'success',
          characterCount: 12,
          wordCount: 3,
          extractedAt: null,
          retentionExpiresAt: null,
        },
      } as Partial<MobileAssetDetail>),
  });
  const transport = new FakeTransport(async () => {
    throw new Error('response lost');
  });
  const { controller } = makeController({ api, transport });
  const result = await controller.run(buildSession(1, 'granted'));

  assert.equal(transport.calls.length, 1, 'no second upload after server confirms commit');
  assert.ok(api.getCalls.length >= 1, 'reconciliation consulted the server');
  assert.equal(result.assets[0].uploadState, 'extracted');
});

test('an expired ticket is recovered with a fresh ticket', async () => {
  let attempt = 0;
  const api = new FakeUploadApi({ get: async (id) => detailFor(id - 500) });
  const transport = new FakeTransport(async () => {
    attempt += 1;
    if (attempt === 1) {
      return {
        status: 404,
        body: JSON.stringify({
          error: { code: 'invalid_or_expired_ticket', message: 'expired' },
        }),
      };
    }
    return { status: 200, body: JSON.stringify(uploadResponse()) };
  });
  const { controller } = makeController({ api, transport });
  const result = await controller.run(buildSession(1, 'granted'));

  assert.equal(api.ticketCalls.length, 2, 'a fresh ticket per attempt');
  assert.equal(result.assets[0].uploadState, 'extracted');
});

test('an interrupted upload recovers when the server eventually reports metadata_only then commit', async () => {
  let attempt = 0;
  const api = new FakeUploadApi({
    get: async (id) => {
      // First reconcile: still metadata_only. Later calls: committed.
      if (attempt <= 1) {
        return detailFor(id - 500);
      }
      return detailFor(id - 500, {
        uploadState: 'extracted',
        content: {
          available: true,
          extractionStatus: 'success',
          characterCount: 5,
          wordCount: 1,
          extractedAt: null,
          retentionExpiresAt: null,
        },
      } as Partial<MobileAssetDetail>);
    },
  });
  const transport = new FakeTransport(async () => {
    attempt += 1;
    if (attempt === 1) {
      throw new Error('interrupted');
    }
    throw new Error('interrupted again');
  });
  const { controller } = makeController({ api, transport });
  const result = await controller.run(buildSession(1, 'granted'));

  assert.equal(result.assets[0].uploadState, 'extracted');
  assert.ok(transport.calls.length <= MAX_ASSET_UPLOAD_ATTEMPTS);
});

test('bounded retry limit stops after exactly three attempts', async () => {
  const api = new FakeUploadApi({ get: async (id) => detailFor(id - 500) });
  const transport = new FakeTransport(async () => {
    throw new Error('timeout');
  });
  const { controller } = makeController({ api, transport });
  const result = await controller.run(buildSession(1, 'granted'));

  assert.equal(transport.calls.length, MAX_ASSET_UPLOAD_ATTEMPTS, '1 try + 2 retries');
  assert.equal(api.ticketCalls.length, MAX_ASSET_UPLOAD_ATTEMPTS);
  assert.equal(result.assets[0].uploadAttempts, MAX_ASSET_UPLOAD_ATTEMPTS);
  assert.equal(result.assets[0].uploadState, 'unresolved');
});

test('unresolved assets block finalization', async () => {
  const api = new FakeUploadApi({ get: async (id) => detailFor(id - 500) });
  const transport = new FakeTransport(async () => {
    throw new Error('timeout');
  });
  const { controller } = makeController({ api, transport });
  const result = await controller.run(buildSession(1, 'granted'));

  assert.equal(result.assets[0].uploadState, 'unresolved');
  assert.equal(canFinalizeWithUploads(result), false, 'finalize is blocked');
  assert.equal(result.status, 'waiting_for_reconciliation');
});

test('explicitly excluding unresolved assets permits finalization', async () => {
  const api = new FakeUploadApi({ get: async (id) => detailFor(id - 500) });
  const transport = new FakeTransport(async () => {
    throw new Error('timeout');
  });
  const { controller } = makeController({ api, transport });
  const blocked = await controller.run(buildSession(1, 'granted'));
  assert.equal(canFinalizeWithUploads(blocked), false);

  const cleared = markBlockingAssetsSkipped(blocked);
  assert.equal(cleared.assets[0].uploadState, 'skipped_unresolved');
  assert.equal(canFinalizeWithUploads(cleared), true, 'explicit exclusion unblocks finalize');
});

test('a second run on a settled session does not re-upload or duplicate work', async () => {
  const transport = new FakeTransport(async () => ({
    status: 200,
    body: JSON.stringify(uploadResponse()),
  }));
  const { controller, api } = makeController({ transport });
  const first = await controller.run(buildSession(1, 'granted'));
  assert.equal(first.assets[0].uploadState, 'extracted');
  const firstUploads = transport.calls.length;
  const firstTickets = api.ticketCalls.length;

  // Re-running must skip settled assets (no longer retryable), so no new work.
  const second = await controller.run(first);
  assert.equal(transport.calls.length, firstUploads, 'no duplicate upload');
  assert.equal(api.ticketCalls.length, firstTickets, 'no duplicate ticket');
  assert.equal(second.assets[0].uploadState, 'extracted');
});

test('re-running a settled multi-asset session is idempotent (no duplicate uploads or tickets)', async () => {
  const transport = new FakeTransport(async () => ({
    status: 200,
    body: JSON.stringify(uploadResponse()),
  }));
  const { controller, api } = makeController({ transport });

  const first = await controller.run(buildSession(3, 'granted'));
  assert.equal(first.assets.every((asset) => asset.uploadState === 'extracted'), true);
  assert.equal(transport.calls.length, 3, 'each of the three assets uploaded once');
  assert.equal(api.ticketCalls.length, 3);

  // A repeat pass over the already-settled session must do no further work.
  const second = await controller.run(first);
  assert.equal(transport.calls.length, 3, 'no duplicate upload on re-run');
  assert.equal(api.ticketCalls.length, 3, 'no duplicate ticket on re-run');
  assert.equal(second.assets.every((asset) => asset.uploadState === 'extracted'), true);
});

test('a multi-asset pass issues exactly one ticket per asset', async () => {
  const seenUris: string[] = [];
  const transport = new FakeTransport(async () => ({
    status: 200,
    body: JSON.stringify(uploadResponse()),
  }));
  const original = transport.upload.bind(transport);
  transport.upload = async (request) => {
    seenUris.push(request.uri);
    return original(request);
  };
  const { controller } = makeController({ transport });

  const result = await controller.run(buildSession(2, 'granted'));

  assert.equal(seenUris.length, 2, 'one upload per asset');
  assert.equal(new Set(seenUris).size, 2, 'no asset uploaded twice');
  assert.equal(result.assets.every((asset) => asset.uploadState === 'extracted'), true);
});

test('tickets and tokens never leak into the persisted session', async () => {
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
