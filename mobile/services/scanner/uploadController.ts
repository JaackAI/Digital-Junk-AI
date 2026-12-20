/**
 * Upload orchestration for one scan.
 *
 * Pure with respect to native modules: every side effect is injected (`api`,
 * `transport`, `save`, `now`). It owns the recovery-first upload pass that runs
 * after metadata registration and before finalization.
 *
 * Ordering invariant (write-ahead), applied to every attempt:
 *   1. persist the per-asset `uploading` marker (with an incremented attempt);
 *   2. only if that save succeeded, request a fresh upload ticket;
 *   3. upload the bytes with the ticket in the header;
 *   4. persist the confirmed / classified result.
 * If step 1 fails, no ticket is requested and no bytes are sent.
 *
 * Recovery invariant: any ambiguous outcome (lost response, timeout, abort,
 * 5xx, unreadable body) is reconciled from server state before another attempt.
 * `uploadState === 'extracted'` is never trusted on its own — the content
 * summary decides `extracted` vs `no_text` vs `unresolved`.
 *
 * Retry invariant: attempts are bounded by `MAX_ASSET_UPLOAD_ATTEMPTS`
 * (persisted on the asset). Unresolved assets block finalization and keep the
 * session resumable until the user retries or explicitly excludes them.
 *
 * Secrets: tickets and the bearer token live only in this call stack. Nothing
 * secret is written to the session, reported, or logged.
 */

import type {
  MobileAssetDetail,
  MobileAssetListResponse,
  MobileUploadTicket,
} from '@/services/api/types';

import {
  MAX_ASSET_UPLOAD_ATTEMPTS,
  applyUploadConsent,
  canFinalizeWithUploads,
  classifyUploadEligibility,
  hasUploadConsent,
  isRetryableUploadState,
  parseUploadOutcome,
  reconcileState,
  stateForUploadResponse,
  type ReconcileResult,
} from './uploadPlan.ts';
import type { UploadTransportRequest, UploadTransportResult } from './uploadTransport.ts';
import type { ScanSession, ScanSessionAsset, UploadAssetState } from './scanSession.ts';

/* -------------------------------------------------------------------------- */
/* Injected contracts                                                         */
/* -------------------------------------------------------------------------- */

export interface UploadApiClient {
  issueUploadTicket(scanId: number, assetId: number): Promise<MobileUploadTicket>;
  listAssets(scanId: number): Promise<MobileAssetListResponse>;
  getAsset(scanId: number, assetId: number): Promise<MobileAssetDetail>;
}

export interface UploadTransportLike {
  upload(request: UploadTransportRequest): Promise<UploadTransportResult>;
}

export interface UploadCredentials {
  baseUrl: string;
  token: string | null;
}

export interface UploadControllerDeps {
  api: UploadApiClient;
  transport: UploadTransportLike;
  /** Read per call; the token is never cached in the session. */
  getCredentials: () => Promise<UploadCredentials | null>;
  /** Persist the session durably (write-ahead). May reject. */
  save: (session: ScanSession) => Promise<void>;
  now: () => number;
  maxBytesPerFile: number;
  maxAttempts?: number;
  onUpdate?: (session: ScanSession) => void;
  /** How often to check for cancellation while a native upload is in flight. */
  cancelPollMs?: number;
}

export interface UploadRunOptions {
  isCancelled?: () => boolean;
}

/** Outcome of reconciling one asset from server state. */
type ReconcileVerdict =
  | { status: 'done'; session: ScanSession } // settled by the server
  | { status: 'retryable'; session: ScanSession } // server reports metadata_only / extraction error
  | { status: 'blocked'; session: ScanSession } // unresolved; do not proceed
  | { status: 'fatal'; session: ScanSession }; // auth failure

/* -------------------------------------------------------------------------- */
/* Controller                                                                 */
/* -------------------------------------------------------------------------- */

export class UploadController {
  private readonly deps: UploadControllerDeps;

  constructor(deps: UploadControllerDeps) {
    this.deps = deps;
  }

  /** Record a consent decision durably. No upload happens here. */
  async setConsent(
    session: ScanSession,
    consent: 'granted' | 'declined' | 'not_requested'
  ): Promise<ScanSession> {
    const next = applyUploadConsent(session, consent, this.deps.now());
    return this.persist(next);
  }

