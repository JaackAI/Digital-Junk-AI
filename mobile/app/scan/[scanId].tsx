import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { MaterialCommunityIcons } from '@expo/vector-icons';

import { AppButton } from '@/components/AppButton';
import { Card } from '@/components/Card';
import { EmptyState } from '@/components/EmptyState';
import { MobileScanStatusTag } from '@/components/MobileScanStatusTag';
import { ScanAssetRow } from '@/components/ScanAssetRow';
import { Screen } from '@/components/Screen';
import { SectionHeader } from '@/components/SectionHeader';
import { StatCard, StatGrid } from '@/components/StatCard';
import { TopBar } from '@/components/TopBar';
import { formatApiTimestamp, formatBytes, formatNumber } from '@/constants/format';
import { useMobileScanAssets } from '@/hooks/useMobileScanAssets';
import { useMobileScanDetail } from '@/hooks/useMobileScanDetail';
import { useTheme } from '@/hooks/useTheme';

export default function ScanDetailScreen() {
  const theme = useTheme();
  const params = useLocalSearchParams<{ scanId?: string }>();
  const rawScanId = Array.isArray(params.scanId) ? params.scanId[0] : params.scanId;
  const parsed = rawScanId ? Number(rawScanId) : Number.NaN;
  const scanId = Number.isInteger(parsed) && parsed > 0 ? parsed : null;

  const detail = useMobileScanDetail(scanId);
  const assets = useMobileScanAssets(scanId, { limit: 50 });

  const scan = detail.scan;

  if (!assets.hydrated) {
    return (
      <Screen testID="scan-detail-screen">
        <TopBar title="Scan details" subtitle="Resolving the backend connection" showBack onBack={() => router.back()} />
        <Card>
          <EmptyState
            icon="timer-sand"
            title="Loading scan"
            message="Resolving the backend connection."
          />
        </Card>
      </Screen>
    );
  }

  if (!assets.enabled) {
    return (
      <Screen testID="scan-detail-screen">
        <TopBar title="Scan details" subtitle="Backend not connected" showBack onBack={() => router.back()} />
        <Card>
          <EmptyState
            icon="lan-disconnect"
            title="Backend not connected"
            message="Enable the backend and save a bearer token in Settings to view a scan."
            action={
              <AppButton
                label="Open settings"
                icon="cog-outline"
                variant="secondary"
                onPress={() => router.push('/settings')}
              />
            }
          />
        </Card>
      </Screen>
    );
  }

  if (scanId === null) {
    return (
      <Screen testID="scan-detail-screen">
        <TopBar title="Scan details" subtitle="Invalid scan" showBack onBack={() => router.back()} />
        <Card>
          <EmptyState
            icon="alert-circle-outline"
            title="Scan not found"
            message="This screen needs a valid scan id."
            action={
              <AppButton
                label="Back to history"
                icon="history"
                variant="secondary"
                onPress={() => router.back()}
              />
            }
          />
        </Card>
      </Screen>
    );
  }

  return (
    <Screen testID="scan-detail-screen">
      <TopBar
        title={scan ? `Scan #${scan.scanId}` : `Scan #${scanId}`}
        subtitle={scan ? `${scan.deviceLabel ?? scan.platform} · ${scan.source}` : 'Mobile scan'}
        showBack
        onBack={() => router.back()}
      />

      {detail.loading && !scan ? (
        <Card>
          <EmptyState
            icon="timer-sand"
            title="Loading scan"
            message="Fetching this scan record from the backend."
          />
        </Card>
      ) : detail.error && !scan ? (
        <Card>
          <EmptyState
            icon="alert-circle-outline"
            title="Could not load this scan"
            message={detail.error}
            action={
              <AppButton
                label="Retry"
                icon="refresh"
                variant="secondary"
                onPress={detail.refresh}
              />
            }
          />
        </Card>
      ) : scan ? (
        <Card>
          <View style={styles.row}>
            <View
              style={[
                styles.icon,
                {
                  backgroundColor: theme.colors.surfaceMuted,
                  borderRadius: theme.radius.md,
                },
              ]}
            >
              <MaterialCommunityIcons
                name="cellphone-link"
                size={20}
                color={theme.colors.textSecondary}
              />
            </View>
            <View style={styles.text}>
              <Text style={[theme.typography.bodyStrong, { color: theme.colors.text }]}>
                {`Scan #${scan.scanId}`}
              </Text>
              <Text
                style={[
                  theme.typography.caption,
                  { color: theme.colors.textMuted, marginTop: 2 },
                ]}
              >
                {`${scan.platform}${scan.appVersion ? ` · app ${scan.appVersion}` : ''}`}
              </Text>
            </View>
            <MobileScanStatusTag status={scan.status} />
          </View>

          <View style={[styles.timestamps, { borderTopColor: theme.colors.border }]}>
            <Timestamp label="Created" value={formatApiTimestamp(scan.createdAt)} />
            <Timestamp label="Completed" value={formatApiTimestamp(scan.completedAt)} />
          </View>

          <View style={{ marginTop: 16 }}>
            <StatGrid>
              <StatCard label="Found" value={formatNumber(scan.filesFound)} caption="reported by backend" />
              <StatCard label="Ingested" value={formatNumber(scan.filesIngested)} caption="metadata ingested" />
              <StatCard label="Failed" value={formatNumber(scan.filesFailed)} caption="failed assets" />
              <StatCard label="Total size" value={formatBytes(scan.totalSizeBytes)} caption="sum of ingested files" />
            </StatGrid>
          </View>

          <Text
            style={[
              theme.typography.caption,
              { color: theme.colors.textMuted, marginTop: 12 },
            ]}
          >
            {`${formatNumber(scan.duplicateGroupCount)} duplicate groups · ${formatBytes(
              scan.duplicateSizeBytes
            )} duplicated`}
          </Text>
        </Card>
      ) : null}

      <SectionHeader
        title="Files"
        subtitle="Per-file outcomes reported by the backend"
      />

      {assets.loading && assets.assets.length === 0 ? (
        <Card>
          <EmptyState
            icon="timer-sand"
            title="Loading files"
            message="Fetching this scan's assets from the backend."
          />
        </Card>
      ) : assets.error && assets.assets.length === 0 ? (
        <Card>
          <EmptyState
            icon="alert-circle-outline"
            title="Could not load files"
            message={assets.error}
            action={
              <AppButton
                label="Retry"
                icon="refresh"
                variant="secondary"
                onPress={assets.refresh}
              />
            }
          />
        </Card>
      ) : assets.assets.length === 0 ? (
        <Card>
          <EmptyState
            icon="file-question-outline"
            title="No files recorded"
            message="The backend reported no assets for this scan."
          />
        </Card>
      ) : (
        <>
          {assets.error ? (
            <Text style={[theme.typography.caption, { color: theme.colors.danger }]}>
              {assets.error}
            </Text>
          ) : null}

          <Card>
            <View style={{ gap: 14 }}>
              {assets.assets.map((asset, index) => (
                <View
                  key={asset.assetId}
                  style={
                    index > 0
                      ? { borderTopWidth: 1, borderTopColor: theme.colors.border, paddingTop: 14 }
                      : undefined
                  }
                >
                  <ScanAssetRow asset={asset} contentConfirmed={false} />
                </View>
              ))}
            </View>
          </Card>

          <Text style={[theme.typography.micro, { color: theme.colors.textMuted }]}>
            {`Showing ${formatNumber(assets.assets.length)} of ${formatNumber(assets.total)} files`}
          </Text>

          {assets.hasMore ? (
            <AppButton
              label="Load more files"
              icon="chevron-down"
              variant="secondary"
              fullWidth
              loading={assets.loadingMore}
              disabled={assets.loadingMore}
              onPress={assets.loadMore}
            />
          ) : null}
        </>
      )}

      <Card>
        <Pressable
          onPress={() =>
            router.push({
              pathname: '/duplicates',
              params: { scanId: String(scanId) },
            })
          }
          accessibilityRole="button"
          accessibilityLabel={`Open duplicates for scan ${scanId}`}
          style={styles.linkRow}
        >
          <View style={styles.linkText}>
            <Text style={[theme.typography.bodyStrong, { color: theme.colors.text }]}>
              View duplicates for this scan
            </Text>
            <Text
              style={[theme.typography.caption, { color: theme.colors.textMuted, marginTop: 2 }]}
            >
              Exact byte-identical groups recorded by the backend
            </Text>
          </View>
          <MaterialCommunityIcons name="chevron-right" size={20} color={theme.colors.accent} />
        </Pressable>
      </Card>

      <Text style={[theme.typography.micro, { color: theme.colors.textMuted }]}>
        This screen is read-only. It never uploads, deletes, cancels or finalizes
        anything, and it never shows device file paths.
      </Text>
    </Screen>
  );
}

function Timestamp({ label, value }: { label: string; value: string }) {
  const theme = useTheme();

  return (
    <View style={styles.timestamp}>
      <Text style={[theme.typography.micro, { color: theme.colors.textMuted }]}>
        {label.toUpperCase()}
      </Text>
      <Text style={[theme.typography.caption, { color: theme.colors.text, marginTop: 4 }]}>
        {value}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  icon: {
    width: 42,
    height: 42,
    alignItems: 'center',
    justifyContent: 'center',
  },
  text: {
    flex: 1,
  },
  timestamps: {
    flexDirection: 'row',
    marginTop: 16,
    paddingTop: 14,
    borderTopWidth: 1,
  },
  timestamp: {
    flex: 1,
  },
  linkRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  linkText: {
    flex: 1,
  },
});
