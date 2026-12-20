/**
 * Scan controller: drives one metadata-only scan through its lifecycle.
 *
 * Ordering (matches the approved design):
 *   1. pick a folder           → no session, no backend on cancel
 *   2. discover + hash         → no backend on cancel
 *   3. persist the session     → stable ids survive a restart
 *   4. zero assets             → honest local `empty`, never a backend scan
 *   5. create/resume backend scan (stable clientScanId)
 *   6. register metadata batches (≤ 500), write-ahead before each request
 *   7. reconcile ambiguous requests and retry unconfirmed batches
 *   8. finalize only after every batch is confirmed
 *   9. expose the authoritative backend result
 *
 * This module deliberately imports only `./scanSession.ts` so it can be tested
 * under node:test without native modules. All I/O is injected: the API client,
 * the discovery service, the store, an error classifier, a clock and an id
 * generator.
 *
 * Privacy: local URIs and relative paths live only inside the session record.
 * Requests are built from `toMobileAssetInput`, which never copies them.
 */

import type { MobileAssetBatchResult, MobileScan } from '@/services/api/types';

import {
  MAX_BATCH_SIZE,
  assetInputsForBatch,
  buildScanSession,
  countConfirmedBatches,
  describeLimitViolation,
  isResumablePhase,
  phaseForBackendStatus,
  toMobileAssetInput,
  type ScanLimits,
  type ScanPhase,
  type ScanSession,
  type ScanSessionBatch,
} from './scanSession.ts';

/* -------------------------------------------------------------------------- */
/* Injected dependency contracts                                             */
/* -------------------------------------------------------------------------- */

export interface ScanApi {
  createScan(request: {
    clientScanId: string;
    platform: string;
    appVersion: string | null;
    deviceLabel: string | null;
  }): Promise<MobileScan>;
  ingestBatch(
    scanId: number,
    request: { assets: ReturnType<typeof toMobileAssetInput>[] }
  ): Promise<MobileAssetBatchResult>;
  finalizeScan(scanId: number): Promise<MobileScan>;
  cancelScan(scanId: number): Promise<MobileScan>;
  getScan(scanId: number): Promise<MobileScan>;
  findScanByClientId(clientScanId: string): Promise<MobileScan | null>;
}

export interface DeviceDiscoveryAssetLike {
  metadata: Parameters<typeof toMobileAssetInput>[0];
  local: { uri: string; relativePath: string };
}

export interface DeviceDiscoveryResultLike {
  folderUri: string;
  folderLabel: string;
  assets: DeviceDiscoveryAssetLike[];
  failures: { label: string; relativePath: string; reason: string; message: string }[];
  skipped: { label: string; relativePath: string; reason: string; message: string }[];
  directoriesVisited: number;
  hashedFiles: number;
  truncated: boolean;
}

export type PickOutcome =
  | { status: 'picked'; directory: unknown }
  | { status: 'cancelled' }
  | { status: 'unavailable'; message: string };

export type DiscoveryOutcome =
  | { status: 'completed'; result: DeviceDiscoveryResultLike }
  | { status: 'cancelled' }
  | { status: 'unavailable'; message: string };

export interface ScanDiscovery {
  pickFolder(): Promise<PickOutcome>;
  discoverFolder(
    directory: unknown,
    options: { isCancelled?: () => boolean }
  ): Promise<DiscoveryOutcome>;
}

export type ScanErrorKind =
  | 'auth'
  | 'network'
  | 'validation'
  | 'not_found'
  | 'conflict'
  | 'server'
  | 'unknown';

export interface ClassifiedError {
  kind: ScanErrorKind;
  code: string | null;
  status: number | null;
  message: string;
}

export type ErrorClassifier = (error: unknown) => ClassifiedError;

export interface ScanSessionStoreLike {
  load(): Promise<ScanSession | null>;
  save(session: ScanSession): Promise<void>;
  clear(): Promise<void>;
}

/**
 * Optional content-upload pass, injected so the controller stays native-free.
 * It runs after every metadata batch is confirmed and before finalization.
 * Returning `blockFinalize: true` keeps the session open (e.g. unresolved
 * uploads) so the backend is never told the scan is finished.
 */
