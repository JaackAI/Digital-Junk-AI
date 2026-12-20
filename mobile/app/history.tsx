import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';
import { MaterialCommunityIcons } from '@expo/vector-icons';

import { AppButton } from '@/components/AppButton';
import { Card } from '@/components/Card';
import { EmptyState } from '@/components/EmptyState';
import { MobileScanStatusTag } from '@/components/MobileScanStatusTag';
import { Screen } from '@/components/Screen';
import { StatCard, StatGrid } from '@/components/StatCard';
import { TopBar } from '@/components/TopBar';
import { formatApiTimestamp, formatBytes, formatNumber } from '@/constants/format';
import { useMobileScans } from '@/hooks/useMobileScans';
import { useTheme } from '@/hooks/useTheme';

export default function HistoryScreen() {
  const theme = useTheme();
  const {
    scans,
    total,
    hasMore,
    loading,
    loadingMore,
    error,
    hydrated,
    enabled,
    refresh,
    loadMore,
  } = useMobileScans(20);

  const latest = scans[0] ?? null;
  const showNotConnected = hydrated && !enabled;
  const showInitialLoading = !hydrated || (enabled && loading);

  return (
    <Screen testID="history-screen">
      <TopBar
        title="Scan History"
        subtitle="Mobile scans recorded by the backend"
        showBack
        onBack={() => router.back()}
      />

      {enabled ? (
        <StatGrid>
          <StatCard
            label="Scans"
            value={formatNumber(total)}
            caption="mobile scans on the server"
            accent
          />
          <StatCard
            label="Latest ingested"
            value={latest ? formatNumber(latest.filesIngested) : '—'}
            caption={
              latest ? `${formatNumber(latest.filesFailed)} failed` : 'no scans yet'
            }
          />
        </StatGrid>
      ) : null}

      {showNotConnected ? (
        <Card>
          <EmptyState
            icon="lan-disconnect"
            title="Backend not connected"
            message="Enable the backend and save a bearer token in Settings to load mobile scan history."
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
      ) : showInitialLoading ? (
        <Card>
          <EmptyState
            icon="timer-sand"
            title="Loading mobile scans"
            message="Fetching scan records from the configured backend."
          />
        </Card>
      ) : error && scans.length === 0 ? (
        <Card>
          <EmptyState
            icon="alert-circle-outline"
            title="Could not load mobile scans"
            message={error}
            action={
              <AppButton
                label="Retry"
                icon="refresh"
                variant="secondary"
                onPress={refresh}
              />
            }
          />
        </Card>
      ) : scans.length === 0 ? (
        <Card>
          <EmptyState
            icon="cellphone-link"
            title="No mobile scans yet"
            message="Mobile scans recorded by the backend will appear here. This stage does not create scans."
          />
        </Card>
      ) : (
        <>
          {error ? (
            <Text style={[theme.typography.caption, { color: theme.colors.danger }]}>
              {error}
            </Text>
          ) : null}

          {scans.map((scan) => (
            <Card key={scan.scanId}>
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
                  <Text
                    style={[theme.typography.bodyStrong, { color: theme.colors.text }]}
                    numberOfLines={1}
                  >
                    {`Scan #${scan.scanId}`}
                  </Text>
                  <Text
                    style={[theme.typography.caption, { color: theme.colors.textMuted, marginTop: 3 }]}
                    numberOfLines={1}
                  >
                    {`${scan.deviceLabel ?? scan.platform} · ${formatApiTimestamp(
                      scan.completedAt ?? scan.createdAt
                    )} · ${formatBytes(scan.totalSizeBytes)}`}
                  </Text>
                </View>

                <MobileScanStatusTag status={scan.status} />
              </View>

              <View style={[styles.metrics, { borderTopColor: theme.colors.border }]}>
                <Metric label="Found" value={formatNumber(scan.filesFound)} />
                <Metric label="Ingested" value={formatNumber(scan.filesIngested)} />
                <Metric label="Failed" value={formatNumber(scan.filesFailed)} />
                <Metric label="Duplicate groups" value={formatNumber(scan.duplicateGroupCount)} />
              </View>

              <Pressable
                onPress={() =>
                  router.push({
                    pathname: '/scan/[scanId]',
                    params: { scanId: String(scan.scanId) },
                  })
                }
                accessibilityRole="button"
                accessibilityLabel={`Open details for scan ${scan.scanId}`}
                style={[styles.linkRow, { borderTopColor: theme.colors.border }]}
              >
                <Text style={[theme.typography.caption, { color: theme.colors.textSecondary }]}>
                  View scan details
                </Text>
                <MaterialCommunityIcons
                  name="chevron-right"
                  size={18}
                  color={theme.colors.textSecondary}
                />
              </Pressable>

              <Pressable
                onPress={() =>
                  router.push({
                    pathname: '/duplicates',
                    params: { scanId: String(scan.scanId) },
                  })
                }
                accessibilityRole="button"
                accessibilityLabel={`Open duplicates for scan ${scan.scanId}`}
                style={[styles.linkRow, { borderTopColor: theme.colors.border }]}
              >
                <Text style={[theme.typography.caption, { color: theme.colors.accent }]}>
                  View duplicates for this scan
                </Text>
                <MaterialCommunityIcons
                  name="chevron-right"
                  size={18}
                  color={theme.colors.accent}
                />
              </Pressable>
            </Card>
          ))}

          <Text style={[theme.typography.micro, { color: theme.colors.textMuted }]}>
            {`Showing ${formatNumber(scans.length)} of ${formatNumber(total)} mobile scans`}
          </Text>

          {hasMore ? (
            <AppButton
              label="Load more"
              icon="chevron-down"
              variant="secondary"
              fullWidth
              loading={loadingMore}
              disabled={loadingMore}
              onPress={loadMore}
            />
          ) : null}
        </>
      )}
    </Screen>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  const theme = useTheme();

  return (
    <View style={styles.metric}>
      <Text style={[theme.typography.micro, { color: theme.colors.textMuted }]}>
        {label.toUpperCase()}
      </Text>
      <Text style={[theme.typography.bodyStrong, { color: theme.colors.text, marginTop: 4 }]}>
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
  metrics: {
    flexDirection: 'row',
    marginTop: 16,
    paddingTop: 14,
    borderTopWidth: 1,
  },
  metric: {
    flex: 1,
  },
  linkRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 14,
    paddingTop: 12,
    borderTopWidth: 1,
  },
});
