/**
 * React binding for the Stage 5 scan controller.
 *
 * This file wires real dependencies into the pure controller:
 *   - `MobileApi` (create/ingest/finalize/cancel/get/list) for the backend;
 *   - the Stage 4 discovery service for folder picking and hashing;
 *   - an AsyncStorage-backed session store;
 *   - `ApiError`-aware classification.
 *
 * The controller itself stays native-free and unit-tested. All native imports
 * live here so `node:test` never loads them.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import Constants from 'expo-constants';
import { Platform } from 'react-native';

import { ApiError } from '@/services/api/client';
import type { MobileApi } from '@/services/api/mobileApi';
import type { MobileScan } from '@/services/api/types';
import { readToken } from '@/services/auth/tokenStorage';
import { discoverFolderFiles, pickScanFolder } from '@/services/scanner/deviceFiles';
import {
  ScanController,
  summarizeSession,
  type ClassifiedError,
  type ContentUploader,
  type ControllerSummary,
  type ScanApi,
  type ScanDiscovery,
  type ScanSessionStoreLike,
} from '@/services/scanner/scanController';
import {
  canFinalizeWithUploads,
  hasUploadConsent,
  markBlockingAssetsSkipped,
  summarizeUploads,
  type UploadSummary,
} from '@/services/scanner/uploadPlan';
import { UploadController, type UploadApiClient } from '@/services/scanner/uploadController';
import { uploadFileBytes } from '@/services/scanner/uploadTransport';
import type { ScanLimits, ScanSession } from '@/services/scanner/scanSession';
import { createScanSessionStore } from '@/services/scanner/scanSessionStore';
import { useMobileApi } from './useMobileApi';

/** Matches the backend defaults; refined per run from `/api/capabilities`. */
const FALLBACK_LIMITS: ScanLimits = {
  maxFiles: 5000,
  maxBytesPerFile: 100 * 1024 * 1024,
  maxTotalBytes: 2 * 1024 * 1024 * 1024,
};

/** Classify an `ApiError` into the controller's coarse error taxonomy. */
export function classifyApiError(error: unknown): ClassifiedError {
  if (error instanceof ApiError) {
    const base = {
      code: error.code,
      status: error.status,
      message: error.message,
    };
    if (error.isAuthError) {
      return { kind: 'auth', ...base };
    }
    if (error.isNetworkError) {
      return { kind: 'network', ...base };
    }
    if (error.status === 404) {
      return { kind: 'not_found', ...base };
    }
    if (error.status === 409) {
      return { kind: 'conflict', ...base };
    }
    if (error.status === 422) {
      return { kind: 'validation', ...base };
    }
    if (error.status >= 500) {
      return { kind: 'server', ...base };
    }
    return { kind: 'unknown', ...base };
  }
  return { kind: 'unknown', code: null, status: null, message: 'Unexpected error' };
}

/** `platform` is bounded to 32 chars by the backend; `ios`/`android`/`web` fit. */
function devicePlatform(): string {
  return Platform.OS || 'unknown';
}

function appVersion(): string | null {
  const version = Constants.expoConfig?.version;
  return typeof version === 'string' && version.length > 0 ? version : null;
}

/** Adapter from the read/write `MobileApi` to the controller's `ScanApi`. */
function toScanApi(api: MobileApi): ScanApi {
  return {
    createScan(request) {
      return api.createScan({
        clientScanId: request.clientScanId,
        platform: request.platform,
        appVersion: request.appVersion,
        deviceLabel: request.deviceLabel,
      });
    },
    ingestBatch(scanId, request) {
      return api.ingestBatch(scanId, { assets: request.assets });
    },
    finalizeScan(scanId) {
      return api.finalizeScan(scanId);
    },
    cancelScan(scanId) {
      return api.cancelScan(scanId);
    },
    getScan(scanId) {
      return api.getScan(scanId);
    },
    async findScanByClientId(clientScanId): Promise<MobileScan | null> {
      const response = await api.listScans({ clientScanId, limit: 1 });
      return response.scans[0] ?? null;
    },
  };
}

const discovery: ScanDiscovery = {
  async pickFolder() {
    const outcome = await pickScanFolder();
    if (outcome.status === 'picked') {
      return { status: 'picked', directory: outcome.directory };
    }
    return outcome;
  },
  async discoverFolder(directory, options) {
    const outcome = await discoverFolderFiles(
      directory as Parameters<typeof discoverFolderFiles>[0],
      { isCancelled: options.isCancelled }
    );
    if (outcome.status === 'completed') {
      return { status: 'completed', result: outcome.result };
    }
    return outcome;
  },
};

