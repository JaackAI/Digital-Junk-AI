import React, { useMemo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';

import { AppButton } from '@/components/AppButton';
import { BarChart } from '@/components/charts/BarChart';
import { Card } from '@/components/Card';
import { DonutChart } from '@/components/charts/DonutChart';
import { EmptyState } from '@/components/EmptyState';
import { LineChart } from '@/components/charts/LineChart';
import { SampleDataBanner } from '@/components/SampleDataBanner';
import { Screen } from '@/components/Screen';
import { SectionHeader } from '@/components/SectionHeader';
import { StatCard, StatGrid } from '@/components/StatCard';
import { formatApiTimestamp, formatBytes, formatNumber } from '@/constants/format';
import { useCapabilities } from '@/hooks/useCapabilities';
import { useMobileScans } from '@/hooks/useMobileScans';
import { useTheme } from '@/hooks/useTheme';
import {
  sampleNearDuplicateGroups,
  sampleStorageByCategory,
  sampleStorageByExtension,
  sampleStorageSummary,
  sampleStorageTrend,
} from '@/services/sampleData';

const CATEGORY_COLORS = ['#2DD4BF', '#60A5FA', '#A78BFA', '#FBBF24', '#34D399', '#64748B'];

function UnavailableNote({ message }: { message: string }) {
  const theme = useTheme();

  return (
    <View style={styles.noticeRow}>
      <MaterialCommunityIcons
        name="information-outline"
        size={18}
        color={theme.colors.textMuted}
      />
      <Text
        style={[
          theme.typography.caption,
          { color: theme.colors.textSecondary, flex: 1, marginLeft: 8 },
        ]}
      >
        {message}
      </Text>
    </View>
  );
}

function MetricRow({ label, value }: { label: string; value: string }) {
  const theme = useTheme();

  return (
    <View style={styles.metricRow}>
      <Text style={[theme.typography.caption, { color: theme.colors.textMuted }]}>
        {label}
      </Text>
      <Text style={[theme.typography.bodyStrong, { color: theme.colors.text }]}>
        {value}
      </Text>
    </View>
  );
}

export default function AnalyticsScreen() {
  const theme = useTheme();
  const mobile = useMobileScans(20);
  const capabilities = useCapabilities();

  const isSampleMode = mobile.hydrated && !mobile.enabled;
  const latest = mobile.scans[0] ?? null;

  const categorySegments = useMemo(
    () =>
      sampleStorageByCategory.map((entry, index) => ({
        label: entry.category,
        value: entry.sizeBytes,
        color: CATEGORY_COLORS[index % CATEGORY_COLORS.length],
      })),
    []
  );

  const topExtensions = useMemo(() => sampleStorageByExtension.slice(0, 6), []);
  const sampleNearTotal = useMemo(
    () => sampleNearDuplicateGroups.reduce((sum, group) => sum + group.duplicateSizeBytes, 0),
    []
  );

  const nearAvailability = (() => {
    if (capabilities.loading) {
      return 'Checking near-duplicate availability…';
    }
    if (capabilities.error) {
      return 'Near-duplicate availability could not be verified.';
    }
    if (!capabilities.capabilities) {
      return 'Near-duplicate availability is not reported.';
    }
    if (capabilities.capabilities.mobile.nearDuplicates.available) {
      return 'Near-duplicate detection is available, but no near-duplicate counts are exposed for mobile scans yet.';
    }
    const reason = capabilities.capabilities.mobile.nearDuplicates.reason;
    return reason
      ? `Not available: ${reason.replace(/_/g, ' ')}.`
      : 'Not available for mobile scans.';
  })();

  if (!mobile.hydrated) {
    return (
      <Screen testID="analytics-screen">
        <SectionHeader title="Storage Analytics" subtitle="How your storage is distributed" />
        <Card>
          <EmptyState
            icon="timer-sand"
            title="Loading"
            message="Resolving the backend connection."
          />
        </Card>
      </Screen>
    );
  }

  if (isSampleMode) {
    return (
      <Screen testID="analytics-screen">
        <SectionHeader title="Storage Analytics" subtitle="How your storage is distributed" />

        <SampleDataBanner />

        <StatGrid>
          <StatCard
            label="Total size"
            value={formatBytes(sampleStorageSummary.totalSizeBytes)}
            caption={`${formatNumber(sampleStorageSummary.totalFiles)} files`}
            accent
          />
          <StatCard
            label="File types"
            value={formatNumber(sampleStorageSummary.fileTypes)}
            caption="distinct extensions"
          />
        </StatGrid>

        <Card title="By category" subtitle="Share of sample storage">
          <DonutChart
            segments={categorySegments}
            centerValue={formatBytes(sampleStorageSummary.totalSizeBytes)}
            centerLabel="total"
          />
        </Card>

        <Card title="Top file types" subtitle="Sample size on disk">
          <BarChart
            data={topExtensions.map((item) => ({
              label: item.extension,
              value: item.sizeBytes,
            }))}
          />
        </Card>

        <Card title="Storage growth" subtitle="Sample trend — not real history">
          <LineChart data={sampleStorageTrend} unit="GB" />
        </Card>

        <Card title="Waste summary">
          <View style={styles.wasteRow}>
            <View style={styles.wasteItem}>
              <Text style={[theme.typography.micro, { color: theme.colors.textMuted }]}>
                EXACT DUPLICATES
              </Text>
              <Text
                style={[theme.typography.heading, { color: theme.colors.text, marginTop: 6 }]}
              >
                {formatBytes(sampleStorageSummary.recoverableBytes)}
              </Text>
            </View>
            <View style={[styles.wasteDivider, { backgroundColor: theme.colors.border }]} />
            <View style={styles.wasteItem}>
              <Text style={[theme.typography.micro, { color: theme.colors.textMuted }]}>
                NEAR DUPLICATES
              </Text>
              <Text
                style={[theme.typography.heading, { color: theme.colors.text, marginTop: 6 }]}
              >
                {formatBytes(sampleNearTotal)}
              </Text>
            </View>
          </View>

          <Text
            style={[theme.typography.caption, { color: theme.colors.textMuted, marginTop: 16 }]}
          >
            Recovery is a manual action — Digital Junk AI reports waste, it never removes files
            automatically.
          </Text>
        </Card>
      </Screen>
    );
  }

  return (
    <Screen testID="analytics-screen">
      <SectionHeader
        title="Mobile Analytics"
        subtitle="Derived only from mobile scan records"
      />

      {mobile.loading && mobile.scans.length === 0 ? (
        <Card>
          <EmptyState
            icon="timer-sand"
            title="Loading mobile scans"
            message="Fetching scan records from the configured backend."
          />
        </Card>
      ) : mobile.error && mobile.scans.length === 0 ? (
        <Card>
          <EmptyState
            icon="alert-circle-outline"
            title="Could not load mobile scans"
            message={mobile.error}
            action={
              <AppButton
                label="Retry"
                icon="refresh"
                variant="secondary"
                onPress={mobile.refresh}
              />
            }
          />
        </Card>
      ) : latest === null ? (
        <Card>
          <EmptyState
            icon="cellphone-link"
            title="No mobile scans yet"
            message="Analytics appear after the backend has recorded a mobile scan. This stage does not create scans."
          />
        </Card>
      ) : (
        <>
          {mobile.error ? (
            <Text style={[theme.typography.caption, { color: theme.colors.danger }]}>
              {mobile.error}
            </Text>
          ) : null}

          <StatGrid>
            <StatCard
              label="Latest scan size"
              value={formatBytes(latest.totalSizeBytes)}
              caption={`${formatNumber(latest.filesIngested)} files ingested`}
              accent
            />
            <StatCard
              label="Failed"
              value={formatNumber(latest.filesFailed)}
              caption={`of ${formatNumber(latest.filesFound)} found`}
            />
          </StatGrid>

          <Card
            title={`Scan #${latest.scanId}`}
            subtitle={`${latest.deviceLabel ?? latest.platform} · ${formatApiTimestamp(
              latest.completedAt ?? latest.createdAt
            )}`}
          >
            <MetricRow label="Files found" value={formatNumber(latest.filesFound)} />
            <MetricRow label="Files ingested" value={formatNumber(latest.filesIngested)} />
            <MetricRow label="Files failed" value={formatNumber(latest.filesFailed)} />
            <MetricRow
              label="Exact duplicate groups"
              value={formatNumber(latest.duplicateGroupCount)}
            />
            <MetricRow
              label="Duplicated size"
              value={formatBytes(latest.duplicateSizeBytes)}
            />
            <MetricRow label="Near duplicates" value={nearAvailability} />
          </Card>

          <Card title="By category" subtitle="Not available for mobile scans">
            <UnavailableNote message="The backend does not return storage categories for mobile metadata. Category charts are shown only in sample mode." />
          </Card>

          <Card title="Top file types" subtitle="Not available for mobile scans">
            <UnavailableNote message="File-type aggregates for mobile assets are not implemented in this stage, so no chart is shown rather than guessing." />
          </Card>

          <Card title="Storage growth" subtitle="Not derived from backend data">
            <UnavailableNote message="The backend stores individual mobile scan records, not a time series. Growth is not inferred from a single scan." />
          </Card>

          <Card title="Waste summary">
            <View style={styles.wasteRow}>
              <View style={styles.wasteItem}>
                <Text style={[theme.typography.micro, { color: theme.colors.textMuted }]}>
                  EXACT DUPLICATES
                </Text>
                <Text
                  style={[theme.typography.heading, { color: theme.colors.text, marginTop: 6 }]}
                >
                  {formatBytes(latest.duplicateSizeBytes)}
                </Text>
              </View>
              <View style={[styles.wasteDivider, { backgroundColor: theme.colors.border }]} />
              <View style={styles.wasteItem}>
                <Text style={[theme.typography.micro, { color: theme.colors.textMuted }]}>
                  NEAR DUPLICATES
                </Text>
                <Text
                  style={[
                    theme.typography.caption,
                    { color: theme.colors.textSecondary, marginTop: 8 },
                  ]}
                >
                  {nearAvailability}
                </Text>
              </View>
            </View>

            <Text
              style={[theme.typography.caption, { color: theme.colors.textMuted, marginTop: 16 }]}
            >
              Recovery is a manual action — Digital Junk AI reports waste, it never removes files
              automatically.
            </Text>
          </Card>
        </>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  wasteRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  wasteItem: {
    flex: 1,
  },
  wasteDivider: {
    width: 1,
    height: 38,
    marginHorizontal: 16,
  },
  noticeRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
  },
  metricRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    paddingVertical: 8,
  },
});