  /**
   * Run the upload pass for a scan whose metadata is registered. Returns the
   * updated session. The caller must not finalize while an asset remains in a
   * blocking upload state.
   */
  async run(start: ScanSession, options: UploadRunOptions = {}): Promise<ScanSession> {
    const isCancelled = options.isCancelled ?? (() => false);
    let session = start;

    const scanId = session.backendScanId;
    if (scanId === null || session.assets.length === 0) {
      return session;
    }

    // Declined / not requested: metadata-only is preserved untouched.
    if (!hasUploadConsent(session)) {
      return session;
    }
    if (isCancelled()) {
      return session;
    }

    // Resolve clientAssetId → server assetId from server state only.
    const resolved = await this.resolveServerIds(session);
    session = resolved.session;
    if (resolved.stop) {
      return session;
    }
    if (isCancelled()) {
      return session;
    }

    const credentials = await this.deps.getCredentials();
    if (!credentials || !credentials.token) {
      return this.parkAuth(session);
    }

    for (const asset of [...session.assets]) {
      if (isCancelled()) {
        return session;
      }
      // Only assets the plan still considers retryable are attempted.
      if (!isRetryableUploadState(asset.uploadState)) {
        continue;
      }

      const outcome = await this.processAsset(
        session,
        asset.clientAssetId,
        credentials,
        isCancelled
      );
      session = outcome.session;
      if (outcome.stop) {
        return session;
      }
    }

    return this.finishPass(session);
  }

  /* ------------------------------ one asset ----------------------------- */

  private async processAsset(
    start: ScanSession,
    clientAssetId: string,
    credentials: UploadCredentials,
    isCancelled: () => boolean
  ): Promise<{ session: ScanSession; stop: boolean }> {
    let session = start;

    // Reconcile first whenever a prior attempt may have partially happened.
    const asset = this.assetById(session, clientAssetId);
    if (!asset) {
      return { session, stop: false };
    }
    if (this.needsReconcile(asset)) {
      const verdict = await this.reconcileAsset(session, clientAssetId);
      session = verdict.session;
      if (verdict.status === 'fatal') {
        return { session, stop: true };
      }
      if (verdict.status === 'done' || verdict.status === 'blocked') {
        return { session, stop: false };
      }
      // `retryable`: fall through to a normal attempt.
    }

    const current = this.assetById(session, clientAssetId) ?? asset;
    const eligibility = classifyUploadEligibility(current, {
      maxBytesPerFile: this.deps.maxBytesPerFile,
      consent: session.uploadConsent,
      maxAttempts: this.maxAttempts,
    });
    if (!eligibility.eligible) {
      session = await this.setState(session, clientAssetId, {
        uploadState: eligibility.state,
        uploadReason: eligibility.reason,
      });
      return { session, stop: false };
    }

    return this.attemptLoop(session, clientAssetId, credentials, isCancelled);
  }