export interface ContentUploadOutcome {
  session: ScanSession;
  blockFinalize: boolean;
}

export interface ContentUploader {
  run(
    session: ScanSession,
    options: { isCancelled: () => boolean }
  ): Promise<ContentUploadOutcome>;
}

export interface ScanControllerDeps {
  api: ScanApi;
  discovery: ScanDiscovery;
  store: ScanSessionStoreLike;
  classifyError: ErrorClassifier;
  now: () => number;
  newClientScanId: () => string;
  platform: string;
  appVersion: string | null;
  deviceLabel: string | null;
  limits: ScanLimits;
  batchSize?: number;
  /** Attempts per batch before parking the session as waiting. Default 2. */
  maxBatchAttempts?: number;
  /** Optional content-upload pass between registration and finalization. */
  contentUploader?: ContentUploader;
  onUpdate?: (session: ScanSession) => void;
}

export interface StartResult {
  status: 'cancelled' | 'unavailable' | 'finished';
  session: ScanSession | null;
  message?: string;
}

export interface ControllerSummary {
  /** Backend counters, separate from local discovery numbers. */
  backendFilesFound: number | null;
  backendFilesIngested: number | null;
  backendFilesFailed: number | null;
  locallyDiscovered: number;
  locallyFailed: number;
  locallySkipped: number;
  batchesConfirmed: number;
  batchesTotal: number;
  truncated: boolean;
}

/** Pure summary used by both the controller and the React hook. */
export function summarizeSession(session: ScanSession | null): ControllerSummary | null {
  if (!session) {
    return null;
  }
  const hasBackend = session.backendScanId !== null;
  return {
    backendFilesFound: hasBackend ? session.backendFilesFound : null,
    backendFilesIngested: hasBackend ? session.backendFilesIngested : null,
    backendFilesFailed: hasBackend ? session.backendFilesFailed : null,
    locallyDiscovered: session.assets.length,
    locallyFailed: session.localFailures.length,
    locallySkipped: session.skipped.length,
    batchesConfirmed: countConfirmedBatches(session),
    batchesTotal: session.batches.length,
    truncated: session.truncated,
  };
}

/* -------------------------------------------------------------------------- */
/* Controller                                                                 */
/* -------------------------------------------------------------------------- */

const TERMINAL_STATUSES = new Set([
  'completed',
  'partial',
  'failed',
  'cancelled',
  'unknown',
]);

export class ScanController {
  private readonly deps: ScanControllerDeps;
  private current: ScanSession | null = null;
  private cancelRequested = false;
  private finished = false;
  /** Guards against concurrent start/resume/retry runs duplicating work. */
  private executing = false;

  constructor(deps: ScanControllerDeps) {
    this.deps = deps;
  }

  get session(): ScanSession | null {
    return this.current;
  }

  /** True while a scan is active (a cancel can still be requested). */
  get isCancelling(): boolean {
    return this.cancelRequested && !this.finished;
  }

  setSession(session: ScanSession | null): void {
    this.current = session;
  }

  summary(session: ScanSession | null = this.current): ControllerSummary | null {
    return summarizeSession(session);
  }

  /* ------------------------------ full run ------------------------------ */

  /** Pick, discover, and (unless empty/cancelled) register and finalize. */
  async start(): Promise<StartResult> {
    this.resetRun();

    const picked = await this.deps.discovery.pickFolder();
    if (picked.status === 'cancelled') {
      return { status: 'cancelled', session: null };
    }
    if (picked.status === 'unavailable') {
      return { status: 'unavailable', session: null, message: picked.message };
    }
    if (this.cancelRequested) {
      return { status: 'cancelled', session: null };
    }

    const discovered = await this.deps.discovery.discoverFolder(picked.directory, {
      isCancelled: () => this.cancelRequested,
    });
    if (discovered.status === 'cancelled' || this.cancelRequested) {
      return { status: 'cancelled', session: null };
    }
    if (discovered.status === 'unavailable') {
      return { status: 'unavailable', session: null, message: discovered.message };
    }

    const session = buildScanSession({
      clientScanId: this.deps.newClientScanId(),
      nowMs: this.deps.now(),
      discovery: discovered.result,
      batchSize: this.deps.batchSize ?? MAX_BATCH_SIZE,
    });
    this.current = session;
    await this.persist(session);

    if (discovered.status === 'completed' && session.assets.length === 0) {
      const empty: ScanSession = { ...session, status: 'empty' };
      this.current = empty;
      await this.persist(empty);
      return { status: 'finished', session: empty };
    }

    const finished = await this.execute(session);
    return { status: 'finished', session: finished };
  }

