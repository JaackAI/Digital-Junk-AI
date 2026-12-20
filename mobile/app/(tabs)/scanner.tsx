import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';

import { AppButton } from '@/components/AppButton';
import { Card } from '@/components/Card';
import { ScanAssetRow } from '@/components/ScanAssetRow';
import { Screen } from '@/components/Screen';
import { SectionHeader } from '@/components/SectionHeader';
import { StatCard, StatGrid } from '@/components/StatCard';
import { Tag, type TagTone } from '@/components/Tag';
import { TopBar } from '@/components/TopBar';
import { formatBytes, formatNumber } from '@/constants/format';
import { useScanController, type ScanUiPhase } from '@/hooks/useScanController';
import { useTheme } from '@/hooks/useTheme';
import type { MobileAsset, MobileUploadState } from '@/services/api/types';
import type {
  ScanSession,
  ScanSessionAsset,
  UploadAssetState,
} from '@/services/scanner/scanSession';
import { describeUploadState, type UploadSummary } from '@/services/scanner/uploadPlan';

/** Cap the rows rendered at once; a scan can hold thousands of files. */
const MAX_PER_FILE_ROWS = 100;

const PHASE_LABEL: Record<ScanUiPhase, string> = {
  idle: 'READY',
  running: 'IN PROGRESS',
  empty: 'EMPTY',
  completed: 'COMPLETED',
  partial: 'PARTIAL',
  failed: 'FAILED',
  cancelled: 'CANCELLED',
  unknown: 'UNKNOWN',
  auth_required: 'AUTH REQUIRED',
  interrupted: 'INTERRUPTED',
  awaiting_consent: 'NEEDS CONSENT',
  waiting_for_reconciliation: 'NEEDS RECONCILIATION',
};

const PHASE_TONE: Record<ScanUiPhase, TagTone> = {
  idle: 'neutral',
  running: 'accent',
  empty: 'neutral',
  completed: 'success',
  partial: 'warning',
  failed: 'danger',
  cancelled: 'neutral',
  unknown: 'warning',
  auth_required: 'danger',
  interrupted: 'warning',
  awaiting_consent: 'warning',
  waiting_for_reconciliation: 'warning',
};

/** What the controller is doing right now, in plain words. Never a percent. */
function describePhase(session: ScanSession | null, phase: ScanUiPhase): string {
  if (!session) {
    return phase === 'running'
      ? 'Ask for a folder, then read and hash its files on this device.'
      : 'Choose a folder to index. Nothing leaves the device until metadata is registered.';
  }

  switch (session.status) {
    case 'discovery':
      return 'Reading file names and hashing contents on this device.';
    case 'discovered':
      return 'Discovery finished. The session is saved locally.';
    case 'creating_scan':
      return 'Creating the scan on the backend.';
    case 'registration':
      return 'Registering file metadata with the backend in batches.';
    case 'awaiting_consent':
      return 'Choose whether to upload the contents of supported files, or keep metadata only. The scan is paused until you decide.';
    case 'waiting_for_reconciliation':
      return 'Some requests were not confirmed. Reconcile with the backend before continuing.';
    case 'finalizing':
      return 'Asking the backend for the final result.';
    case 'cancelling':
      return 'Cancelling and waiting for the backend to confirm.';
    case 'completed':
      return 'The backend confirmed the scan completed.';
    case 'partial':
      return 'The backend confirmed a partial result.';
    case 'failed':
      return 'The scan failed before a result could be confirmed.';
    case 'cancelled':
      return 'The backend confirmed the scan was cancelled.';
    case 'unknown':
      return 'The backend returned a status this app does not recognise.';
    case 'auth_required':
      return 'The backend rejected the request. Add a bearer token in Settings.';
    case 'interrupted':
      return 'A previous run stopped before it finished. You can resume where it stopped.';
    case 'empty':
      return 'No readable files were found, so no scan was sent to the backend.';
    case 'idle':
    default:
      return 'Choose a folder to index.';
  }
}

/** Per-state upload counts, shown only when there is something to report. */
function UploadBreakdown({ uploads }: { uploads: UploadSummary }) {
  const theme = useTheme();
  const rows: { label: string; value: number }[] = [
    { label: describeUploadState('verification_failed'), value: uploads.verificationFailed },
    { label: describeUploadState('extraction_failed'), value: uploads.extractionFailed },
    { label: describeUploadState('uploaded_expired'), value: uploads.expired },
    { label: describeUploadState('interrupted'), value: uploads.interrupted },
    { label: describeUploadState('skipped_unsupported'), value: uploads.skipped },
  ].filter((row) => row.value > 0);

  if (rows.length === 0) {
    return null;
  }

  return (
    <View style={styles.breakdown}>
      {rows.map((row) => (
        <Text
          key={row.label}
          style={[theme.typography.caption, { color: theme.colors.textMuted }]}
        >
          {row.label}: {formatNumber(row.value)}
        </Text>
      ))}
    </View>
  );
}