  private async attemptLoop(
    start: ScanSession,
    clientAssetId: string,
    credentials: UploadCredentials,
    isCancelled: () => boolean
  ): Promise<{ session: ScanSession; stop: boolean }> {
    let session = start;
    const maxAttempts = this.maxAttempts;

    for (;;) {
      if (isCancelled()) {
        return { session, stop: true };
      }

      const current = this.assetById(session, clientAssetId);
      if (!current) {
        return { session, stop: false };
      }
      if (current.uploadAttempts >= maxAttempts) {
        session = await this.setState(session, clientAssetId, {
          uploadState: 'unresolved',
          uploadReason: 'attempts_exhausted',
        });
        return { session, stop: false };
      }
      if (current.serverAssetId === null) {
        session = await this.setState(session, clientAssetId, {
          uploadState: 'unresolved',
          uploadReason: 'server_asset_missing',
        });
        return { session, stop: false };
      }

      // 1. Write-ahead marker. If it cannot be saved, send nothing.
      const marked = this.replaceAsset(session, clientAssetId, {
        uploadState: 'uploading',
        uploadReason: null,
        uploadAttempts: current.uploadAttempts + 1,
      });
      try {
        session = await this.persist(marked);
      } catch (error) {
        // No ticket, no bytes. Leave an honest, non-finalizable in-memory state.
        const blocked: ScanSession = {
          ...this.replaceAsset(marked, clientAssetId, {
            uploadState: 'unresolved',
            uploadReason: 'persist_failed',
            uploadAttempts: current.uploadAttempts,
          }),
          error: this.persistError(error),
        };
        this.deps.onUpdate?.(blocked);
        return { session: blocked, stop: true };
      }

      // 2. Fresh ticket (a new one revokes any prior unconsumed ticket).
      let ticket: MobileUploadTicket;
      try {
        ticket = await this.deps.api.issueUploadTicket(
          session.backendScanId as number,
          current.serverAssetId
        );
      } catch (error) {
        const classified = this.classify(error);
        if (classified.kind === 'auth') {
          return { session: await this.parkAuth(session), stop: true };
        }
        // Ticket issuance is unambiguous (no bytes moved): retry while budget
        // remains for transient causes, otherwise park as unresolved.
        if (
          current.uploadAttempts + 1 < maxAttempts &&
          (classified.kind === 'network' ||
            classified.kind === 'server' ||
            classified.kind === 'conflict')
        ) {
          continue;
        }
        session = await this.setState(session, clientAssetId, {
          uploadState: 'unresolved',
          uploadReason: classified.code ?? 'ticket_failed',
        });
        return { session, stop: false };
      }

      // 3. Upload bytes. The ticket travels in the header, never in a path.
      const result = await this.performUpload(
        credentials,
        ticket.ticket,
        current.localUri,
        isCancelled
      );

      // 4. Classify + persist.
      if (result.kind === 'aborted') {
        const cancelled = isCancelled();
        session = await this.setState(session, clientAssetId, {
          uploadState: cancelled ? 'interrupted' : 'unresolved',
          uploadReason: cancelled ? 'cancelled_by_user' : 'upload_aborted',
        });
        if (cancelled) {
          return { session, stop: true };
        }
        continue;
      }

      if (result.kind === 'ambiguous') {
        // Lost response / timeout: reconcile from server state before retrying.
        const verdict = await this.reconcileAsset(session, clientAssetId);
        session = verdict.session;
        if (verdict.status === 'fatal') {
          return { session, stop: true };
        }
        if (verdict.status === 'done' || verdict.status === 'blocked') {
          return { session, stop: false };
        }
        // Server still reports metadata_only: safe to retry with a fresh ticket.
        if (current.uploadAttempts + 1 < maxAttempts) {
          continue;
        }
        session = await this.setState(session, clientAssetId, {
          uploadState: 'unresolved',
          uploadReason: 'unconfirmed_after_upload',
        });
        return { session, stop: false };
      }

      if (result.kind === 'success') {
        const verdict = stateForUploadResponse(result.response);
        if (verdict.state === 'unresolved') {
          // An unreadable verdict is reconciled, never guessed.
          const reconciled = await this.reconcileAsset(session, clientAssetId);
          return { session: reconciled.session, stop: reconciled.status === 'fatal' };
        }
        session = await this.setState(session, clientAssetId, {
          uploadState: verdict.state,
          uploadReason: verdict.reason,
        });
        return { session, stop: false };
      }

      // Explicit HTTP error.
      const classified = result.classification;
      if (classified === 'auth') {
        return { session: await this.parkAuth(session), stop: true };
      }
      if (classified === 'terminal_verification') {
        session = await this.setState(session, clientAssetId, {
          uploadState: 'verification_failed',
          uploadReason: result.code ?? 'verification_failed',
        });
        return { session, stop: false };
      }
      if (classified === 'unsupported') {
        session = await this.setState(session, clientAssetId, {
          uploadState: 'skipped_unsupported',
          uploadReason: result.code ?? 'unsupported_content_type',
        });
        return { session, stop: false };
      }
      if (classified === 'extraction_failed') {
        // Server left the asset metadata-only: retry once, then settle honestly.
        if (current.uploadAttempts + 1 < 2) {
          continue;
        }
        session = await this.setState(session, clientAssetId, {
          uploadState: 'extraction_failed',
          uploadReason: 'extraction_failed',
        });
        return { session, stop: false };
      }
      if (classified === 'conflict') {
        // e.g. upload_in_progress: reconcile, then stop rather than hammer.
        const verdict = await this.reconcileAsset(session, clientAssetId);
        session = verdict.session;
        if (verdict.status === 'fatal') {
          return { session, stop: true };
        }
        if (verdict.status === 'done' || verdict.status === 'blocked') {
          return { session, stop: false };
        }
        session = await this.setState(session, clientAssetId, {
          uploadState: 'interrupted',
          uploadReason: result.code ?? 'upload_in_progress',
        });
        return { session, stop: false };
      }
      if (classified === 'retryable') {
        if (current.uploadAttempts + 1 < maxAttempts) {
          continue;
        }
        session = await this.setState(session, clientAssetId, {
          uploadState: 'unresolved',
          uploadReason: result.code ?? 'upload_retry_exhausted',
        });
        return { session, stop: false };
      }

      session = await this.setState(session, clientAssetId, {
        uploadState: 'unresolved',
        uploadReason: result.code ?? 'upload_failed',
      });
      return { session, stop: false };
    }
  }