  /**
   * Load a persisted session and, when it is resumable, continue registration
   * from the exact persisted state (no rediscovery, no rehash).
   *
   * A second call while a run is already executing is a no-op that returns the
   * in-flight session, so concurrent resume taps cannot double-upload or
   * double-finalize. Cancellation is still possible because `cancel()` sets the
   * stop flag independently of this guard.
   */
  async resume(session?: ScanSession | null): Promise<ScanSession | null> {
    if (this.executing) {
      return this.current;
    }
    // Claim the single-flight guard synchronously, before any await, so two
    // same-tick resume taps cannot both proceed to run the upload pass.
    this.executing = true;
    try {
      this.resetRun();
      const loaded = session ?? (await this.deps.store.load());
      if (!loaded || !isResumablePhase(loaded.status)) {
        this.current = loaded;
        return loaded;
      }
      this.current = { ...loaded, status: 'interrupted' };
      await this.persist(this.current);
      return await this.runExecution(this.current);
    } finally {
      this.executing = false;
    }
  }

  /** Re-run registration for a session parked in `waiting_for_reconciliation`. */
  async retry(): Promise<ScanSession | null> {
    if (this.executing) {
      return this.current;
    }
    if (!this.current) {
      return null;
    }
    this.executing = true;
    try {
      this.resetRun();
      return await this.runExecution(this.current);
    } finally {
      this.executing = false;
    }
  }

  /* -------------------------- registration ---------------------------- */

  private async execute(start: ScanSession): Promise<ScanSession> {
    // Single-flight: a concurrent run must never replay batches, the upload
    // pass or finalization. The first run owns the work; later callers return
    // the live session.
    if (this.executing) {
      return this.current ?? start;
    }
    this.executing = true;
    try {
      return await this.runExecution(start);
    } finally {
      this.executing = false;
    }
  }