export type ScanUiPhase =
  | 'idle'
  | 'running'
  | 'empty'
  | 'completed'
  | 'partial'
  | 'failed'
  | 'cancelled'
  | 'unknown'
  | 'auth_required'
  | 'interrupted'
  | 'awaiting_consent'
  | 'waiting_for_reconciliation';

export interface UseScanControllerResult {
  /** Persisted session, if any (may be from a previous launch). */
  session: ScanSession | null;
  phase: ScanUiPhase;
  busy: boolean;
  notice: string | null;
  summary: ControllerSummary | null;
  /** Upload counts derived from the session; null when there is no session. */
  uploads: UploadSummary | null;
  /** True when the user has granted content-upload consent for this scan. */
  uploadConsentGiven: boolean;
  /** True when an asset blocks finalization (pending, uploading, unresolved). */
  uploadBlocked: boolean;
  hydrated: boolean;
  enabled: boolean;
  start: () => Promise<void>;
  cancel: () => Promise<void>;
  resume: () => Promise<void>;
  retry: () => Promise<void>;
  dismiss: () => Promise<void>;
  /** Record explicit per-scan consent and continue with content upload. */
  allowContentUpload: () => Promise<void>;
  /** Record explicit per-scan refusal; the scan stays metadata-only. */
  declineContentUpload: () => Promise<void>;
  /** Accept that unresolved files stay metadata-only so finalization can run. */
  finishWithoutUnresolved: () => Promise<void>;
  /** True when a resumable session is waiting to be continued. */
  canResume: boolean;
}

function uiPhaseFor(session: ScanSession | null, busy: boolean): ScanUiPhase {
  if (!session) {
    return busy ? 'running' : 'idle';
  }
  switch (session.status) {
    case 'empty':
      return 'empty';
    case 'completed':
      return 'completed';
    case 'partial':
      return 'partial';
    case 'failed':
      return 'failed';
    case 'cancelled':
      return 'cancelled';
    case 'unknown':
      return 'unknown';
    case 'auth_required':
      return 'auth_required';
    case 'awaiting_consent':
      return 'awaiting_consent';
    case 'waiting_for_reconciliation':
      return 'waiting_for_reconciliation';
    case 'interrupted':
      return 'interrupted';
    case 'folder_selection':
    case 'discovery':
    case 'discovered':
    case 'creating_scan':
    case 'registration':
    case 'uploading':
    case 'finalizing':
    case 'cancelling':
      return busy ? 'running' : 'interrupted';
    case 'idle':
    default:
      return busy ? 'running' : 'idle';
  }
}

/** Adapter from `MobileApi` to the uploader's narrow client contract. */
function toUploadApi(api: MobileApi): UploadApiClient {
  return {
    issueUploadTicket: (scanId, assetId) => api.issueUploadTicket(scanId, assetId),
    listAssets: (scanId) => api.listAssets(scanId),
    getAsset: (scanId, assetId) => api.getAsset(scanId, assetId),
  };
}

/**
 * Build the upload pass and its `ContentUploader` facade for one controller.
 * Credentials are read per attempt so a rotated token is picked up, and the
 * token/ticket never enter React state or the persisted session.
 */
function buildContentUploader(
  api: MobileApi,
  store: ScanSessionStoreLike,
  limits: ScanLimits,
  baseUrl: string,
  onUpdate: (session: ScanSession) => void
): { controller: UploadController; uploader: ContentUploader } {
  const controller = new UploadController({
    api: toUploadApi(api),
    transport: { upload: uploadFileBytes },
    getCredentials: async () => {
      const token = await readToken();
      return token ? { baseUrl, token } : null;
    },
    save: (session) => store.save(session),
    now: () => Date.now(),
    maxBytesPerFile: limits.maxBytesPerFile,
    onUpdate,
  });
  return {
    controller,
    uploader: {
      async run(session, options) {
        const next = await controller.run(session, { isCancelled: options.isCancelled });
        return { session: next, blockFinalize: !canFinalizeWithUploads(next) };
      },
    },
  };
}

