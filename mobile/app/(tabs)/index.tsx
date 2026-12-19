import React, { useMemo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { MaterialCommunityIcons } from '@expo/vector-icons';

import { Card } from '@/components/Card';
import { DonutChart } from '@/components/charts/DonutChart';
import { Screen } from '@/components/Screen';
import { SampleDataBanner } from '@/components/SampleDataBanner';
import { SectionHeader } from '@/components/SectionHeader';
import { StatCard, StatGrid } from '@/components/StatCard';
import { Tag } from '@/components/Tag';
import { TopBar } from '@/components/TopBar';
import { formatBytes, formatNumber } from '@/constants/format';
import { useDashboardData } from '@/hooks/useDashboardData';
import { useSettings } from '@/hooks/useSettings';
import { useTheme } from '@/hooks/useTheme';

const CATEGORY_COLORS = [
  '#2DD4BF',
  '#60A5FA',
  '#A78BFA',
  '#FBBF24',
  '#34D399',
  '#64748B',
];

export default function HomeScreen() {
  const theme = useTheme();
  const router = useRouter();
  const { settings } = useSettings();
  const { data, isSampleData, error } = useDashboardData(
    settings.backendEnabled,
    settings.backendUrl
  );

  const summary = data.storageSummary;

  const donutSegments = useMemo(
    () =>
      data.storageByCategory.map((entry, index) => ({
        label: entry.category,
        value: entry.sizeBytes,
        color: CATEGORY_COLORS[index % CATEGORY_COLORS.length],
      })),
    [data.storageByCategory]
  );

  const quickActions = [
    {
      label: 'Run a scan',
      caption: 'Index a directory',
      icon: 'radar' as const,
      onPress: () => router.push('/scanner'),
    },
    {
      label: 'Find duplicates',
      caption: 'Exact & near matches',
      icon: 'layers-triple' as const,
      onPress: () => router.push('/duplicates'),
    },
    {
      label: 'File intelligence',
      caption: 'Content analysis',
      icon: 'lightbulb' as const,
      onPress: () => router.push('/intelligence'),
    },
    {
      label: 'Scan history',
      caption: 'Past runs',
      icon: 'history' as const,
      onPress: () => router.push('/history'),
    },
  ];

  return (
    <Screen scroll testID="home-screen">
      <TopBar
        title="Digital Junk AI"
        subtitle="Your AI-powered digital decluttering assistant."
        actions={[
          {
            icon: 'history',
            accessibilityLabel: 'Scan history',
            onPress: () => router.push('/history'),
          },
          {
            icon: 'cog-outline',
            accessibilityLabel: 'Settings',
            onPress: () => router.push('/settings'),
          },
        ]}
      />

      {isSampleData ? <SampleDataBanner /> : null}

      {error ? (
        <View
          style={[
            styles.errorBox,
            {
              backgroundColor: theme.colors.dangerSoft,
              borderColor: theme.colors.danger,
              borderRadius: theme.radius.md,
              padding: theme.spacing.sm,
            },
          ]}
        >
          <MaterialCommunityIcons name="alert-circle-outline" size={16} color={theme.colors.danger} />
          <Text style={[theme.typography.caption, { color: theme.colors.danger, flex: 1, marginLeft: 8 }]}>
            {error}
          </Text>
        </View>
      ) : null}

      <Card>
        <View style={styles.heroRow}>
          <View style={styles.heroText}>
            <Text style={[theme.typography.micro, { color: theme.colors.accent }]}>
              TOTAL STORAGE INDEXED
            </Text>
            <Text style={[theme.typography.display, { color: theme.colors.text, marginTop: 6 }]}>
              {formatBytes(summary.totalSizeBytes)}
            </Text>
            <Text style={[theme.typography.caption, { color: theme.colors.textMuted, marginTop: 4 }]}>
              {formatNumber(summary.totalFiles)} files · {summary.fileTypes} file types
            </Text>
          </View>

          <View style={styles.heroBadge}>
            <MaterialCommunityIcons name="chart-donut" size={22} color={theme.colors.accent} />
          </View>
        </View>

        <View style={[styles.divider, { backgroundColor: theme.colors.border }]} />

        <DonutChart
          segments={donutSegments}
          centerValue={formatBytes(summary.recoverableBytes)}
          centerLabel="recoverable"
        />
      </Card>

      <SectionHeader title="Overview" subtitle="What the last index found" />

      <StatGrid>
        <StatCard
          label="Files indexed"
          value={formatNumber(summary.totalFiles)}
          caption="across all indexed directories"
        />
        <StatCard
          label="Duplicate groups"
          value={formatNumber(summary.duplicateGroups)}
          caption={`${formatNumber(summary.duplicateFiles)} duplicate files`}
          accent
        />
        <StatCard
          label="Near duplicates"
          value={formatNumber(summary.nearDuplicateGroups)}
          caption={`${formatNumber(summary.nearDuplicateFiles)} visually similar files`}
        />
        <StatCard
          label="Recoverable"
          value={formatBytes(summary.recoverableBytes)}
          caption="storage held by duplicates"
        />
      </StatGrid>

      <SectionHeader title="Quick actions" />

      <View style={styles.actionGrid}>
        {quickActions.map((action) => (
          <Pressable
            key={action.label}
            onPress={action.onPress}
            accessibilityRole="button"
            accessibilityLabel={action.label}
            style={({ pressed }) => [
              styles.action,
              {
                backgroundColor: theme.colors.surface,
                borderColor: theme.colors.border,
                borderRadius: theme.radius.lg,
                opacity: pressed ? 0.8 : 1,
              },
            ]}
          >
            <View
              style={[
                styles.actionIcon,
                {
                  backgroundColor: theme.colors.accentSoft,
                  borderRadius: theme.radius.md,
                },
              ]}
            >
              <MaterialCommunityIcons name={action.icon} size={20} color={theme.colors.accent} />
            </View>
            <Text style={[theme.typography.bodyStrong, { color: theme.colors.text, marginTop: 10 }]}>
              {action.label}
            </Text>
            <Text style={[theme.typography.caption, { color: theme.colors.textMuted, marginTop: 2 }]}>
              {action.caption}
            </Text>
          </Pressable>
        ))}
      </View>

      <SectionHeader
        title="Recent scans"
        action={
          <Pressable onPress={() => router.push('/history')} accessibilityRole="button">
            <Text style={[theme.typography.caption, { color: theme.colors.accent }]}>View all</Text>
          </Pressable>
        }
      />

      <Card padded={false}>
        {data.scanHistory.slice(0, 3).map((scan, index) => (
          <View
            key={scan.id}
            style={[
              styles.scanRow,
              {
                borderTopWidth: index === 0 ? 0 : 1,
                borderTopColor: theme.colors.border,
                padding: theme.spacing.md,
              },
            ]}
          >
            <View
              style={[
                styles.scanIcon,
                {
                  backgroundColor: theme.colors.surfaceMuted,
                  borderRadius: theme.radius.md,
                },
              ]}
            >
              <MaterialCommunityIcons name="folder-outline" size={18} color={theme.colors.textSecondary} />
            </View>

            <View style={styles.scanText}>
              <Text style={[theme.typography.bodyStrong, { color: theme.colors.text }]} numberOfLines={1}>
                {scan.directoryPath}
              </Text>
              <Text style={[theme.typography.caption, { color: theme.colors.textMuted, marginTop: 2 }]}>
                {formatNumber(scan.filesProcessed)} files · {formatBytes(scan.totalSizeBytes)}
              </Text>
            </View>

            <Tag
              label={scan.status.toUpperCase()}
              tone={scan.status === 'completed' ? 'success' : scan.status === 'failed' ? 'danger' : 'warning'}
            />
          </View>
        ))}
      </Card>
    </Screen>
  );
}

const styles = StyleSheet.create({
  heroRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
  },
  heroText: {
    flex: 1,
  },
  heroBadge: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 14,
    backgroundColor: 'rgba(45, 212, 191, 0.12)',
  },
  divider: {
    height: 1,
    marginVertical: 18,
  },
  actionGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 12,
  },
  action: {
    width: '47.8%',
    borderWidth: 1,
    padding: 16,
  },
  actionIcon: {
    width: 38,
    height: 38,
    alignItems: 'center',
    justifyContent: 'center',
  },
  scanRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  scanIcon: {
    width: 38,
    height: 38,
    alignItems: 'center',
    justifyContent: 'center',
  },
  scanText: {
    flex: 1,
  },
  errorBox: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
  },
});
