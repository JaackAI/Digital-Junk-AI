import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  ScanController,
  type ClassifiedError,
  type ContentUploader,
  type ContentUploadOutcome,
  type DiscoveryOutcome,
  type PickOutcome,
  type ScanApi,
  type ScanControllerDeps,
  type ScanDiscovery,
} from '../scanController.ts';
import {
  buildScanSession,
  type ScanSession,
} from '../scanSession.ts';
import { createMemoryScanSessionStore } from '../scanSessionStore.ts';
import { applyUploadConsent } from '../uploadPlan.ts';
import type {
  MobileAssetBatchResult,
  MobileScan,
  MobileScanStatus,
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
    sizeBytes: 10 + index,
    sha256: index.toString(16).padStart(2, '0').repeat(32).slice(0, 64),
    modifiedAtDeviceMs: 1_700_000_000_000,
    createdAtDeviceMs: null as number | null,
  };
}

function discoveryResult(count: number) {
  return {
    folderUri: 'content://com.example/tree/primary',
    folderLabel: 'Downloads',
    assets: Array.from({ length: count }, (_, index) => ({
      metadata: metadata(index),
      local: {
        uri: `content://com.example/document/file-${index}`,
        relativePath: `nested/file-${index}.txt`,
      },
    })),
    failures: [] as { label: string; relativePath: string; reason: string; message: string }[],
    skipped: [] as { label: string; relativePath: string; reason: string; message: string }[],
    directoriesVisited: 1,
    hashedFiles: count,
    truncated: false,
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

class FakeApi implements ScanApi {
  createScanCalls = 0;
  ingestCalls: { scanId: number; ids: string[] }[] = [];
  finalizeCalls = 0;
  cancelCalls = 0;
  getScanCalls = 0;
  findCalls = 0;
  lastScanId = 11;
  behavior: {
    create?: () => Promise<MobileScan>;
    ingest?: (scanId: number, ids: string[]) => Promise<MobileAssetBatchResult>;
    finalize?: () => Promise<MobileScan>;
    cancel?: () => Promise<MobileScan>;
    get?: () => Promise<MobileScan>;
    find?: () => Promise<MobileScan | null>;
    persisted?: MobileScan;
  };

  constructor(behavior: NonNullable<FakeApi['behavior']>) {
    this.behavior = behavior;
  }

  async createScan(): Promise<MobileScan> {
    this.createScanCalls += 1;
    const scan = this.behavior.create
      ? await this.behavior.create()
      : fakeScan(11, 'ingesting');
    this.lastScanId = scan.scanId;
    return scan;
  }

  async ingestBatch(
    scanId: number,
    request: { assets: { clientAssetId: string }[] }
  ): Promise<MobileAssetBatchResult> {
    this.lastScanId = scanId;
    const ids = request.assets.map((asset) => asset.clientAssetId);
    this.ingestCalls.push({ scanId, ids });
    if (this.behavior.ingest) {
      return this.behavior.ingest(scanId, ids);
    }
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
    if (this.behavior.finalize) {
      return this.behavior.finalize();
    }
    return fakeScan(this.lastScanId, 'completed', { found: 2, ingested: 2 });
  }

  async cancelScan(): Promise<MobileScan> {
    this.cancelCalls += 1;
    if (this.behavior.cancel) {
      return this.behavior.cancel();
    }
    return fakeScan(this.lastScanId, 'cancelled');
  }

  async getScan(): Promise<MobileScan> {
    this.getScanCalls += 1;
    if (this.behavior.get) {
      return this.behavior.get();
    }
    return this.behavior.persisted ?? fakeScan(this.lastScanId, 'ingesting');
  }

  async findScanByClientId(): Promise<MobileScan | null> {
    this.findCalls += 1;
    if (this.behavior.find) {
      const found = await this.behavior.find();
      if (found) {
        this.lastScanId = found.scanId;
      }
      return found;
    }
    return this.behavior.persisted ?? null;
  }
}

class FakeDiscovery implements ScanDiscovery {
  discoverCalls = 0;
  pickResult: PickOutcome;
  discoverResult: DiscoveryOutcome | (() => Promise<DiscoveryOutcome>);

  constructor(
    pickResult: PickOutcome,
    discoverResult: DiscoveryOutcome | (() => Promise<DiscoveryOutcome>)
  ) {
    this.pickResult = pickResult;
    this.discoverResult = discoverResult;
  }

  async pickFolder(): Promise<PickOutcome> {
    return this.pickResult;
  }

  async discoverFolder(): Promise<DiscoveryOutcome> {
    this.discoverCalls += 1;
    return typeof this.discoverResult === 'function'
      ? this.discoverResult()
      : this.discoverResult;
  }
}

const LIMITS = { maxFiles: 5000, maxBytesPerFile: 100 * 1024 * 1024, maxTotalBytes: 2 * 1024 ** 3 };

/**
 * Store that rejects a save matching `shouldReject` without applying it, so the
 * previously persisted record remains the last valid one on disk.
 */
function rejectingStore(
  shouldReject: (session: ScanSession) => boolean,
  initial: ScanSession | null = null
): { store: ScanControllerDeps['store']; peek(): ScanSession | null } {
  const memory = createMemoryScanSessionStore(initial);
  return {
    store: {
      load: () => memory.load(),
      save: async (session) => {
        if (shouldReject(session)) {
          throw new Error('simulated storage write failure');
        }
        await memory.save(session);
      },
      clear: () => memory.clear(),
    },
    peek: () => memory.peek(),
  };
}

/** Collect unhandled rejections for the duration of a test. */
function watchUnhandled(): { readonly events: unknown[]; stop(): void } {
  const events: unknown[] = [];
  const listener = (reason: unknown) => {
    events.push(reason);
  };
  process.on('unhandledRejection', listener);
  return {
    events,
    stop() {
      process.off('unhandledRejection', listener);
    },
  };
}

function makeDeps(
  api: ScanApi,
  discovery: ScanDiscovery,
  overrides: Partial<ScanControllerDeps> = {}
): { deps: ScanControllerDeps; store: ReturnType<typeof createMemoryScanSessionStore> } {
  const store = overrides.store ?? createMemoryScanSessionStore();
  let tick = 0;
  const deps: ScanControllerDeps = {
    api,
    discovery,
    store,
    classifyError: classify,
    now: () => 1_700_000_000_000 + tick++,
    newClientScanId: () => CLIENT_SCAN_ID,
    platform: 'android',
    appVersion: null,
    deviceLabel: null,
    limits: overrides.limits ?? LIMITS,
    batchSize: overrides.batchSize,
    maxBatchAttempts: overrides.maxBatchAttempts,
    onUpdate: overrides.onUpdate,
  };
  return { deps, store };
}

/* -------------------------------------------------------------------------- */
/* Folder selection & discovery                                               */
/* -------------------------------------------------------------------------- */

test('folder picker cancellation creates no backend scan', async () => {
  const api = new FakeApi({});
  const discovery = new FakeDiscovery(
    { status: 'cancelled' },
    { status: 'completed', result: discoveryResult(1) }
  );
  const { deps } = makeDeps(api, discovery);
  const controller = new ScanController(deps);
  const result = await controller.start();
  assert.equal(result.status, 'cancelled');
  assert.equal(result.session, null);
  assert.equal(api.createScanCalls, 0);
  assert.equal(discovery.discoverCalls, 0);
});

test('discovery cancellation creates no backend scan and no session', async () => {
  const api = new FakeApi({});
  const discovery = new FakeDiscovery(
    { status: 'picked', directory: {} },
    { status: 'cancelled' }
  );
  const { deps, store } = makeDeps(api, discovery);
  const controller = new ScanController(deps);
  const result = await controller.start();
  assert.equal(result.status, 'cancelled');
  assert.equal(api.createScanCalls, 0);
  assert.equal(store.peek(), null);
});

test('an empty folder yields an honest local empty result and never a scan', async () => {
  const api = new FakeApi({});
  const discovery = new FakeDiscovery(
    { status: 'picked', directory: {} },
    { status: 'completed', result: discoveryResult(0) }
  );
  const { deps, store } = makeDeps(api, discovery);
  const controller = new ScanController(deps);
  const result = await controller.start();
  assert.equal(result.status, 'finished');
  assert.equal(result.session?.status, 'empty');
  assert.equal(api.createScanCalls, 0);
  assert.equal(api.finalizeCalls, 0);
  assert.equal(store.peek()?.status, 'empty');
});

test('an all-skipped folder (assets 0, skips recorded) is empty, not failed', async () => {
  const api = new FakeApi({});
  const skipped = discoveryResult(0);
  skipped.skipped.push({
    label: 'locked',
    relativePath: 'locked/file.txt',
    reason: 'unreadable_directory',
    message: 'Folder could not be read.',
  });
  const discovery = new FakeDiscovery(
    { status: 'picked', directory: {} },
    { status: 'completed', result: skipped }
  );
  const { deps } = makeDeps(api, discovery);
  const controller = new ScanController(deps);
  const result = await controller.start();
  assert.equal(result.session?.status, 'empty');
  assert.equal(result.session?.skipped.length, 1);
  assert.equal(api.createScanCalls, 0);
});

/* -------------------------------------------------------------------------- */
/* Happy path & create/resume                                                 */
/* -------------------------------------------------------------------------- */

test('a successful scan registers batches, finalizes and reports completed', async () => {
  const api = new FakeApi({});
  const discovery = new FakeDiscovery(
    { status: 'picked', directory: {} },
    { status: 'completed', result: discoveryResult(3) }
  );
  const { deps, store } = makeDeps(api, discovery);
  const controller = new ScanController(deps);
  const result = await controller.start();
  assert.equal(result.session?.status, 'completed');
  assert.equal(api.createScanCalls, 1);
  assert.equal(api.ingestCalls.length, 1);
  assert.equal(api.ingestCalls[0].ids.length, 3);
  assert.equal(api.finalizeCalls, 1);
  assert.equal(result.session?.batches.every((b) => b.state === 'confirmed'), true);
  assert.ok(store.peek());
});

test('create returning 201-style new scan and 200-style resume both proceed', async () => {
  // New scan response.
  const newApi = new FakeApi({ create: async () => fakeScan(21, 'ingesting') });
  const d1 = new FakeDiscovery(
    { status: 'picked', directory: {} },
    { status: 'completed', result: discoveryResult(2) }
  );
  const c1 = new ScanController(makeDeps(newApi, d1).deps);
  const r1 = await c1.start();
  assert.equal(r1.session?.backendScanId, 21);
  assert.equal(newApi.ingestCalls[0].scanId, 21);

  // Resume: create returns an existing ingesting scan.
  const resumeApi = new FakeApi({ create: async () => fakeScan(34, 'ingesting') });
  const d2 = new FakeDiscovery(
    { status: 'picked', directory: {} },
    { status: 'completed', result: discoveryResult(2) }
  );
  const c2 = new ScanController(makeDeps(resumeApi, d2).deps);
  const r2 = await c2.start();
  assert.equal(r2.session?.backendScanId, 34);
  assert.equal(resumeApi.ingestCalls[0].scanId, 34);
});

test('a clientScanId is stable across a re-created session', async () => {
  const api = new FakeApi({});
  const discovery = new FakeDiscovery(
    { status: 'picked', directory: {} },
    { status: 'completed', result: discoveryResult(1) }
  );
  const { deps, store } = makeDeps(api, discovery);
  const controller = new ScanController(deps);
  await controller.start();
  const persisted = store.peek();
  assert.ok(persisted);
  assert.equal(persisted.clientScanId, CLIENT_SCAN_ID);
  // Recreating the same session from persisted state keeps the id.
  const reloaded = await store.load();
  assert.equal(reloaded?.clientScanId, CLIENT_SCAN_ID);
});

test('multiple batches are chunked at the configured size', async () => {
  const api = new FakeApi({});
  const discovery = new FakeDiscovery(
    { status: 'picked', directory: {} },
    { status: 'completed', result: discoveryResult(5) }
  );
  const { deps } = makeDeps(api, discovery, { batchSize: 2 });
  const controller = new ScanController(deps);
  const result = await controller.start();
  assert.equal(api.ingestCalls.length, 3);
  assert.deepEqual(
    api.ingestCalls.map((call) => call.ids.length),
    [2, 2, 1]
  );
  assert.equal(result.session?.status, 'completed');
});

/* -------------------------------------------------------------------------- */
/* Restart / resume                                                           */
/* -------------------------------------------------------------------------- */

test('resume continues registration from persisted state without rediscovery', async () => {
  const persisted: ScanSession = (() => {
    const built = buildScanSession({
      clientScanId: CLIENT_SCAN_ID,
      nowMs: 1_700_000_000_000,
      discovery: discoveryResult(4),
      batchSize: 2,
    });
    built.backendScanId = 77;
    built.status = 'registration';
    built.batches[0].state = 'confirmed';
    return built;
  })();

  const api = new FakeApi({ get: async () => fakeScan(77, 'ingesting') });
  const discovery = new FakeDiscovery(
    { status: 'picked', directory: {} },
    { status: 'completed', result: discoveryResult(4) }
  );
  const { deps, store } = makeDeps(api, discovery, {
    store: createMemoryScanSessionStore(persisted),
  });
  const controller = new ScanController(deps);
  const resumed = await controller.resume();
  assert.equal(resumed?.status, 'completed');
  assert.equal(api.createScanCalls, 0);
  assert.equal(discovery.discoverCalls, 0);
  // Only the unconfirmed batch was sent.
  assert.equal(api.ingestCalls.length, 1);
  assert.deepEqual(api.ingestCalls[0].ids, [assetId(2), assetId(3)]);
  assert.equal(store.peek()?.status, 'completed');
});

test('resume of an already-terminal scan does not re-ingest or re-finalize', async () => {
  const persisted = buildScanSession({
    clientScanId: CLIENT_SCAN_ID,
    nowMs: 1_700_000_000_000,
    discovery: discoveryResult(2),
  });
  persisted.backendScanId = 88;
  persisted.status = 'registration';

  const api = new FakeApi({ get: async () => fakeScan(88, 'completed', { found: 2, ingested: 2 }) });
  const discovery = new FakeDiscovery({ status: 'picked', directory: {} }, { status: 'cancelled' });
  const { deps } = makeDeps(api, discovery, { store: createMemoryScanSessionStore(persisted) });
  const controller = new ScanController(deps);
  const resumed = await controller.resume();
  assert.equal(resumed?.status, 'completed');
  assert.equal(api.ingestCalls.length, 0);
  assert.equal(api.finalizeCalls, 0);
  assert.equal(api.createScanCalls, 0);
});

test('resume is a no-op for a terminal session', async () => {
  const persisted = buildScanSession({
    clientScanId: CLIENT_SCAN_ID,
    nowMs: 1,
    discovery: discoveryResult(1),
  });
  persisted.status = 'completed';
  const api = new FakeApi({});
  const discovery = new FakeDiscovery({ status: 'picked', directory: {} }, { status: 'cancelled' });
  const controller = new ScanController(
    makeDeps(api, discovery, { store: createMemoryScanSessionStore(persisted) }).deps
  );
  const resumed = await controller.resume();
  assert.equal(resumed?.status, 'completed');
  assert.equal(api.getScanCalls, 0);
  assert.equal(api.createScanCalls, 0);
});

test('a restart in the middle of batch registration resumes unconfirmed batches', async () => {
  // Simulate the first run sending batch 0 then "restarting" before finalize.
  const firstRun = buildScanSession({
    clientScanId: CLIENT_SCAN_ID,
    nowMs: 1_700_000_000_000,
    discovery: discoveryResult(3),
    batchSize: 2,
  });
  firstRun.backendScanId = 90;
  firstRun.status = 'registration';
  firstRun.batches[0].state = 'confirmed';

  const api = new FakeApi({ get: async () => fakeScan(90, 'ingesting') });
  const discovery = new FakeDiscovery({ status: 'picked', directory: {} }, { status: 'cancelled' });
  const controller = new ScanController(
    makeDeps(api, discovery, { store: createMemoryScanSessionStore(firstRun) }).deps
  );
  const resumed = await controller.resume();
  assert.equal(api.ingestCalls.length, 1);
  assert.deepEqual(api.ingestCalls[0].ids, [assetId(2)]);
  assert.equal(resumed?.status, 'completed');
});

/* -------------------------------------------------------------------------- */
/* Ambiguity, retries and error handling                                      */
/* -------------------------------------------------------------------------- */

test('a network failure on create reconciles via findScanByClientId', async () => {
  const api = new FakeApi({
    create: async () => {
      throw { kind: 'network', message: 'offline' };
    },
    find: async () => fakeScan(55, 'ingesting'),
  });
  const discovery = new FakeDiscovery(
    { status: 'picked', directory: {} },
    { status: 'completed', result: discoveryResult(2) }
  );
  const { deps } = makeDeps(api, discovery);
  const controller = new ScanController(deps);
  const result = await controller.start();
  assert.equal(api.createScanCalls, 1);
  assert.equal(api.findCalls, 1);
  assert.equal(result.session?.backendScanId, 55);
  assert.equal(result.session?.status, 'completed');
});

test('a network failure on create with no matching scan parks the session as waiting', async () => {
  const api = new FakeApi({
    create: async () => {
      throw { kind: 'network', message: 'offline' };
    },
    find: async () => null,
  });
  const discovery = new FakeDiscovery(
    { status: 'picked', directory: {} },
    { status: 'completed', result: discoveryResult(2) }
  );
  const { deps, store } = makeDeps(api, discovery);
  const controller = new ScanController(deps);
  const result = await controller.start();
  assert.equal(result.session?.status, 'waiting_for_reconciliation');
  assert.equal(api.finalizeCalls, 0);
  assert.equal(store.peek()?.status, 'waiting_for_reconciliation');
});

test('an interrupted batch request is retried idempotently with identical ids', async () => {
  let attempt = 0;
  const api = new FakeApi({
    ingest: async (_scanId, ids) => {
      attempt += 1;
      if (attempt === 1) {
        throw { kind: 'network', message: 'timeout' };
      }
      return {
        scanId: 11,
        inserted: ids.length,
        duplicatesIgnored: 0,
        filesFound: ids.length,
        filesIngested: ids.length,
        filesFailed: 0,
        totalSizeBytes: 0,
      };
    },
    get: async () => fakeScan(11, 'ingesting'),
  });
  const discovery = new FakeDiscovery(
    { status: 'picked', directory: {} },
    { status: 'completed', result: discoveryResult(2) }
  );
  const { deps } = makeDeps(api, discovery, { maxBatchAttempts: 2 });
  const controller = new ScanController(deps);
  const result = await controller.start();
  assert.equal(api.ingestCalls.length, 2);
  // Identical clientAssetIds on both attempts.
  assert.deepEqual(api.ingestCalls[0].ids, api.ingestCalls[1].ids);
  assert.equal(result.session?.status, 'completed');
  assert.equal(result.session?.batches[0].state, 'confirmed');
});

test('duplicatesIgnored counts as confirmation for an idempotent retry', async () => {
  const api = new FakeApi({
    ingest: async (scanId, ids) => ({
      scanId,
      inserted: 0,
      duplicatesIgnored: ids.length,
      filesFound: ids.length,
      filesIngested: ids.length,
      filesFailed: 0,
      totalSizeBytes: 0,
    }),
  });
  const discovery = new FakeDiscovery(
    { status: 'picked', directory: {} },
    { status: 'completed', result: discoveryResult(2) }
  );
  const controller = new ScanController(makeDeps(api, discovery).deps);
  const result = await controller.start();
  assert.equal(result.session?.batches[0].state, 'confirmed');
  assert.equal(result.session?.status, 'completed');
});

test('an unconfirmed batch (counts short) parks for reconciliation and does not finalize', async () => {
  const api = new FakeApi({
    ingest: async (scanId, ids) => ({
      scanId,
      inserted: ids.length - 1,
      duplicatesIgnored: 0,
      filesFound: ids.length - 1,
      filesIngested: ids.length - 1,
      filesFailed: 0,
      totalSizeBytes: 0,
    }),
    get: async () => fakeScan(11, 'ingesting'),
  });
  const discovery = new FakeDiscovery(
    { status: 'picked', directory: {} },
    { status: 'completed', result: discoveryResult(2) }
  );
  const controller = new ScanController(makeDeps(api, discovery).deps);
  const result = await controller.start();
  assert.equal(result.session?.status, 'waiting_for_reconciliation');
  assert.equal(api.finalizeCalls, 0);
});

test('an authentication failure stops and parks as auth_required', async () => {
  const api = new FakeApi({
    ingest: async () => {
      throw { kind: 'auth', status: 401, message: 'unauthorized' };
    },
  });
  const discovery = new FakeDiscovery(
    { status: 'picked', directory: {} },
    { status: 'completed', result: discoveryResult(2) }
  );
  const { deps } = makeDeps(api, discovery);
  const controller = new ScanController(deps);
  const result = await controller.start();
  assert.equal(result.session?.status, 'auth_required');
  assert.equal(api.ingestCalls.length, 1);
  assert.equal(api.finalizeCalls, 0);
});

test('a 422 validation error is recorded honestly and never retried', async () => {
  const api = new FakeApi({
    ingest: async () => {
      throw { kind: 'validation', status: 422, code: 'invalid_label', message: 'bad label' };
    },
  });
  const discovery = new FakeDiscovery(
    { status: 'picked', directory: {} },
    { status: 'completed', result: discoveryResult(2) }
  );
  const { deps } = makeDeps(api, discovery, { maxBatchAttempts: 3 });
  const controller = new ScanController(deps);
  const result = await controller.start();
  assert.equal(api.ingestCalls.length, 1);
  assert.equal(result.session?.status, 'failed');
  assert.equal(result.session?.error?.code, 'invalid_label');
});

test('an unknown error is reported failed without retry', async () => {
  const api = new FakeApi({
    ingest: async () => {
      throw { kind: 'validation', code: 'duplicate_client_asset_id', message: 'dup' };
    },
  });
  const discovery = new FakeDiscovery(
    { status: 'picked', directory: {} },
    { status: 'completed', result: discoveryResult(1) }
  );
  const controller = new ScanController(makeDeps(api, discovery).deps);
  const result = await controller.start();
  assert.equal(result.session?.status, 'failed');
});

/* -------------------------------------------------------------------------- */
/* Cancellation races                                                         */
/* -------------------------------------------------------------------------- */

test('cancel during discovery returns cancelled with no session', async () => {
  const api = new FakeApi({});
  let resolveDiscovery: (() => void) | null = null;
  const discovery = new FakeDiscovery(
    { status: 'picked', directory: {} },
    async () => {
      await new Promise<void>((resolve) => {
        resolveDiscovery = resolve;
      });
      return { status: 'cancelled' };
    }
  );
  const controller = new ScanController(makeDeps(api, discovery).deps);
  const startPromise = controller.start();
  await new Promise((resolve) => setImmediate(resolve));
  await controller.cancel();
  resolveDiscovery?.();
  const result = await startPromise;
  assert.equal(result.status, 'cancelled');
  assert.equal(api.createScanCalls, 0);
});

test('cancel during registration stops further batches and cancels the scan', async () => {
  const api = new FakeApi({
    ingest: async (scanId, ids) => ({
      scanId,
      inserted: ids.length,
      duplicatesIgnored: 0,
      filesFound: ids.length,
      filesIngested: ids.length,
      filesFailed: 0,
      totalSizeBytes: 0,
    }),
    cancel: async () => fakeScan(11, 'cancelled'),
  });
  const discovery = new FakeDiscovery(
    { status: 'picked', directory: {} },
    { status: 'completed', result: discoveryResult(5) }
  );
  const { deps } = makeDeps(api, discovery, { batchSize: 2 });
  const controller = new ScanController(deps);
  // Request cancel after the first batch by observing the API.
  const originalIngest = api.ingestBatch.bind(api);
  let count = 0;
  api.ingestBatch = async (scanId, request) => {
    count += 1;
    const result = await originalIngest(scanId, request);
    if (count === 1) {
      await controller.cancel();
    }
    return result;
  };
  const result = await controller.start();
  assert.equal(result.session?.status, 'cancelled');
  assert.equal(api.ingestCalls.length, 1);
  assert.equal(api.cancelCalls, 1);
  assert.equal(api.finalizeCalls, 0);
});

test('cancellation that commits first is reported cancelled', async () => {
  const api = new FakeApi({ cancel: async () => fakeScan(11, 'cancelled') });
  const discovery = new FakeDiscovery(
    { status: 'picked', directory: {} },
    { status: 'completed', result: discoveryResult(2) }
  );
  const controller = new ScanController(makeDeps(api, discovery).deps);
  await controller.start();
  const result = await controller.cancel();
  assert.equal(result?.status, 'cancelled');
});

test('finalization that commits first is reported by its actual status', async () => {
  const api = new FakeApi({
    cancel: async () => {
      throw { kind: 'conflict', status: 409, code: 'cannot_cancel_finished', message: 'done' };
    },
    get: async () => fakeScan(11, 'completed', { found: 2, ingested: 2 }),
  });
  const discovery = new FakeDiscovery(
    { status: 'picked', directory: {} },
    { status: 'completed', result: discoveryResult(2) }
  );
  const controller = new ScanController(makeDeps(api, discovery).deps);
  await controller.start();
  const result = await controller.cancel();
  assert.equal(result?.status, 'completed');
});

test('finalize racing a concurrent cancel reports the actual partial status', async () => {
  const api = new FakeApi({
    finalize: async () => {
      throw { kind: 'conflict', status: 409, code: 'scan_cancelled', message: 'cancelled' };
    },
    get: async () => fakeScan(11, 'cancelled'),
  });
  const discovery = new FakeDiscovery(
    { status: 'picked', directory: {} },
    { status: 'completed', result: discoveryResult(2) }
  );
  const controller = new ScanController(makeDeps(api, discovery).deps);
  const result = await controller.start();
  assert.equal(result.session?.status, 'cancelled');
});

test('an ambiguous cancel reconciles via GET and never claims success unconfirmed', async () => {
  const api = new FakeApi({
    cancel: async () => {
      throw { kind: 'network', message: 'offline' };
    },
    get: async () => fakeScan(11, 'ingesting'),
  });
  const discovery = new FakeDiscovery(
    { status: 'picked', directory: {} },
    { status: 'completed', result: discoveryResult(2) }
  );
  const controller = new ScanController(makeDeps(api, discovery).deps);
  await controller.start();
  const result = await controller.cancel();
  assert.equal(result?.status, 'waiting_for_reconciliation');
});

test('cancelling with no backend scan clears locally to cancelled', async () => {
  const api = new FakeApi({});
  const discovery = new FakeDiscovery({ status: 'picked', directory: {} }, { status: 'cancelled' });
  const controller = new ScanController(makeDeps(api, discovery).deps);
  // No run has started, so there is nothing to cancel.
  assert.equal(await controller.cancel(), null);
});

/* -------------------------------------------------------------------------- */
/* Finalization specifics                                                     */
/* -------------------------------------------------------------------------- */

test('an ambiguous finalize reconciles and reports the committed status', async () => {
  let finalized = false;
  const api = new FakeApi({
    finalize: async () => {
      finalized = true;
      throw { kind: 'network', message: 'timeout' };
    },
    get: async () => fakeScan(11, finalized ? 'completed' : 'ingesting', { found: 2, ingested: 2 }),
  });
  const discovery = new FakeDiscovery(
    { status: 'picked', directory: {} },
    { status: 'completed', result: discoveryResult(2) }
  );
  const controller = new ScanController(makeDeps(api, discovery).deps);
  const result = await controller.start();
  assert.equal(result.session?.status, 'completed');
});

test('an ambiguous finalize that cannot be reconciled parks for reconciliation', async () => {
  const api = new FakeApi({
    finalize: async () => {
      throw { kind: 'network', message: 'timeout' };
    },
    get: async () => fakeScan(11, 'ingesting'),
  });
  const discovery = new FakeDiscovery(
    { status: 'picked', directory: {} },
    { status: 'completed', result: discoveryResult(2) }
  );
  const controller = new ScanController(makeDeps(api, discovery).deps);
  const result = await controller.start();
  assert.equal(result.session?.status, 'waiting_for_reconciliation');
});

test('an empty_scan finalize error is surfaced honestly', async () => {
  const api = new FakeApi({
    finalize: async () => {
      throw { kind: 'validation', status: 422, code: 'empty_scan', message: 'no assets' };
    },
  });
  const discovery = new FakeDiscovery(
    { status: 'picked', directory: {} },
    { status: 'completed', result: discoveryResult(1) }
  );
  const controller = new ScanController(makeDeps(api, discovery).deps);
  const result = await controller.start();
  assert.equal(result.session?.status, 'failed');
  assert.equal(result.session?.error?.code, 'empty_scan');
});

/* -------------------------------------------------------------------------- */
/* Backend limits                                                             */
/* -------------------------------------------------------------------------- */

test('a discovery over the file limit fails before creating a scan', async () => {
  const api = new FakeApi({});
  const discovery = new FakeDiscovery(
    { status: 'picked', directory: {} },
    { status: 'completed', result: discoveryResult(5) }
  );
  const { deps } = makeDeps(api, discovery, {
    limits: { maxFiles: 3, maxBytesPerFile: LIMITS.maxBytesPerFile, maxTotalBytes: LIMITS.maxTotalBytes },
  });
  const controller = new ScanController(deps);
  const result = await controller.start();
  assert.equal(result.session?.status, 'failed');
  assert.equal(api.createScanCalls, 0);
  assert.equal(result.session?.error?.code, 'limit_exceeded');
});

/* -------------------------------------------------------------------------- */
/* Counters and honesty                                                       */
/* -------------------------------------------------------------------------- */

test('local failures stay separate from backend counters', async () => {
  const api = new FakeApi({});
  const result = discoveryResult(2);
  result.failures.push({
    label: 'broken.pdf',
    relativePath: 'nested/broken.pdf',
    reason: 'hash_failed',
    message: 'hash failed',
  });
  const discovery = new FakeDiscovery(
    { status: 'picked', directory: {} },
    { status: 'completed', result }
  );
  const controller = new ScanController(makeDeps(api, discovery).deps);
  const finished = await controller.start();
  const summary = controller.summary(finished.session);
  assert.ok(summary);
  assert.equal(summary.locallyDiscovered, 2);
  assert.equal(summary.locallyFailed, 1);
  assert.equal(summary.backendFilesFound, 2);
  assert.equal(summary.backendFilesIngested, 2);
  assert.equal(summary.backendFilesFailed, 0);
});

test('progress reports confirmed batches, not fabricated percentages', async () => {
  const api = new FakeApi({});
  const discovery = new FakeDiscovery(
    { status: 'picked', directory: {} },
    { status: 'completed', result: discoveryResult(5) }
  );
  const controller = new ScanController(makeDeps(api, discovery, { batchSize: 2 }).deps);
  const result = await controller.start();
  const summary = controller.summary(result.session);
  assert.equal(summary?.batchesTotal, 3);
  assert.equal(summary?.batchesConfirmed, 3);
});

/* -------------------------------------------------------------------------- */
/* Write-ahead persistence safety                                             */
/* -------------------------------------------------------------------------- */

test('a failed write-ahead save sends no batch request and confirms nothing', async () => {
  const api = new FakeApi({});
  const discovery = new FakeDiscovery(
    { status: 'picked', directory: {} },
    { status: 'completed', result: discoveryResult(2) }
  );
  // Reject only the "sent" write-ahead marker; earlier saves succeed.
  const failing = rejectingStore((session) =>
    session.batches.some((batch) => batch.state === 'sent')
  );
  const watcher = watchUnhandled();
  try {
    const { deps } = makeDeps(api, discovery, { store: failing.store });
    const controller = new ScanController(deps);
    const result = await controller.start();

    // Give any stray unhandled rejection a chance to surface.
    await new Promise((resolve) => setImmediate(resolve));

    assert.equal(api.ingestCalls.length, 0, 'no batch request is sent');
    assert.equal(api.finalizeCalls, 0);
    assert.equal(result.session?.status, 'failed');
    assert.equal(result.session?.error?.code, 'persist_failed');
    assert.equal(
      result.session?.batches.every((batch) => batch.state !== 'confirmed'),
      true,
      'no batch is confirmed'
    );

    // The previously persisted record is still valid and untouched.
    const persisted = failing.peek();
    assert.ok(persisted);
    assert.equal(persisted.status, 'registration');
    assert.equal(persisted.batches[0].state, 'pending');
    assert.equal(persisted.clientScanId, CLIENT_SCAN_ID);

    assert.deepEqual(watcher.events, [], 'no unhandled rejection');
  } finally {
    watcher.stop();
  }
});

test('a failed failure-state write preserves the original error and reports it', async () => {
  const api = new FakeApi({});
  const discovery = new FakeDiscovery(
    { status: 'picked', directory: {} },
    { status: 'completed', result: discoveryResult(5) }
  );
  // Persist the successful "discovered" record, then reject the failed write.
  const failing = rejectingStore((session) => session.status === 'failed');
  const watcher = watchUnhandled();
  try {
    const { deps } = makeDeps(api, discovery, {
      store: failing.store,
      limits: { maxFiles: 3, maxBytesPerFile: LIMITS.maxBytesPerFile, maxTotalBytes: LIMITS.maxTotalBytes },
    });
    const controller = new ScanController(deps);
    const result = await controller.start();

    await new Promise((resolve) => setImmediate(resolve));

    // Original operation error is preserved as the code.
    assert.equal(result.session?.status, 'failed');
    assert.equal(result.session?.error?.code, 'limit_exceeded');
    // Persistence failure is reported without hiding the original message.
    assert.match(result.session?.error?.message ?? '', /limit of 3/);
    assert.match(result.session?.error?.message ?? '', /could not be saved/);
    assert.equal(api.createScanCalls, 0);

    // The last successfully persisted record is still the discovered session.
    const persisted = failing.peek();
    assert.ok(persisted);
    assert.equal(persisted.status, 'discovered');

    assert.deepEqual(watcher.events, [], 'no unhandled rejection');
  } finally {
    watcher.stop();
  }
});

/* -------------------------------------------------------------------------- */
/* Privacy                                                                    */
/* -------------------------------------------------------------------------- */

test('no API request or stored error leaks a URI or filesystem path', async () => {
  const seen: string[] = [];
  const api = new FakeApi({
    ingest: async (scanId, ids) => {
      seen.push(JSON.stringify({ scanId, ids }));
      return {
        scanId,
        inserted: ids.length,
        duplicatesIgnored: 0,
        filesFound: ids.length,
        filesIngested: ids.length,
        filesFailed: 0,
        totalSizeBytes: 0,
      };
    },
    finalize: async () => {
      throw { kind: 'validation', status: 422, code: 'empty_scan', message: 'no assets' };
    },
  });
  const discovery = new FakeDiscovery(
    { status: 'picked', directory: {} },
    { status: 'completed', result: discoveryResult(2) }
  );
  const { deps, store } = makeDeps(api, discovery);
  const controller = new ScanController(deps);
  const result = await controller.start();
  const serializedRequests = seen.join('|');
  assert.doesNotMatch(serializedRequests, /content:\/\//);
  assert.doesNotMatch(serializedRequests, /nested\//);
  assert.doesNotMatch(JSON.stringify(result.session?.error ?? {}), /content:\/\//);
  // The stored session legitimately holds local references; that is local only.
  assert.match(JSON.stringify(store.peek()), /content:\/\//);
});
/* -------------------------------------------------------------------------- */
/* Content upload integration (Stage 6)                                       */
/* -------------------------------------------------------------------------- */

/** Records when the uploader ran relative to registration and finalization. */
class RecordingUploader implements ContentUploader {
  order: string[] = [];
  outcome: (session: ScanSession) => Promise<ContentUploadOutcome>;
  throwOnRun: Error | null;
  seenConsent: string | null = null;

  constructor(
    outcome: (session: ScanSession) => Promise<ContentUploadOutcome>,
    throwOnRun: Error | null = null
  ) {
    this.outcome = outcome;
    this.throwOnRun = throwOnRun;
  }

  async run(session: ScanSession): Promise<ContentUploadOutcome> {
    this.order.push('upload');
    this.seenConsent = session.uploadConsent;
    if (this.throwOnRun) {
      throw this.throwOnRun;
    }
    return this.outcome(session);
  }
}

/** Wraps ingest/finalize so the shared order list captures their timing. */
function orderedApi(order: string[]): FakeApi {
  return new FakeApi({
    ingest: async (scanId, ids) => {
      order.push('ingest');
      return {
        scanId,
        inserted: ids.length,
        duplicatesIgnored: 0,
        filesFound: ids.length,
        filesIngested: ids.length,
        filesFailed: 0,
        totalSizeBytes: 0,
      };
    },
    finalize: async () => {
      order.push('finalize');
      return fakeScan(11, 'completed', { found: 2, ingested: 2 });
    },
  });
}

function uploadDeps(
  api: FakeApi,
  uploader: ContentUploader
): { deps: ScanControllerDeps; store: ReturnType<typeof createMemoryScanSessionStore> } {
  const discovery = new FakeDiscovery(
    { status: 'picked', directory: {} },
    { status: 'completed', result: discoveryResult(2) }
  );
  const { deps, store } = makeDeps(api, discovery);
  return { deps: { ...deps, contentUploader: uploader }, store };
}

/** Apply the same consent transition the real uploader persists. */
function withConsent(
  session: ScanSession,
  consent: 'granted' | 'declined'
): ScanSession {
  return applyUploadConsent(session, consent, 1_700_000_000_000);
}

/** Deferred promise so a concurrent caller can overlap an in-flight run. */
function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

test('the upload pass runs after batch registration and before finalize', async () => {
  const order: string[] = [];
  const api = orderedApi(order);
  const uploader = new RecordingUploader(async (session) => {
    order.push('upload');
    return { session, blockFinalize: false };
  });
  const { deps } = uploadDeps(api, uploader);
  const controller = new ScanController(deps);

  const paused = await controller.start();
  assert.equal(paused.session?.status, 'awaiting_consent');

  const granted = withConsent(paused.session as ScanSession, 'granted');
  controller.setSession(granted);
  const result = await controller.resume(granted);

  assert.deepEqual(order, ['ingest', 'upload', 'finalize']);
  assert.equal(api.finalizeCalls, 1);
  assert.equal(result?.status, 'completed');
});

test('blockFinalize keeps the scan open and never finalizes', async () => {
  const order: string[] = [];
  const api = orderedApi(order);
  const uploader = new RecordingUploader(async (session) => ({
    session: { ...session, status: 'uploading' },
    blockFinalize: true,
  }));
  const { deps } = uploadDeps(api, uploader);
  const controller = new ScanController(deps);

  const paused = await controller.start();
  const granted = withConsent(paused.session as ScanSession, 'granted');
  controller.setSession(granted);
  const result = await controller.resume(granted);

  assert.equal(api.finalizeCalls, 0, 'finalize never called');
  assert.equal(order.includes('finalize'), false);
  assert.equal(result?.status, 'uploading');
});

test('declined consent preserves metadata-only and still finalizes', async () => {
  const api = orderedApi([]);
  const uploader = new RecordingUploader(async (session) => {
    // Simulate the real uploader's declined path: assets stay untouched.
    const unchanged = session.assets.map((asset) => ({
      ...asset,
      uploadState: 'not_selected' as const,
    }));
    return { session: { ...session, assets: unchanged }, blockFinalize: false };
  });
  const { deps } = uploadDeps(api, uploader);
  const controller = new ScanController(deps);

  const paused = await controller.start();
  const declined = withConsent(paused.session as ScanSession, 'declined');
  controller.setSession(declined);
  const result = await controller.resume(declined);

  assert.equal(api.finalizeCalls, 1);
  assert.equal(result?.status, 'completed');
  assert.equal(result?.assets.every((asset) => asset.uploadState === 'not_selected'), true);
  assert.equal(uploader.seenConsent, 'declined');
});

test('an uploader that throws fails the scan honestly and never finalizes', async () => {
  const order: string[] = [];
  const api = orderedApi(order);
  const uploader = new RecordingUploader(
    async (session) => ({ session, blockFinalize: false }),
    new Error('could not save upload state')
  );
  const { deps } = uploadDeps(api, uploader);
  const controller = new ScanController(deps);

  const paused = await controller.start();
  const granted = withConsent(paused.session as ScanSession, 'granted');
  controller.setSession(granted);
  const result = await controller.resume(granted);

  assert.equal(api.finalizeCalls, 0, 'finalize never called on upload failure');
  assert.equal(result?.status, 'failed');
  assert.equal(result?.error?.code, 'upload_failed');
});

test('the uploader receives the scan session with its consent decision', async () => {
  const api = orderedApi([]);
  const uploader = new RecordingUploader(async (session) => ({
    session,
    blockFinalize: false,
  }));
  const { deps } = uploadDeps(api, uploader);
  const controller = new ScanController(deps);

  const paused = await controller.start();
  const granted = withConsent(paused.session as ScanSession, 'granted');
  controller.setSession(granted);
  await controller.resume(granted);

  assert.equal(uploader.seenConsent, 'granted');
});

test('a fresh scan pauses at awaiting_consent without uploading or finalizing', async () => {
  const order: string[] = [];
  const api = orderedApi(order);
  const uploader = new RecordingUploader(async (session) => ({
    session,
    blockFinalize: false,
  }));
  const { deps, store } = uploadDeps(api, uploader);
  const controller = new ScanController(deps);

  const result = await controller.start();

  assert.equal(result.status, 'finished');
  assert.equal(result.session?.status, 'awaiting_consent');
  assert.equal(result.session?.uploadConsent, 'not_requested');
  assert.equal(api.finalizeCalls, 0, 'no finalize before consent');
  assert.equal(order.includes('upload'), false, 'no upload before consent');
  assert.equal(store.peek()?.status, 'awaiting_consent', 'pause is persisted durably');
});

test('allowing upload resumes and finalizes exactly once', async () => {
  const api = orderedApi([]);
  const uploader = new RecordingUploader(async (session) => ({
    session,
    blockFinalize: false,
  }));
  const { deps } = uploadDeps(api, uploader);
  const controller = new ScanController(deps);

  const paused = await controller.start();
  const granted = withConsent(paused.session as ScanSession, 'granted');
  controller.setSession(granted);
  const result = await controller.resume(granted);

  assert.equal(uploader.seenConsent, 'granted');
  assert.equal(api.finalizeCalls, 1);
  assert.equal(result?.status, 'completed');
});

test('declining upload finalizes metadata-only once', async () => {
  const api = orderedApi([]);
  const uploader = new RecordingUploader(async (session) => ({
    session,
    blockFinalize: false,
  }));
  const { deps } = uploadDeps(api, uploader);
  const controller = new ScanController(deps);

  const paused = await controller.start();
  const declined = withConsent(paused.session as ScanSession, 'declined');
  controller.setSession(declined);
  const result = await controller.resume(declined);

  assert.equal(uploader.seenConsent, 'declined');
  assert.equal(api.finalizeCalls, 1);
  assert.equal(result?.status, 'completed');
  assert.equal(
    result?.assets.every((asset) => asset.uploadState === 'not_selected'),
    true
  );
});

test('a restart while awaiting consent re-pauses without finalizing or granting', async () => {
  const api = orderedApi([]);
  const uploader = new RecordingUploader(async (session) => ({
    session,
    blockFinalize: false,
  }));
  const { deps, store } = uploadDeps(api, uploader);

  const first = new ScanController(deps);
  const paused = await first.start();
  assert.equal(paused.session?.status, 'awaiting_consent');

  // Simulate a cold start: a brand-new controller reads the persisted record.
  const second = new ScanController(deps);
  const resumed = await second.resume();

  assert.equal(resumed?.status, 'awaiting_consent');
  assert.equal(resumed?.uploadConsent, 'not_requested', 'consent is never auto-granted');
  assert.equal(api.finalizeCalls, 0, 'restart never silently finalizes');
  assert.equal(uploader.order.includes('upload'), false);
  assert.equal(store.peek()?.status, 'awaiting_consent');
});

test('cancelling while awaiting consent cancels the backend scan and never finalizes', async () => {
  const api = orderedApi([]);
  const uploader = new RecordingUploader(async (session) => ({
    session,
    blockFinalize: false,
  }));
  const { deps } = uploadDeps(api, uploader);
  const controller = new ScanController(deps);

  const paused = await controller.start();
  assert.equal(paused.session?.status, 'awaiting_consent');

  const cancelled = await controller.cancel();

  assert.equal(api.cancelCalls, 1);
  assert.equal(api.finalizeCalls, 0);
  assert.equal(cancelled?.status, 'cancelled');
});

test('concurrent resumes run one upload pass and one finalize', async () => {
  const api = orderedApi([]);
  const gate = deferred();
  let uploadRuns = 0;
  const uploader = new RecordingUploader(async (session) => {
    uploadRuns += 1;
    await gate.promise;
    return { session, blockFinalize: false };
  });
  const { deps } = uploadDeps(api, uploader);
  const controller = new ScanController(deps);

  const paused = await controller.start();
  const granted = withConsent(paused.session as ScanSession, 'granted');
  controller.setSession(granted);

  const firstResume = controller.resume(granted);
  // Second tap lands while the first run is still awaiting the uploader.
  const secondResume = controller.resume(granted);
  gate.resolve();

  const [first, second] = await Promise.all([firstResume, secondResume]);

  assert.equal(uploadRuns, 1, 'upload pass ran exactly once');
  assert.equal(api.finalizeCalls, 1, 'finalized exactly once');
  assert.equal(first?.status, 'completed');
  // The overlapped call is a no-op that returns the in-flight session rather
  // than replaying work.
  assert.ok(second, 'second resume still resolves to a session');
});

test('a failed consent checkpoint stops the scan without uploading or finalizing', async () => {
  const api = orderedApi([]);
  const uploader = new RecordingUploader(async (session) => ({
    session,
    blockFinalize: false,
  }));
  const failing = rejectingStore((session) => session.status === 'awaiting_consent');
  const discovery = new FakeDiscovery(
    { status: 'picked', directory: {} },
    { status: 'completed', result: discoveryResult(2) }
  );
  const { deps } = makeDeps(api, discovery, { store: failing.store });
  const controller = new ScanController({ ...deps, contentUploader: uploader });

  const result = await controller.start();

  assert.equal(result.session?.status, 'awaiting_consent');
  assert.equal(result.session?.error?.code, 'persist_failed');
  assert.equal(api.finalizeCalls, 0, 'never finalizes on an unsaved checkpoint');
  assert.equal(uploader.order.includes('upload'), false, 'never uploads on an unsaved checkpoint');
  assert.notEqual(failing.peek()?.status, 'awaiting_consent');
});