  private async runExecution(start: ScanSession): Promise<ScanSession> {
    let session = start;

    // Pre-flight limits before touching the backend.
    const violation = describeLimitViolation(session.assets, this.deps.limits);
    if (violation) {
      return await this.finishWithError(session, 'limit_exceeded', violation);
    }

    if (session.backendScanId === null) {
      session = { ...session, status: 'creating_scan' };
      await this.persist(session);

      let created: MobileScan | null = null;
      try {
        created = await this.deps.api.createScan({
          clientScanId: session.clientScanId,
          platform: this.deps.platform,
          appVersion: this.deps.appVersion,
          deviceLabel: this.deps.deviceLabel,
        });
      } catch (error) {
        const classified = this.deps.classifyError(error);
        if (classified.kind === 'auth') {
          return this.parkForAuth(session);
        }
        // A network failure is ambiguous: the scan may exist. Reconcile.
        if (classified.kind === 'network') {
          const found = await this.safeFindByClientId(session.clientScanId);
          if (!found) {
            return this.parkWaiting(session, classified.message);
          }
          created = found;
        } else {
          return await this.finishWithError(session, classified.code ?? 'create_failed', classified.message);
        }
      }

      if (created) {
        session = this.applyBackendScan(session, created);
        await this.persist(session);
        if (this.isBackendTerminal(session)) {
          return this.settleTerminal(session);
        }
      }
    } else {
      // Resume path: never re-run a terminal scan.
      const reconciled = await this.safeGetScan(session.backendScanId);
      if (reconciled) {
        session = this.applyBackendScan(session, reconciled);
        await this.persist(session);
        if (this.isBackendTerminal(session)) {
          return this.settleTerminal(session);
        }
      }
    }

    if (this.cancelRequested) {
      return this.performCancel(session);
    }

    const registered = await this.registerBatches(session);
    session = registered.session;
    if (registered.stop) {
      return session;
    }

    if (this.cancelRequested) {
      return this.performCancel(session);
    }

    // Consent gate: with a content uploader present, a scan must not finalize
    // until the user has explicitly chosen to allow or decline content upload.
    // Pause here (durably) and let the UI drive the decision. Declining or
    // allowing persists a non-`not_requested` consent, which re-enters here and
    // passes the gate. This keeps the backend scan `ingesting` so upload tickets
    // can still be issued after the user decides.
    if (this.deps.contentUploader && session.uploadConsent === 'not_requested') {
      const paused: ScanSession = { ...session, status: 'awaiting_consent' };
      this.current = paused;
      try {
        await this.persist(paused);
      } catch (error) {
        // Do not upload or finalize on an unsaved decision point. Keep the
        // in-memory pause so the UI is honest, but surface the save failure.
        const unsaved: ScanSession = {
          ...paused,
          error: {
            code: 'persist_failed',
            message: `The consent checkpoint could not be saved on this device (${this.failureMessage(error)}), so the scan will not continue until it can be saved. Nothing has been uploaded.`,
          },
        };
        this.current = unsaved;
        this.deps.onUpdate?.(unsaved);
        return unsaved;
      }
      return paused;
    }

    // Content upload is explicit opt-in; the uploader itself preserves
    // metadata-only when consent was not granted.
    if (this.deps.contentUploader) {
      let outcome: ContentUploadOutcome;
      try {
        outcome = await this.deps.contentUploader.run(session, {
          isCancelled: () => this.cancelRequested,
        });
      } catch (error) {
        // A persistence failure inside the uploader is fatal for this run:
        // never finalize on top of an unsaved upload state.
        return await this.finishWithError(
          session,
          'upload_failed',
          this.failureMessage(error)
        );
      }
      session = outcome.session;
      this.current = session;
      if (outcome.blockFinalize) {
        return session;
      }
      if (this.cancelRequested) {
        return this.performCancel(session);
      }
    }

    return this.finalize(session);
  }

  private async registerBatches(
    start: ScanSession
  ): Promise<{ session: ScanSession; stop: boolean }> {
    let session = { ...start, status: 'registration' as ScanPhase };
    await this.persist(session);

    for (const batch of session.batches) {
      if (batch.state === 'confirmed') {
        continue;
      }
      if (this.cancelRequested) {
        return { session: await this.performCancel(session), stop: true };
      }

      const outcome = await this.sendBatch(session, batch);
      session = outcome.session;
      if (outcome.stop) {
        return { session, stop: true };
      }
    }

    return { session, stop: false };
  }