export function useScanController(): UseScanControllerResult {
  const { hydrated, enabled, baseUrl, getApi } = useMobileApi();
  const storeRef = useRef<ScanSessionStoreLike | null>(null);
  if (storeRef.current === null) {
    storeRef.current = createScanSessionStore();
  }

  const uploaderRef = useRef<UploadController | null>(null);

  const controllerRef = useRef<ScanController | null>(null);
  const [session, setSession] = useState<ScanSession | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  // Synchronous re-entrancy guard: `busy` is a render value, so it cannot stop
  // two taps in the same frame from both proceeding. The controller also
  // single-flights execution; this keeps the UI from firing redundant work.
  const inFlightRef = useRef(false);
  const [loaded, setLoaded] = useState(false);

  // Load a persisted session once so an interrupted scan can be resumed.
  useEffect(() => {
    let active = true;
    const store = storeRef.current;
    if (!store) {
      return;
    }
    store.load().then((stored) => {
      if (!active) {
        return;
      }
      if (stored) {
        setSession(stored);
      }
      setLoaded(true);
    });
    return () => {
      active = false;
    };
  }, []);

  const buildController = useCallback(
    async (limits: ScanLimits): Promise<ScanController> => {
      const api = await getApi();
      const store = storeRef.current;
      if (!api || !store) {
        throw new Error('Backend is not configured.');
      }
      const uploader = buildContentUploader(api, store, limits, baseUrl, (next) =>
        setSession(next)
      );
      const controller = new ScanController({
        api: toScanApi(api),
        discovery,
        store,
        classifyError: classifyApiError,
        now: () => Date.now(),
        newClientScanId: () => newClientScanId(),
        platform: devicePlatform(),
        appVersion: appVersion(),
        deviceLabel: null,
        limits,
        contentUploader: uploader.uploader,
        onUpdate: (next) => setSession(next),
      });
      controllerRef.current = controller;
      uploaderRef.current = uploader.controller;
      return controller;
    },
    [getApi, baseUrl]
  );

  const resolveLimits = useCallback(async (): Promise<ScanLimits> => {
    try {
      const api = await getApi();
      if (!api) {
        return FALLBACK_LIMITS;
      }
      const capabilities = await api.capabilities();
      return capabilities.uploadLimits ?? FALLBACK_LIMITS;
    } catch {
      return FALLBACK_LIMITS;
    }
  }, [getApi]);

  const start = useCallback(async () => {
    if (inFlightRef.current || busy) {
      return;
    }
    inFlightRef.current = true;
    setBusy(true);
    setNotice(null);
    try {
      const limits = await resolveLimits();
      const controller = await buildController(limits);
      const result = await controller.start();
      if (result.status === 'unavailable') {
        setNotice(result.message ?? 'The folder picker is unavailable.');
      } else if (result.status === 'cancelled') {
        setNotice('Scan cancelled before any data was sent.');
      }
      setSession(result.session);
    } catch (error) {
      setNotice(classifyApiError(error).message);
    } finally {
      inFlightRef.current = false;
      setBusy(false);
    }
  }, [busy, resolveLimits, buildController]);

  const cancel = useCallback(async () => {
    const controller = controllerRef.current;
    if (!controller) {
      return;
    }
    setNotice(null);
    try {
      const next = await controller.cancel();
      setSession(next);
    } catch (error) {
      setNotice(classifyApiError(error).message);
    }
  }, []);

  const resume = useCallback(async () => {
    if (inFlightRef.current || busy) {
      return;
    }
    inFlightRef.current = true;
    setBusy(true);
    setNotice(null);
    try {
      const limits = await resolveLimits();
      const controller = await buildController(limits);
      const next = await controller.resume();
      setSession(next);
    } catch (error) {
      setNotice(classifyApiError(error).message);
    } finally {
      inFlightRef.current = false;
      setBusy(false);
    }
  }, [busy, resolveLimits, buildController]);

  const retry = useCallback(async () => {
    if (inFlightRef.current || busy) {
      return;
    }
    inFlightRef.current = true;
    setBusy(true);
    setNotice(null);
    try {
      const limits = await resolveLimits();
      const controller = await buildController(limits);
      if (session) {
        controller.setSession(session);
      }
      const next = await controller.retry();
      setSession(next);
    } catch (error) {
      setNotice(classifyApiError(error).message);
    } finally {
      inFlightRef.current = false;
      setBusy(false);
    }
  }, [busy, resolveLimits, buildController, session]);

  /**
   * Grant content-upload consent for the current scan and continue. Consent is
   * written into the session before the upload pass runs, so a restart honours
   * exactly this decision.
   */
  const allowContentUpload = useCallback(async () => {
    if (inFlightRef.current || busy) {
      return;
    }
    inFlightRef.current = true;
    setBusy(true);
    setNotice(null);
    try {
      const limits = await resolveLimits();
      const controller = await buildController(limits);
      const uploader = uploaderRef.current;
      if (!session || !uploader) {
        return;
      }
      const consented = await uploader.setConsent(session, 'granted');
      setSession(consented);
      controller.setSession(consented);
      const next = await controller.resume();
      setSession(next);
    } catch (error) {
      setNotice(classifyApiError(error).message);
    } finally {
      inFlightRef.current = false;
      setBusy(false);
    }
  }, [busy, resolveLimits, buildController, session]);

  /**
   * Decline content upload for the current scan. The session is durably marked
   * metadata-only before finalization proceeds; no ticket is ever requested.
   */
  const declineContentUpload = useCallback(async () => {
    if (inFlightRef.current || busy) {
      return;
    }
    inFlightRef.current = true;
    setBusy(true);
    setNotice(null);
    try {
      const limits = await resolveLimits();
      const controller = await buildController(limits);
      const uploader = uploaderRef.current;
      if (!session || !uploader) {
        return;
      }
      const declined = await uploader.setConsent(session, 'declined');
      setSession(declined);
      controller.setSession(declined);
      const next = await controller.resume();
      setSession(next);
    } catch (error) {
      setNotice(classifyApiError(error).message);
    } finally {
      inFlightRef.current = false;
      setBusy(false);
    }
  }, [busy, resolveLimits, buildController, session]);

  /**
   * Explicitly accept that unresolved files stay metadata-only. This is the only
   * way to finalize past an upload that could not be confirmed.
   */
  const finishWithoutUnresolved = useCallback(async () => {
    if (inFlightRef.current || busy) {
      return;
    }
    const controller = controllerRef.current;
    const store = storeRef.current;
    if (!session || !controller || !store) {
      return;
    }
    inFlightRef.current = true;
    setBusy(true);
    setNotice(null);
    try {
      const cleared = markBlockingAssetsSkipped(session);
      await store.save({ ...cleared, updatedAtMs: Date.now() });
      setSession(cleared);
      controller.setSession(cleared);
      const next = await controller.retry();
      setSession(next);
    } catch (error) {
      setNotice(classifyApiError(error).message);
    } finally {
      inFlightRef.current = false;
      setBusy(false);
    }
  }, [busy, session]);

  const dismiss = useCallback(async () => {
    controllerRef.current = null;
    uploaderRef.current = null;
    const store = storeRef.current;
    if (store) {
      await store.clear();
    }
    setSession(null);
    setNotice(null);
  }, []);

  const phase = uiPhaseFor(session, busy);
  const canResume =
    loaded &&
    session !== null &&
    !busy &&
    (session.status === 'interrupted' ||
      session.status === 'awaiting_consent' ||
      session.status === 'waiting_for_reconciliation' ||
      session.status === 'auth_required' ||
      session.status === 'creating_scan' ||
      session.status === 'registration' ||
      session.status === 'uploading' ||
      session.status === 'finalizing' ||
      session.status === 'cancelling');

  const uploads = session ? summarizeUploads(session) : null;
  const uploadConsentGiven = session !== null && hasUploadConsent(session);
  const uploadBlocked = session !== null && !canFinalizeWithUploads(session);

  return {
    session,
    phase,
    busy,
    notice,
    summary: summarizeSession(session),
    uploads,
    uploadConsentGiven,
    uploadBlocked,
    hydrated,
    enabled,
    start,
    cancel,
    resume,
    retry,
    dismiss,
    allowContentUpload,
    declineContentUpload,
    finishWithoutUnresolved,
    canResume,
  };
}

/** Device-scoped scan id; the backend only bounds it to 1–128 safe characters. */
function newClientScanId(): string {
  const random = globalThis.crypto?.randomUUID?.();
  if (typeof random === 'string') {
    return random;
  }
  // Fallback: time + random, still opaque and unique enough for idempotency.
  return `scan-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}
