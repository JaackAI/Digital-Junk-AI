import React, { useMemo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { MaterialCommunityIcons } from '@expo/vector-icons';

import { AppButton } from '@/components/AppButton';
import { Card } from '@/components/Card';
import { DonutChart } from '@/components/charts/DonutChart';
import { EmptyState } from '@/components/EmptyState';
import { MobileScanStatusTag } from '@/components/MobileScanStatusTag';
import { SampleDataBanner } from '@/components/SampleDataBanner';
import { Screen } from '@/components/Screen';
import { SectionHeader } from '@/components/SectionHeader';
import { StatCard, StatGrid } from '@/components/StatCard';
import { Tag } from '@/components/Tag';
import { TopBar } from '@/components/TopBar';
import { formatApiTimestamp, formatBytes, formatNumber } from '@/constants/format';
import { useMobileScans } from '@/hooks/useMobileScans';
import { useTheme } from '@/hooks/useTheme';
import {
  sampleScanHistory,
  sampleStorageByCategory,
  sampleStorageSummary,
} from '@/services/sampleData';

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
  const mobile = useMobileScans(20);

  const isSampleMode = mobile.hydrated && !mobile.enabled;
  const latest = mobile.scans[0] ?? null;
  const recentMobile = mobile.scans.slice(0, 3);

  const sampleDonutSegments = useMemo(
    () =>
      sampleStorageByCategory.map((entry, index) => ({
        label: entry.category,
        value: entry.sizeBytes,
        color: CATEGORY_COLORS[index % CATEGORY_COLORS.length],
      })),
    []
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

      {!mobile.hydrated ? (
        <Card>
          <EmptyState
            icon="timer-sand"
            title="Loading"
            message="Resolving the backend connection."
          />
        </Card>
      ) : isSampleMode ? (
        <>
          <SampleDataBanner />

          <Card>
            <View style={styles.heroRow}>
              <View style={styles.heroText}>
                <Text style={[theme.typography.micro, { color: theme.colors.accent }]}>
                  TOTAL STORAGE INDEXED · SAMPLE
                </Text>
                <Text
                  style={[theme.typography.display, { color: theme.colors.text, marginTop: 6 }]}
                >
                  {formatBytes(sampleStorageSummary.totalSizeBytes)}
                </Text>
                <Text
                  style={[theme.typography.caption, { color: theme.colors.textMuted, marginTop: 4 }]}
                >
                  {formatNumber(sampleStorageSummary.totalFiles)} files ·{' '}
                  {sampleStorageSummary.fileTypes} file types
                </Text>
              </View>

              <View style={styles.heroBadge}>
                <MaterialCommunityIcons
                  name="chart-donut"
                  size={22}
                  color={theme.colors.accent}
                />
              </View>
            </View>

            <View style={[styles.divider, { backgroundColor: theme.colors.border }]} />

            <DonutChart
              segments={sampleDonutSegments}
              centerValue={formatBytes(sampleStorageSummary.recoverableBytes)}
              centerLabel="recoverable"
            />
          </Card>

          <SectionHeader title="Overview" subtitle="What the sample index found" />

          <StatGrid>
            <StatCard
              label="Files indexed"
              value={formatNumber(sampleStorageSummary.totalFiles)}
              caption="sample values"
            />
            <StatCard
              label="Duplicate groups"
              value={formatNumber(sampleStorageSummary.duplicateGroups)}
              caption={`${formatNumber(sampleStorageSummary.duplicateFiles)} files`}
              accent
            />
            <StatCard
              label="Near duplicates"
              value={formatNumber(sampleStorageSummary.nearDuplicateGroups)}
              caption={`${formatNumber(sampleStorageSummary.nearDuplicateFiles)} files`}
            />
            <StatCard
              label="Recoverable"
              value={formatBytes(sampleStorageSummary.recoverableBytes)}
              caption="sample values"
            />
          </StatGrid>
        </>
      ) : (
        <>
          {mobile.error ? (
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
              <MaterialCommunityIcons
                name="alert-circle-outline"
                size={16}
                color={theme.colors.danger}
              />
              <Text
                style={[
                  theme.typography.caption,
                  { color: theme.colors.danger, flex: 1, marginLeft: 8 },
                ]}
              >
                {mobile.error}
              </Text>
              <AppButton
                label="Retry"
                variant="ghost"
                size="sm"
                onPress={mobile.refresh}
              />
            </View>
          ) : null}

          <Card>
            <SourceHeader />

            <View style={[styles.divider, { backgroundColor: theme.colors.border }]} />

            <View style={styles.heroRow}>
              <View style={styles.heroText}>
                <Text style={[theme.typography.micro, { color: theme.colors.accent }]}>
                  LATEST MOBILE SCAN
                </Text>
                <Text
                  style={[theme.typography.display, { color: theme.colors.text, marginTop: 6 }]}
                >
                  {latest ? formatBytes(latest.totalSizeBytes) : '—'}
                </Text>
                <Text
                  style={[theme.typography.caption, { color: theme.colors.textMuted, marginTop: 4 }]}
                >
                  {latest
                    ? `${formatNumber(latest.filesIngested)} files ingested · ${formatNumber(
                        latest.filesFailed
                      )} failed`
                    : mobile.loading
                      ? 'Loading the latest mobile scan…'
                      : 'No mobile scans recorded by the backend yet.'}
                </Text>
                {latest ? (
                  <Text
                    style={[
                      theme.typography.micro,
                      { color: theme.colors.textMuted, marginTop: 6 },
                    ]}
                  >
                    {`${formatApiTimestamp(latest.completedAt ?? latest.createdAt)} · ${
                      latest.deviceLabel ?? latest.platform
                    }`}
                  </Text>
                ) : null}
              </View>

              <View style={styles.heroBadge}>
                <MaterialCommunityIcons
                  name="cellphone-link"
                  size={22}
                  color={theme.colors.accent}
                />
              </View>
            </View>

            <Text
              style={[theme.typography.caption, { color: theme.colors.textMuted, marginTop: 12 }]}
            >
              User-selected files only — this is not a device-wide storage total.
            </Text>
          </Card>

          <SectionHeader title="Overview" subtitle="Counters from the latest mobile scan" />

          <StatGrid>
            <StatCard
              label="Files found"
              value={latest ? formatNumber(latest.filesFound) : '—'}
              caption="metadata reported"
            />
            <StatCard
              label="Ingested"
              value={latest ? formatNumber(latest.filesIngested) : '—'}
              caption="stored by the backend"
              accent
            />
            <StatCard
              label="Failed"
              value={latest ? formatNumber(latest.filesFailed) : '—'}
              caption="rejected or errored"
            />
            <StatCard
              label="Duplicate groups"
              value={latest ? formatNumber(latest.duplicateGroupCount) : '—'}
              caption={
                latest ? `${formatBytes(latest.duplicateSizeBytes)} duplicated` : 'no scan yet'
              }
            />
          </StatGrid>

        </>
      )}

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
            <Text
              style={[theme.typography.bodyStrong, { color: theme.colors.text, marginTop: 10 }]}
            >
              {action.label}
            </Text>
            <Text
              style={[theme.typography.caption, { color: theme.colors.textMuted, marginTop: 2 }]}
            >
              {action.caption}
            </Text>
          </Pressable>
        ))}
      </View>

      {!isSampleMode && mobile.hydrated ? (
        <>
          <SectionHeader
            title="Recent mobile scans"
            subtitle="Mobile records only — desktop scans are not shown here"
            action={
              <Pressable onPress={() => router.push('/history')} accessibilityRole="button">
                <Text style={[theme.typography.caption, { color: theme.colors.accent }]}>
                  View all
                </Text>
              </Pressable>
            }
          />

          <Card padded={false}>
            {mobile.loading && recentMobile.length === 0 ? (
              <View style={[styles.scanRow, { padding: theme.spacing.md }]}>
                <Text style={[theme.typography.caption, { color: theme.colors.textMuted }]}>
                  Loading mobile scans…
                </Text>
              </View>
            ) : recentMobile.length === 0 ? (
              <EmptyState
                icon="cellphone-link"
                title="No mobile scans yet"
                message="Mobile scans recorded by the backend will appear here."
              />
            ) : (
              recentMobile.map((scan, index) => (
                <View
                  key={scan.scanId}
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
                    <MaterialCommunityIcons
                      name="cellphone-link"
                      size={18}
                      color={theme.colors.textSecondary}
                    />
                  </View>

                  <View style={styles.scanText}>
                    <Text
                      style={[theme.typography.bodyStrong, { color: theme.colors.text }]}
                      numberOfLines={1}
                    >
                      {`Scan #${scan.scanId} · ${scan.platform}`}
                    </Text>
                    <Text
                      style={[
                        theme.typography.caption,
                        { color: theme.colors.textMuted, marginTop: 2 },
                      ]}
                    >
                      {`${formatNumber(scan.filesIngested)} files · ${formatBytes(
                        scan.totalSizeBytes
                      )} · ${formatApiTimestamp(scan.completedAt ?? scan.createdAt)}`}
                    </Text>
                  </View>

                  <MobileScanStatusTag status={scan.status} />
                </View>
              ))
            )}
          </Card>
        </>
      ) : null}

      {isSampleMode ? (
        <>
          <SectionHeader title="Recent scans" subtitle="Sample records" />
          <Card padded={false}>
            {sampleScanHistory.slice(0, 3).map((scan, index) => (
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
                  <MaterialCommunityIcons
                    name="folder-outline"
                    size={18}
                    color={theme.colors.textSecondary}
                  />
                </View>

                <View style={styles.scanText}>
                  <Text
                    style={[theme.typography.bodyStrong, { color: theme.colors.text }]}
                    numberOfLines={1}
                  >
                    {scan.directoryPath}
                  </Text>
                  <Text
                    style={[
                      theme.typography.caption,
                      { color: theme.colors.textMuted, marginTop: 2 },
                    ]}
                  >
                    {formatNumber(scan.filesProcessed)} files · {formatBytes(scan.totalSizeBytes)}
                  </Text>
                </View>

                <Tag
                  label={scan.status.toUpperCase()}
                  tone={
                    scan.status === 'completed'
                      ? 'success'
                      : scan.status === 'failed'
                        ? 'danger'
                        : 'warning'
                  }
                />
              </View>
            ))}
          </Card>
        </>
      ) : null}
    </Screen>
  );
}

function SourceHeader() {
  const theme = useTheme();
  return (
    <View style={styles.sourceRow}>
      <Tag label="MOBILE SCAN DATA" tone="accent" />
      <Text style={[theme.typography.micro, { color: theme.colors.textMuted }]}>
        /api/mobile/scans
      </Text>
    </View>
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
  sourceRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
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