  private async sendBatch(
    session: ScanSession,
    batch: ScanSessionBatch
  ): Promise<{ session: ScanSession; stop: boolean }> {
    const maxAttempts = Math.max(1, this.deps.maxBatchAttempts ?? 2);
    let current = session;

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      // Write-ahead: persist the sent state before the request leaves the app.
      // If this write fails we must not send the batch: the durable marker that
      // proves the request was attempted would be missing after a restart.
      const marked = this.markBatch(current, batch.index, 'sent', batch.attempt + 1);
      current = marked;
      try {
        await this.persist(current);
      } catch (error) {
        return {
          session: this.failWithoutPersisting(
            current,
            'persist_failed',
            `The batch could not be saved on this device before sending, so nothing was sent. ${this.failureMessage(error)}`
          ),
          stop: true,
        };
      }

      let input;
      try {
        input = assetInputsForBatch(current, batch);
      } catch (error) {
        return {
          session: this.finishWithErrorSync(current, 'batch_build_failed', this.messageOf(error)),
          stop: true,
        };
      }

      const scanId = current.backendScanId;
      if (scanId === null) {
        return {
          session: this.finishWithErrorSync(
            current,
            'create_failed',
            'No backend scan was created.'
          ),
          stop: true,
        };
      }

      try {
        const result = await this.deps.api.ingestBatch(scanId, { assets: input });

        // A concurrent cancel may have settled while this request was in flight.
        // Its authoritative result wins; do not overwrite it by continuing.
        if (this.finished && this.current) {
          return { session: this.current, stop: true };
        }

        current = this.applyBackendResult(current, result);

        if (result.inserted + result.duplicatesIgnored === batch.assetIds.length) {
          current = this.markBatch(current, batch.index, 'confirmed', batch.attempt + 1);
          await this.persist(current);
          return { session: current, stop: false };
        }

        // Counts do not add up: reconcile before trusting anything.
        const reconciled = await this.safeGetScan(scanId);
        if (reconciled && this.isBackendTerminal({ ...current, backendStatus: reconciled.status })) {
          const settled = this.applyBackendScan(current, reconciled);
          await this.persist(settled);
          return { session: this.settleTerminal(settled), stop: true };
        }
        current = this.parkWaitingSync(
          current,
          'The backend did not acknowledge every asset in this batch.'
        );
        await this.persist(current);
        return { session: current, stop: true };
      } catch (error) {
        const classified = this.deps.classifyError(error);

        if (classified.kind === 'auth') {
          return { session: await this.parkForAuth(current), stop: true };
        }

        if (classified.kind === 'validation') {
          // A 422 will not change on retry; record it honestly and stop.
          return {
            session: this.finishWithErrorSync(
              current,
              classified.code ?? 'validation_failed',
              classified.message
            ),
            stop: true,
          };
        }

        if (classified.kind === 'conflict' || classified.code === 'scan_not_ingesting') {
          const reconciled = await this.safeGetScan(scanId);
          if (reconciled) {
            const settled = this.applyBackendScan(current, reconciled);
            await this.persist(settled);
            if (this.isBackendTerminal(settled)) {
              return { session: this.settleTerminal(settled), stop: true };
            }
          }
          current = this.parkWaitingSync(current, classified.message);
          await this.persist(current);
          return { session: current, stop: true };
        }

        if (classified.kind === 'network' || classified.kind === 'server') {
          // Ambiguous: the batch may have been applied. Reconcile, then retry
          // the exact same payload while the scan is still ingesting.
          const reconciled = await this.safeGetScan(scanId);
          if (reconciled) {
            if (this.isBackendTerminal({ ...current, backendStatus: reconciled.status })) {
              const settled = this.applyBackendScan(current, reconciled);
              await this.persist(settled);
              return { session: this.settleTerminal(settled), stop: true };
            }
            current = this.applyBackendScan(current, reconciled);
          }
          if (attempt < maxAttempts) {
            continue;
          }
          current = this.parkWaitingSync(current, classified.message);
          await this.persist(current);
          return { session: current, stop: true };
        }

        return {
          session: this.finishWithErrorSync(
            current,
            classified.code ?? 'batch_failed',
            classified.message
          ),
          stop: true,
        };
      }
    }

