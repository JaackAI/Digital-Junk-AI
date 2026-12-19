import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';
import { MaterialCommunityIcons } from '@expo/vector-icons';

import { Card } from '@/components/Card';
import { EmptyState } from '@/components/EmptyState';
import { SampleDataBanner } from '@/components/SampleDataBanner';
import { Screen } from '@/components/Screen';
import { StatCard, StatGrid } from '@/components/StatCard';
import { Tag } from '@/components/Tag';
import { TopBar } from '@/components/TopBar';
import { formatBytes, formatNumber, formatRelativeTime } from '@/constants/format';
import { useDashboardData } from '@/hooks/useDashboardData';
import { useSettings } from '@/hooks/useSettings';
import { useTheme } from '@/hooks/useTheme';

export default function HistoryScreen() {
  const theme = useTheme();
  const { settings } = useSettings();
  const { data, isSampleData } = useDashboardData(settings.backendEnabled, settings.backendUrl);

  const totalProcessed = data.scanHistory.reduce((sum, scan) => sum + scan.filesProcessed, 0);
  const totalFailed = data.scanHistory.reduce((sum, scan) => sum + scan.filesFailed, 0);

  return (
    <Screen testID="history-screen">
      <TopBar
        title="Scan History"
        subtitle="Every indexed directory"
        showBack
        onBack={() => router.back()}
      />

      {isSampleData ? <SampleDataBanner /> : null}

      <StatGrid>
        <StatCard
          label="Scans"
          value={formatNumber(data.scanHistory.length)}
          caption="recorded runs"
          accent
        />
        <StatCard
          label="Files processed"
          value={formatNumber(totalProcessed)}
          caption={`${formatNumber(totalFailed)} failed`}
        />
      </StatGrid>

      {data.scanHistory.length === 0 ? (
        <Card>
          <EmptyState
            icon="history"
            title="No scans yet"
            message="Run your first scan from the Scanner tab to build a history."
          />
        </Card>
      ) : (
        data.scanHistory.map((scan) => (
          <Card key={scan.id}>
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
                <MaterialCommunityIcons name="folder-outline" size={20} color={theme.colors.textSecondary} />
              </View>

              <View style={styles.text}>
                <Text style={[theme.typography.bodyStrong, { color: theme.colors.text }]} numberOfLines={1}>
                  {scan.directoryPath}
                </Text>
                <Text style={[theme.typography.caption, { color: theme.colors.textMuted, marginTop: 3 }]}>
                  {formatRelativeTime(scan.startedAt)} · {formatBytes(scan.totalSizeBytes)}
                </Text>
              </View>

              <Tag
                label={scan.status.toUpperCase()}
                tone={scan.status === 'completed' ? 'success' : scan.status === 'failed' ? 'danger' : 'warning'}
              />
            </View>

            <View style={[styles.metrics, { borderTopColor: theme.colors.border }]}>
              <Metric label="Found" value={formatNumber(scan.filesFound)} />
              <Metric label="Processed" value={formatNumber(scan.filesProcessed)} />
              <Metric label="Failed" value={formatNumber(scan.filesFailed)} />
            </View>
          </Card>
        ))
      )}
    </Screen>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  const theme = useTheme();

  return (
    <View style={styles.metric}>
      <Text style={[theme.typography.micro, { color: theme.colors.textMuted }]}>{label.toUpperCase()}</Text>
      <Text style={[theme.typography.bodyStrong, { color: theme.colors.text, marginTop: 4 }]}>{value}</Text>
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
});