/**
 * Project the scanner's detailed client upload state onto the server's coarse
 * content-state vocabulary. This never claims more than the app has confirmed:
 * a file is `extracted` only when the backend reported extracted text, and any
 * state that is not confirmed-uploaded stays `metadata_only`. Uploads still in
 * flight or awaiting confirmation therefore stay metadata-only here; the
 * aggregate breakdown above counts them separately.
 */
function contentStateForUpload(uploadState: UploadAssetState): MobileUploadState {
  switch (uploadState) {
    case 'extracted':
      return 'extracted';
    case 'no_text':
    case 'uploaded_expired':
    case 'extraction_failed':
      return 'uploaded';
    case 'verification_failed':
      return 'failed';
    default:
      return 'metadata_only';
  }
}

/**
 * Read-only view model for `ScanAssetRow`. Built from API-safe metadata only —
 * `localUri` and `localRelativePath` are never read, so no device path can
 * reach the row.
 */
function toDisplayAsset(asset: ScanSessionAsset): MobileAsset {
  return {
    assetId: asset.serverAssetId ?? 0,
    clientAssetId: asset.clientAssetId,
    label: asset.metadata.label,
    extension: asset.metadata.extension,
    mimeType: asset.metadata.mimeType,
    sizeBytes: asset.metadata.sizeBytes,
    sha256: asset.metadata.sha256,
    hashSource: 'device_reported',
    uploadState: contentStateForUpload(asset.uploadState),
    modifiedAtDeviceMs: asset.metadata.modifiedAtDeviceMs,
    createdAtDeviceMs: asset.metadata.createdAtDeviceMs,
  };
}

/** Uploads that the backend has not yet confirmed one way or the other. */
function isUnconfirmedUpload(uploadState: UploadAssetState): boolean {
  return (
    uploadState === 'pending' ||
    uploadState === 'uploading' ||
    uploadState === 'interrupted' ||
    uploadState === 'unresolved'
  );
}

/** Per-file outcomes beneath the aggregate upload breakdown. */
function PerFileOutcomes({ assets }: { assets: ScanSessionAsset[] }) {
  const theme = useTheme();
  const shown = assets.slice(0, MAX_PER_FILE_ROWS);
  const remaining = assets.length - shown.length;
  const hasUnconfirmed = assets.some((asset) => isUnconfirmedUpload(asset.uploadState));

  return (
    <>
      <SectionHeader
        title="Per-file outcomes"
        subtitle="Server-visible content state for each file"
      />

      <Card>
        <View style={styles.assetList}>
          {shown.map((asset, index) => (
            <View
              key={asset.clientAssetId}
              style={
                index > 0
                  ? { borderTopWidth: 1, borderTopColor: theme.colors.border, paddingTop: 14 }
                  : undefined
              }
            >
              <ScanAssetRow asset={toDisplayAsset(asset)} />
            </View>
          ))}
        </View>

        <Text style={[theme.typography.micro, { color: theme.colors.textMuted, marginTop: 12 }]}>
          {remaining > 0
            ? `Showing the first ${formatNumber(shown.length)} of ${formatNumber(
                assets.length
              )} files. Open this scan in History for the complete list.`
            : `${formatNumber(assets.length)} file${assets.length === 1 ? '' : 's'} listed.`}
        </Text>

        {hasUnconfirmed ? (
          <Text style={[theme.typography.micro, { color: theme.colors.textMuted, marginTop: 6 }]}>
            A file is marked extracted only when the backend confirmed text. Files still
            uploading or awaiting confirmation stay metadata-only here; the breakdown above
            counts those client-side outcomes separately.
          </Text>
        ) : null}
      </Card>
    </>
  );
}

