import React, { useMemo } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { BarChart } from '@/components/charts/BarChart';
import { Card } from '@/components/Card';
import { DonutChart } from '@/components/charts/DonutChart';
import { LineChart } from '@/components/charts/LineChart';
import { SampleDataBanner } from '@/components/SampleDataBanner';
import { Screen } from '@/components/Screen';
import { SectionHeader } from '@/components/SectionHeader';
import { StatCard, StatGrid } from '@/components/StatCard';
import { formatBytes, formatNumber } from '@/constants/format';
import { useDashboardData } from '@/hooks/useDashboardData';
import { useSettings } from '@/hooks/useSettings';
import { useTheme } from '@/hooks/useTheme';

const CATEGORY_COLORS = ['#2DD4BF', '#60A5FA', '#A78BFA', '#FBBF24', '#34D399', '#64748B'];

export default function AnalyticsScreen() {
  const theme = useTheme();
  const { settings } = useSettings();
  const { data, isSampleData } = useDashboardData(settings.backendEnabled, settings.backendUrl);

  const summary = data.storageSummary;

  const categorySegments = useMemo(
    () =>
      data.storageByCategory.map((entry, index) => ({
        label: entry.category,
        value: entry.sizeBytes,
        color: CATEGORY_COLORS[index % CATEGORY_COLORS.length],
      })),
    [data.storageByCategory]
  );

  const topExtensions = useMemo(() => data.storageByExtension.slice(0, 6), [data.storageByExtension]);

  return (
    <Screen testID="analytics-screen">
      <SectionHeader title="Storage Analytics" subtitle="How your storage is distributed" />

      {isSampleData ? <SampleDataBanner /> : null}

      <StatGrid>
        <StatCard
          label="Total size"
          value={formatBytes(summary.totalSizeBytes)}
          caption={`${formatNumber(summary.totalFiles)} files indexed`}
          accent
        />
        <StatCard
          label="File types"
          value={formatNumber(summary.fileTypes)}
          caption="distinct extensions"
        />
      </StatGrid>

      <Card title="By category" subtitle="Share of indexed storage">
        <DonutChart
          segments={categorySegments}
          centerValue={formatBytes(summary.totalSizeBytes)}
          centerLabel="total"
        />
      </Card>

      <Card title="Top file types" subtitle="By size on disk">
        <BarChart data={topExtensions.map((item) => ({ label: item.extension, value: item.sizeBytes }))} />
      </Card>

      <Card title="Storage growth" subtitle="Indexed size over the last six months">
        <LineChart data={data.storageTrend} unit="GB" />
      </Card>

      <Card title="Waste summary">
        <View style={styles.wasteRow}>
          <View style={styles.wasteItem}>
            <Text style={[theme.typography.micro, { color: theme.colors.textMuted }]}>
              EXACT DUPLICATES
            </Text>
            <Text style={[theme.typography.heading, { color: theme.colors.text, marginTop: 6 }]}>
              {formatBytes(summary.recoverableBytes)}
            </Text>
          </View>
          <View
            style={[
              styles.wasteDivider,
              { backgroundColor: theme.colors.border },
            ]}
          />
          <View style={styles.wasteItem}>
            <Text style={[theme.typography.micro, { color: theme.colors.textMuted }]}>
              NEAR DUPLICATES
            </Text>
            <Text style={[theme.typography.heading, { color: theme.colors.text, marginTop: 6 }]}>
              {formatBytes(
                data.nearDuplicateGroups.reduce((sum, group) => sum + group.duplicateSizeBytes, 0)
              )}
            </Text>
          </View>
        </View>

        <Text
          style={[
            theme.typography.caption,
            { color: theme.colors.textMuted, marginTop: 16 },
          ]}
        >
          Recovery is a manual action — Digital Junk AI reports waste, it never removes files
          automatically.
        </Text>
      </Card>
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
});