    return { session: current, stop: true };
  }

  /* ---------------------------- finalize ------------------------------ */

  private async finalize(start: ScanSession): Promise<ScanSession> {
    let session: ScanSession = { ...start, status: 'finalizing' };
    await this.persist(session);

    if (this.cancelRequested) {
      return this.performCancel(session);
    }

    const scanId = session.backendScanId;
    if (scanId === null) {
      return this.finishWithErrorSync(session, 'create_failed', 'No backend scan to finalize.');
    }

    try {
      const scan = await this.deps.api.finalizeScan(scanId);
      session = this.applyBackendScan(session, scan);
      await this.persist(session);
      return this.settleTerminal(session);
    } catch (error) {
      const classified = this.deps.classifyError(error);

      if (classified.kind === 'auth') {
        return this.parkForAuth(session);
      }

      if (classified.code === 'scan_cancelled') {
        // Cancellation committed first; the authoritative state is cancelled.
        const reconciled = await this.safeGetScan(scanId);
        if (reconciled) {
          session = this.applyBackendScan(session, reconciled);
          await this.persist(session);
          return this.settleTerminal(session);
        }
        return this.settleTerminal({ ...session, backendStatus: 'cancelled', status: 'cancelled' });
      }

      if (classified.code === 'empty_scan') {
        return this.finishWithErrorSync(
          session,
          'empty_scan',
          'The backend reports no registered assets, so the scan cannot be finalized.'
        );
      }

      if (classified.kind === 'network' || classified.kind === 'server') {
        // Ambiguous finalize: reconcile with GET. Never claim success blindly.
        const reconciled = await this.safeGetScan(scanId);
        if (reconciled) {
          session = this.applyBackendScan(session, reconciled);
          await this.persist(session);
          if (this.isBackendTerminal(session)) {
            return this.settleTerminal(session);
          }
        }
        return this.parkWaiting(session, classified.message);
      }

      return this.finishWithErrorSync(
        session,
        classified.code ?? 'finalize_failed',
        classified.message
      );
    }
  }

  /* ---------------------------- cancel -------------------------------- */

  /**
   * Request cancellation. Sets the local stop flag immediately so discovery and
   * batch loops stop, then asks the backend. The backend's committed state is
   * authoritative: if finalization already won, the actual status is reported.
   */
  async cancel(): Promise<ScanSession | null> {
    this.cancelRequested = true;
    const session = this.current;
    if (!session) {
      return null;
    }
    if (session.backendScanId === null) {
      const local: ScanSession = {
        ...session,
        status: 'cancelled',
        cancelRequested: true,
      };
      this.current = local;
      await this.persist(local);
      return local;
    }
    return this.performCancel(session);
  }

  private async performCancel(session: ScanSession): Promise<ScanSession> {
    // Idempotent: a cancellation that already settled is returned as-is rather
    // than issuing a second request (the loop may ask again after a concurrent
    // user cancel already completed).
    if (
      this.finished &&
      this.current !== null &&
      this.current.status === 'cancelled'
    ) {
      return this.current;
    }
    if (session.status === 'cancelled' && session.backendStatus === 'cancelled') {
      return session;
    }
    let current: ScanSession = { ...session, status: 'cancelling', cancelRequested: true };
    await this.persist(current);

    const scanId = current.backendScanId;
    if (scanId === null) {
      current = { ...current, status: 'cancelled' };
      await this.persist(current);
      return current;
    }

    try {
      const scan = await this.deps.api.cancelScan(scanId);
      current = this.applyBackendScan(current, scan);
      await this.persist(current);
      return this.settleTerminal(current);
    } catch (error) {
      const classified = this.deps.classifyError(error);

      if (classified.kind === 'auth') {
        return this.parkForAuth(current);
      }

      // Already finished: report the actual committed status, not "cancelled".
      const reconciled = await this.safeGetScan(scanId);
      if (reconciled) {
        current = this.applyBackendScan(current, reconciled);
        await this.persist(current);
        if (this.isBackendTerminal(current)) {
          return this.settleTerminal(current);
        }
      }

      if (classified.kind === 'network' || classified.kind === 'server') {
        // Cancellation is unconfirmed; never claim success.
        return this.parkWaiting(current, 'Cancellation could not be confirmed.');
      }

      return this.finishWithErrorSync(
        current,
        classified.code ?? 'cancel_failed',
        classified.message
      );
    }
  }

  /* ---------------------------- helpers ------------------------------- */

  private resetRun(): void {
    this.cancelRequested = false;
    this.finished = false;
  }

  private markBatch(
    session: ScanSession,
    index: number,
    state: ScanSessionBatch['state'],
    attempt: number
  ): ScanSession {
    return {
      ...session,
      batches: session.batches.map((batch) =>
        batch.index === index ? { ...batch, state, attempt } : batch
      ),
    };
  }

  private applyBackendScan(session: ScanSession, scan: MobileScan): ScanSession {
    return {
      ...session,
      backendScanId: scan.scanId,
      backendStatus: scan.status,
      backendFilesFound: scan.filesFound,
      backendFilesIngested: scan.filesIngested,
      backendFilesFailed: scan.filesFailed,
      status:
        session.cancelRequested && scan.status === 'ingesting'
          ? session.status
          : phaseForBackendStatus(scan.status),
    };
  }

  private applyBackendResult(session: ScanSession, result: MobileAssetBatchResult): ScanSession {
    return {
      ...session,
      backendFilesFound: result.filesFound,
      backendFilesIngested: result.filesIngested,
      backendFilesFailed: result.filesFailed,
    };
  }

  private isBackendTerminal(session: ScanSession): boolean {
    return session.backendStatus !== null && TERMINAL_STATUSES.has(session.backendStatus);
  }

  private settleTerminal(session: ScanSession): ScanSession {
    this.finished = true;
    const status =
      session.backendStatus !== null
        ? phaseForBackendStatus(session.backendStatus)
        : session.status;
    return { ...session, status };
  }

  private async safeGetScan(scanId: number): Promise<MobileScan | null> {
    try {
      return await this.deps.api.getScan(scanId);
    } catch {
      return null;
    }
  }

  private async safeFindByClientId(clientScanId: string): Promise<MobileScan | null> {
    try {
      return await this.deps.api.findScanByClientId(clientScanId);
    } catch {
      return null;
    }
  }

  private async parkForAuth(session: ScanSession): Promise<ScanSession> {
    const next: ScanSession = { ...session, status: 'auth_required' };
    this.current = next;
    await this.persist(next);
    return next;
  }

  private async parkWaiting(session: ScanSession, message: string): Promise<ScanSession> {
    const next = this.parkWaitingSync(session, message);
    this.current = next;
    await this.persist(next);
    return next;
  }

  private parkWaitingSync(session: ScanSession, message: string): ScanSession {
    return {
      ...session,
      status: 'waiting_for_reconciliation',
      error: { code: 'unconfirmed', message },
    };
  }

  /**
   * Finish in a failed state and persist it. The write is awaited: a failure
   * here must never surface as an unhandled rejection, and the returned state
   * must not claim to be durable when the write did not land. The original
   * operation error is preserved (same `code`, message kept as a prefix) while
   * the persistence failure is reported alongside it.
   */
  private async finishWithError(
    session: ScanSession,
    code: string,
    message: string
  ): Promise<ScanSession> {
    const next = this.finishWithErrorSync(session, code, message);
    this.current = next;
    try {
      await this.persist(next);
      return next;
    } catch (error) {
      const unpersisted: ScanSession = {
        ...next,
        error: {
          code,
          message: `${message} This failed state could not be saved on this device (${this.failureMessage(error)}), so it will not survive an app restart.`,
        },
      };
      this.current = unpersisted;
      this.deps.onUpdate?.(unpersisted);
      return unpersisted;
    }
  }

  private finishWithErrorSync(session: ScanSession, code: string, message: string): ScanSession {
    this.finished = true;
    return {
      ...session,
      status: 'failed',
      error: { code, message },
    };
  }

  /**
   * Settle a failure in memory when the durable write itself failed. The state
   * is intentionally not persisted and the UI is told it is not durable.
   */
  private failWithoutPersisting(
    session: ScanSession,
    code: string,
    message: string
  ): ScanSession {
    const next = this.finishWithErrorSync(session, code, message);
    this.current = next;
    this.deps.onUpdate?.(next);
    return next;
  }

  private messageOf(error: unknown): string {
    return this.deps.classifyError(error).message;
  }

  /** Human-readable message for a persistence failure (no paths or secrets). */
  private failureMessage(error: unknown): string {
    if (error instanceof Error && error.message) {
      return error.message;
    }
    return this.deps.classifyError(error).message;
  }

  private async persist(session: ScanSession): Promise<void> {
    const stamped: ScanSession = { ...session, updatedAtMs: this.deps.now() };
    this.current = stamped;
    await this.deps.store.save(stamped);
    this.deps.onUpdate?.(stamped);
  }
}

/** Build the classifier used by the app from an already-built `ApiError`. */
export function isTerminalBackendStatus(status: string): boolean {
  return TERMINAL_STATUSES.has(status);
}