export default function ScannerScreen() {
  const theme = useTheme();
  const scan = useScanController();
  const session = scan.session;
  const summary = scan.summary;
  const uploads = scan.uploads;

  const backendTotalBytes = session
    ? session.assets.reduce((total, asset) => total + asset.metadata.sizeBytes, 0)
    : 0;

  return (
    <Screen testID="scanner-screen">
      <TopBar title="Smart Scanner" subtitle="Index a folder on this device" />

      {!scan.hydrated ? null : !scan.enabled ? (
        <Card title="Backend not configured" subtitle="Metadata is never sent without a backend">
          <View style={styles.noticeRow}>
            <MaterialCommunityIcons name="lan-disconnect" size={18} color={theme.colors.warning} />
            <Text
              style={[
                theme.typography.caption,
                { color: theme.colors.warning, flex: 1, marginLeft: 8 },
              ]}
            >
              Add and enable a backend URL in Settings to run a real scan. Nothing is scanned or
              uploaded until then.
            </Text>
          </View>
        </Card>
      ) : (
        <>
          <SectionHeader title="Source" subtitle="Only the folder you pick is read" />

          <Card>
            <Text style={[theme.typography.body, { color: theme.colors.textSecondary }]}>
              The system folder picker grants read access to one folder. Files are hashed on this
              device and only names, sizes and hashes are registered with the backend. File
              contents are uploaded only if you explicitly allow it for this scan.
            </Text>

            <View style={styles.buttonRow}>
              <AppButton
                label="Choose folder"
                icon="folder-search-outline"
                size="lg"
                disabled={scan.busy}
                loading={scan.busy && !session}
                onPress={scan.start}
                testID="scanner-start"
              />
              {scan.canResume ? (
                <AppButton
                  label="Resume"
                  icon="play"
                  size="lg"
                  variant="secondary"
                  disabled={scan.busy}
                  onPress={scan.resume}
                  testID="scanner-resume"
                />
              ) : null}
              {scan.phase === 'running' || scan.phase === 'awaiting_consent' ? (
                <AppButton
                  label="Cancel"
                  icon="close"
                  variant="danger"
                  size="lg"
                  onPress={scan.cancel}
                  testID="scanner-cancel"
                />
              ) : null}
            </View>

            {scan.notice ? (
              <Text
                style={[
                  theme.typography.caption,
                  { color: theme.colors.warning, marginTop: 12 },
                ]}
              >
                {scan.notice}
              </Text>
            ) : null}
          </Card>

          <Card
            title="Status"
            accessory={<Tag label={PHASE_LABEL[scan.phase]} tone={PHASE_TONE[scan.phase]} />}
          >
            <Text style={[theme.typography.body, { color: theme.colors.textSecondary }]}>
              {describePhase(session, scan.phase)}
            </Text>

            {session?.error ? (
              <View style={[styles.noticeRow, { marginTop: 12 }]}>
                <MaterialCommunityIcons
                  name="alert-circle-outline"
                  size={18}
                  color={theme.colors.danger}
                />
                <Text
                  style={[
                    theme.typography.caption,
                    { color: theme.colors.danger, flex: 1, marginLeft: 8 },
                  ]}
                >
                  {session.error.message}
                </Text>
              </View>
            ) : null}

            {session ? (
              <>
                <Text
                  style={[
                    theme.typography.micro,
                    { color: theme.colors.textMuted, marginTop: 14, marginBottom: 6 },
                  ]}
                >
                  {session.folderLabel || 'Selected folder'}
                </Text>
                <Text style={[theme.typography.caption, { color: theme.colors.textMuted }]}>
                  Session saved on this device. Scan id: {session.clientScanId.slice(0, 8)}…
                </Text>
              </>
            ) : null}
          </Card>

          {session && session.assets.length > 0 ? (
            <Card
              title="Content upload"
              subtitle="Optional. Metadata-only scans still work."
            >
              {session.uploadConsent === 'not_requested' ? (
                <>
                  <Text style={[theme.typography.body, { color: theme.colors.textSecondary }]}>
                    Allow this scan to upload the contents of supported files (text, PDF, DOCX,
                    CSV, XLSX) so the backend can extract text. Files that are not selected stay
                    metadata-only.
                  </Text>
                  <View style={styles.buttonRow}>
                    <AppButton
                      label="Allow for this scan"
                      icon="cloud-upload-outline"
                      disabled={scan.busy}
                      onPress={scan.allowContentUpload}
                      testID="scanner-allow-upload"
                    />
                    <AppButton
                      label="Keep metadata only"
                      icon="shield-check-outline"
                      variant="secondary"
                      disabled={scan.busy}
                      onPress={scan.declineContentUpload}
                      testID="scanner-decline-upload"
                    />
                  </View>
                </>
              ) : session.uploadConsent === 'declined' ? (
                <Text style={[theme.typography.caption, { color: theme.colors.textMuted }]}>
                  Content upload was declined for this scan. Only metadata has been sent.
                </Text>
              ) : (
                <Text style={[theme.typography.caption, { color: theme.colors.textMuted }]}>
                  Content upload is allowed for this scan. Text is reported only when the
                  backend confirms it; failures and expired content are shown as such.
                </Text>
              )}
            </Card>
          ) : null}

          {session && uploads && uploads.selected + uploads.unresolved > 0 ? (
            <Card title="Text extraction" subtitle="Reported by the backend">
              <StatGrid>
                <StatCard label="Extracted" value={formatNumber(uploads.extracted)} caption="Text available" />
                <StatCard label="No text" value={formatNumber(uploads.noText)} caption="Verified empty" />
                <StatCard
                  label="Rejected"
                  value={formatNumber(uploads.verificationFailed)}
                  caption="Failed verification"
                />
                <StatCard
                  label="Unconfirmed"
                  value={formatNumber(uploads.unresolved + uploads.interrupted)}
                  caption="Retry or exclude"
                />
              </StatGrid>
              <UploadBreakdown uploads={uploads} />
            </Card>
          ) : null}

          {session && session.assets.length > 0 ? (
            <PerFileOutcomes assets={session.assets} />
          ) : null}

          {session && summary ? (
            <>
              <SectionHeader title="This device" subtitle="Discovery and hashing results" />
              <StatGrid>
                <StatCard
                  label="Discovered"
                  value={formatNumber(summary.locallyDiscovered)}
                  caption="Files with metadata"
                />
                <StatCard
                  label="Hash failed"
                  value={formatNumber(summary.locallyFailed)}
                  caption="Not registered"
                />
                <StatCard
                  label="Skipped"
                  value={formatNumber(summary.locallySkipped)}
                  caption="Folders or entries"
                />
                <StatCard
                  label="Batches"
                  value={`${summary.batchesConfirmed}/${summary.batchesTotal}`}
                  caption="Confirmed"
                />
              </StatGrid>

              {summary.truncated ? (
                <Card>
                  <View style={styles.noticeRow}>
                    <MaterialCommunityIcons
                      name="content-cut"
                      size={18}
                      color={theme.colors.warning}
                    />
                    <Text
                      style={[
                        theme.typography.caption,
                        { color: theme.colors.warning, flex: 1, marginLeft: 8 },
                      ]}
                    >
                      Discovery stopped at the file cap. Some files were not read.
                    </Text>
                  </View>
                </Card>
              ) : null}

              {session.backendScanId !== null ? (
                <>
                  <SectionHeader title="Backend" subtitle="Reported by the server" />
                  <StatGrid>
                    <StatCard
                      label="Registered"
                      value={formatNumber(summary.backendFilesFound ?? 0)}
                      caption="Files found"
                    />
                    <StatCard
                      label="Ingested"
                      value={formatNumber(summary.backendFilesIngested ?? 0)}
                      caption="By the backend"
                    />
                    <StatCard
                      label="Backend failed"
                      value={formatNumber(summary.backendFilesFailed ?? 0)}
                      caption="Server-side"
                    />
                    <StatCard
                      label="Size"
                      value={formatBytes(backendTotalBytes)}
                      caption="Selected metadata"
                    />
                  </StatGrid>

                  <Card>
                    <Text style={[theme.typography.caption, { color: theme.colors.textMuted }]}>
                      Backend counters only reflect metadata the server received. Local discovery
                      and hashing failures are tracked separately above and are not included in
                      the backend&apos;s status.
                    </Text>
                  </Card>
                </>
              ) : null}

              {scan.uploadBlocked ? (
                <Card title="Uploads not confirmed" subtitle="Finalization is paused">
                  <Text
                    style={[
                      theme.typography.caption,
                      { color: theme.colors.textSecondary, marginBottom: 12 },
                    ]}
                  >
                    Some files could not be confirmed by the server. Retry, or finish without
                    them — they will stay metadata-only and are never reported as extracted.
                  </Text>
                  <View style={styles.buttonRow}>
                    <AppButton
                      label="Retry uploads"
                      icon="refresh"
                      variant="secondary"
                      disabled={scan.busy}
                      onPress={scan.retry}
                      testID="scanner-retry-uploads"
                    />
                    <AppButton
                      label="Finish without these files"
                      icon="check-circle-outline"
                      disabled={scan.busy}
                      onPress={scan.finishWithoutUnresolved}
                      testID="scanner-finish-without"
                    />
                  </View>
                </Card>
              ) : null}

              {scan.canResume ? (
                <Card>
                  <Text
                    style={[
                      theme.typography.caption,
                      { color: theme.colors.textSecondary, marginBottom: 12 },
                    ]}
                  >
                    This scan can continue from the saved session using the same identifiers.
                  </Text>
                  <AppButton
                    label="Retry registration"
                    icon="refresh"
                    variant="secondary"
                    fullWidth
                    disabled={scan.busy}
                    onPress={scan.retry}
                  />
                </Card>
              ) : null}

              <AppButton
                label="Clear session"
                icon="delete-outline"
                variant="ghost"
                fullWidth
                disabled={scan.busy}
                onPress={scan.dismiss}
              />
            </>
          ) : null}
        </>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  noticeRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
  },
  buttonRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
    marginTop: 16,
  },
  breakdown: {
    marginTop: 12,
    gap: 4,
  },
  assetList: {
    gap: 14,
  },
});