  /* --------------------------- reconciliation --------------------------- */

  private async resolveServerIds(
    session: ScanSession
  ): Promise<{ session: ScanSession; stop: boolean }> {
    const scanId = session.backendScanId;
    if (scanId === null) {
      return { session, stop: true };
    }
    let listing: MobileAssetListResponse;
    try {
      listing = await this.deps.api.listAssets(scanId);
    } catch {
      return { session: this.markAllUnresolved(session), stop: true };
    }
    const byClientId = new Map<string, number>();
    for (const remote of listing.assets) {
      byClientId.set(remote.clientAssetId, remote.assetId);
    }
    let next = session;
    const missing: string[] = [];
    for (const asset of session.assets) {
      const serverAssetId = byClientId.get(asset.clientAssetId) ?? null;
      if (serverAssetId === null) {
        missing.push(asset.clientAssetId);
        continue;
      }
      if (asset.serverAssetId !== serverAssetId) {
        next = this.replaceAsset(next, asset.clientAssetId, { serverAssetId });
      }
    }
    // Persist resolved ids so a restart need not repeat the listing.
    next = await this.persist(next);
    for (const id of missing) {
      next = await this.setState(next, id, {
        uploadState: 'unresolved',
        uploadReason: 'server_asset_missing',
      });
    }
    return { session: next, stop: false };
  }

  private async reconcileAsset(
    session: ScanSession,
    clientAssetId: string
  ): Promise<ReconcileVerdict> {
    const asset = this.assetById(session, clientAssetId);
    const scanId = session.backendScanId;
    if (!asset || scanId === null || asset.serverAssetId === null) {
      const next = await this.setState(session, clientAssetId, {
        uploadState: 'unresolved',
        uploadReason: 'cannot_reconcile',
      });
      return { status: 'blocked', session: next };
    }

    let detail: MobileAssetDetail;
    try {
      detail = await this.deps.api.getAsset(scanId, asset.serverAssetId);
    } catch (error) {
      const classified = this.classify(error);
      if (classified.kind === 'auth') {
        return { status: 'fatal', session: await this.parkAuth(session) };
      }
      const next = await this.setState(session, clientAssetId, {
        uploadState: 'unresolved',
        uploadReason: 'reconcile_failed',
      });
      return { status: 'blocked', session: next };
    }

    const verdict: ReconcileResult = reconcileState(detail);
    const next = await this.setState(session, clientAssetId, {
      uploadState: verdict.state,
      uploadReason: verdict.reason,
    });

    if (verdict.state === 'pending' || verdict.state === 'extraction_failed') {
      return { status: 'retryable', session: next };
    }
    if (verdict.state === 'unresolved') {
      return { status: 'blocked', session: next };
    }
    return { status: 'done', session: next };
  }

  /* ------------------------------ transport ----------------------------- */

  private async performUpload(
    credentials: UploadCredentials,
    ticket: string,
    uri: string,
    isCancelled: () => boolean
  ): Promise<ReturnType<typeof parseUploadOutcome> | { kind: 'aborted' }> {
    const abort = new AbortController();
    const pollMs = this.deps.cancelPollMs ?? 200;
    const poll = setInterval(() => {
      if (isCancelled()) {
        abort.abort();
      }
    }, pollMs);

    let raw: UploadTransportResult;
    try {
      raw = await this.deps.transport.upload({
        baseUrl: credentials.baseUrl,
        token: credentials.token ?? '',
        ticket,
        uri,
        signal: abort.signal,
      });
    } catch (error) {
      const name = (error as { name?: unknown } | null)?.name;
      if (name === 'AbortError' || abort.signal.aborted) {
        return { kind: 'aborted' };
      }
      // A transport throw is ambiguous: the server may have committed.
      return { kind: 'ambiguous', status: 0, message: 'The upload response was lost.' };
    } finally {
      clearInterval(poll);
    }
    return parseUploadOutcome(raw);
  }

  /* ------------------------------ helpers ------------------------------- */

  private get maxAttempts(): number {
    return Math.max(1, this.deps.maxAttempts ?? MAX_ASSET_UPLOAD_ATTEMPTS);
  }

  private needsReconcile(asset: ScanSessionAsset): boolean {
    if (asset.serverAssetId === null) {
      return false;
    }
    return (
      asset.uploadAttempts > 0 ||
      asset.uploadState === 'uploading' ||
      asset.uploadState === 'unresolved' ||
      asset.uploadState === 'interrupted'
    );
  }

  private assetById(session: ScanSession, clientAssetId: string): ScanSessionAsset | null {
    return session.assets.find((asset) => asset.clientAssetId === clientAssetId) ?? null;
  }

  private replaceAsset(
    session: ScanSession,
    clientAssetId: string,
    patch: Partial<ScanSessionAsset>
  ): ScanSession {
    return {
      ...session,
      assets: session.assets.map((asset) =>
        asset.clientAssetId === clientAssetId ? { ...asset, ...patch } : asset
      ),
    };
  }

  private async setState(
    session: ScanSession,
    clientAssetId: string,
    patch: { uploadState: UploadAssetState; uploadReason: string | null }
  ): Promise<ScanSession> {
    const next = this.replaceAsset(session, clientAssetId, patch);
    try {
      return await this.persist(next);
    } catch {
      // A failed state write leaves the previous durable record intact. Keep the
      // in-memory state so the UI is honest, but do not claim it was saved.
      this.deps.onUpdate?.(next);
      return next;
    }
  }

  private markAllUnresolved(session: ScanSession): ScanSession {
    const next: ScanSession = {
      ...session,
      status: 'waiting_for_reconciliation',
      error: {
        code: 'uploads_unresolved',
        message: 'Upload status could not be reconciled with the server.',
      },
      assets: session.assets.map((asset) =>
        asset.uploadState === 'not_selected' ||
        asset.uploadState === 'extracted' ||
        asset.uploadState === 'no_text'
          ? asset
          : { ...asset, uploadState: 'unresolved', uploadReason: 'reconcile_failed' }
      ),
    };
    this.deps.onUpdate?.(next);
    return next;
  }

  private finishPass(session: ScanSession): ScanSession {
    if (canFinalizeWithUploads(session)) {
      return session;
    }
    const blocking = session.assets.filter(
      (asset) =>
        asset.uploadState === 'pending' ||
        asset.uploadState === 'uploading' ||
        asset.uploadState === 'unresolved' ||
        asset.uploadState === 'interrupted'
    ).length;
    return {
      ...session,
      status: 'waiting_for_reconciliation',
      error: {
        code: 'uploads_unresolved',
        message: `${blocking} file${blocking === 1 ? '' : 's'} could not be confirmed by the server. Retry, or finish without them.`,
      },
    };
  }

  private persistError(error: unknown): { code: string; message: string } {
    const detail = error instanceof Error && error.message ? ` (${error.message})` : '';
    return {
      code: 'persist_failed',
      message: `The upload could not be saved on this device before sending, so nothing was uploaded.${detail}`,
    };
  }

  private classify(error: unknown): {
    kind: 'auth' | 'network' | 'server' | 'conflict' | 'validation' | 'unknown';
    code: string | null;
  } {
    const candidate = error as { status?: unknown; code?: unknown } | null;
    const status = typeof candidate?.status === 'number' ? candidate.status : null;
    const code = typeof candidate?.code === 'string' ? candidate.code : null;
    if (status === 401 || status === 403) {
      return { kind: 'auth', code };
    }
    if (status === 0 || status === null) {
      return { kind: 'network', code };
    }
    if (status === 409) {
      return { kind: 'conflict', code };
    }
    if (status === 422) {
      return { kind: 'validation', code };
    }
    if (status >= 500) {
      return { kind: 'server', code };
    }
    return { kind: 'unknown', code };
  }

  private async parkAuth(session: ScanSession): Promise<ScanSession> {
    const next: ScanSession = {
      ...session,
      status: 'auth_required',
      error: {
        code: 'auth_required',
        message: 'The backend rejected the upload. Add a bearer token in Settings.',
      },
    };
    return this.persist(next);
  }

  private async persist(session: ScanSession): Promise<ScanSession> {
    const stamped: ScanSession = { ...session, updatedAtMs: this.deps.now() };
    try {
      await this.deps.save(stamped);
    } catch (error) {
      this.deps.onUpdate?.(stamped);
      throw error;
    }
    this.deps.onUpdate?.(stamped);
    return stamped;
  }
}
