import React, { useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { MaterialCommunityIcons } from '@expo/vector-icons';

import { AppButton } from '@/components/AppButton';
import { Card } from '@/components/Card';
import { EmptyState } from '@/components/EmptyState';
import { MobileScanStatusTag } from '@/components/MobileScanStatusTag';
import { SampleDataBanner } from '@/components/SampleDataBanner';
import { Screen } from '@/components/Screen';
import { SectionHeader } from '@/components/SectionHeader';
import { StatCard, StatGrid } from '@/components/StatCard';
import { Tag } from '@/components/Tag';
import { formatApiTimestamp, formatBytes, formatNumber } from '@/constants/format';
import { useCapabilities } from '@/hooks/useCapabilities';
import { useMobileDuplicates } from '@/hooks/useMobileDuplicates';
import { useMobileScanDetail } from '@/hooks/useMobileScanDetail';
import { useMobileScans } from '@/hooks/useMobileScans';
import { useTheme } from '@/hooks/useTheme';
import {
  sampleDuplicateGroups,
  sampleNearDuplicateGroups,
} from '@/services/sampleData';
import type { CapabilitiesResponse } from '@/services/api/types';

type Filter = 'all' | 'exact' | 'near';

function nearDuplicateMessage(
  capabilities: CapabilitiesResponse | null,
  loading: boolean,
  error: string | null
): string {
  if (loading) {
    return 'Checking near-duplicate availability with the backend…';
  }
  if (error) {
    return 'Near-duplicate availability could not be verified.';
  }
  if (!capabilities) {
    return 'Near-duplicate availability is not reported by the backend.';
  }
  if (capabilities.mobile.nearDuplicates.available) {
    return 'The backend reports near-duplicate detection as available, but group readout is not implemented in this stage.';
  }
  const reason = capabilities.mobile.nearDuplicates.reason;
  return reason
    ? `Near duplicates are unavailable: ${reason.replace(/_/g, ' ')}.`
    : 'Near duplicates are unavailable.';
}

export default function DuplicatesScreen() {
  const theme = useTheme();
  const params = useLocalSearchParams<{ scanId?: string }>();
  const routeScanId = params.scanId ? Number(params.scanId) : null;
  const requestedScanId = Number.isFinite(routeScanId) ? routeScanId : null;

  const scansState = useMobileScans(50);

  // The URL parameter is the single source of truth for the selected scan.
  // Without one, the newest mobile scan is selected.
  const routeSelectionIsUsable =
    requestedScanId !== null &&
    (scansState.loading ||
      scansState.scans.some((scan) => scan.scanId === requestedScanId));
  const selectedScanId =
    (routeSelectionIsUsable ? requestedScanId : null) ??
    scansState.scans[0]?.scanId ??
    null;

  const detail = useMobileScanDetail(selectedScanId);
  const duplicates = useMobileDuplicates(selectedScanId, {
    limit: 20,
    includeAssets: true,
  });
  const capabilities = useCapabilities();

  const [filter, setFilter] = useState<Filter>('all');
  const [sampleExpanded, setSampleExpanded] = useState<number | null>(
    sampleDuplicateGroups[0]?.id ?? null
  );
  const [expanded, setExpanded] = useState<number | null>(null);

  const sampleExactTotal = useMemo(
    () => sampleDuplicateGroups.reduce((sum, group) => sum + group.duplicateSizeBytes, 0),
    []
  );

  const sampleNearTotal = useMemo(
    () => sampleNearDuplicateGroups.reduce((sum, group) => sum + group.duplicateSizeBytes, 0),
    []
  );

  const isSampleMode = scansState.hydrated && !scansState.enabled;
  const initialLoading = !scansState.hydrated;
  const selectedScan =
    detail.scan ??
    scansState.scans.find((scan) => scan.scanId === selectedScanId) ??
    null;

  const filters: { key: Filter; label: string }[] = [
    { key: 'all', label: 'All' },
    { key: 'exact', label: 'Exact' },
    { key: 'near', label: 'Near' },
  ];

  if (initialLoading) {
    return (
      <Screen testID="duplicates-screen">
        <SectionHeader title="Duplicate Finder" subtitle="Exact copies in mobile scans" />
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
      <Screen testID="duplicates-screen">
        <SectionHeader
          title="Duplicate Finder"
          subtitle="Exact copies and visually similar files"
        />

        <SampleDataBanner />

        <StatGrid>
          <StatCard
            label="Exact groups"
            value={formatNumber(sampleDuplicateGroups.length)}
            caption={`${formatBytes(sampleExactTotal)} duplicated`}
            accent
          />
          <StatCard
            label="Near groups"
            value={formatNumber(sampleNearDuplicateGroups.length)}
            caption={`${formatBytes(sampleNearTotal)} visually similar`}
          />
        </StatGrid>

        <View style={styles.filterRow}>
          {filters.map((option) => {
            const selected = filter === option.key;
            return (
              <Pressable
                key={option.key}
                onPress={() => setFilter(option.key)}
                accessibilityRole="tab"
                accessibilityState={{ selected }}
                style={[
                  styles.filterChip,
                  {
                    backgroundColor: selected ? theme.colors.accentSoft : theme.colors.surface,
                    borderColor: selected ? theme.colors.accentStrong : theme.colors.border,
                    borderRadius: theme.radius.pill,
                  },
                ]}
              >
                <Text
                  style={[
                    theme.typography.caption,
                    { color: selected ? theme.colors.accent : theme.colors.textSecondary },
                  ]}
                >
                  {option.label}
                </Text>
              </Pressable>
            );
          })}
        </View>

        {filter !== 'near' ? (
          <>
            <SectionHeader title="Exact duplicates" subtitle="Identical file content" />
            {sampleDuplicateGroups.map((group) => {
              const isOpen = sampleExpanded === group.id;
              return (
                <Card key={group.id} padded={false}>
                  <Pressable
                    onPress={() => setSampleExpanded(isOpen ? null : group.id)}
                    accessibilityRole="button"
                    accessibilityLabel={`Sample duplicate group ${group.id}`}
                    style={[styles.groupHeader, { padding: theme.spacing.md }]}
                  >
                    <View
                      style={[
                        styles.groupIcon,
                        {
                          backgroundColor: theme.colors.accentSoft,
                          borderRadius: theme.radius.md,
                        },
                      ]}
                    >
                      <MaterialCommunityIcons
                        name="file-multiple-outline"
                        size={18}
                        color={theme.colors.accent}
                      />
                    </View>
                    <View style={styles.groupText}>
                      <Text style={[theme.typography.bodyStrong, { color: theme.colors.text }]}>
                        Group #{group.id} · {group.fileCount} files
                      </Text>
                      <Text
                        style={[
                          theme.typography.caption,
                          { color: theme.colors.textMuted, marginTop: 2 },
                        ]}
                      >
                        {formatBytes(group.totalSizeBytes)} ·{' '}
                        {formatBytes(group.duplicateSizeBytes)} duplicated
                      </Text>
                    </View>
                    <MaterialCommunityIcons
                      name={isOpen ? 'chevron-up' : 'chevron-down'}
                      size={20}
                      color={theme.colors.textMuted}
                    />
                  </Pressable>
                  {isOpen ? (
                    <View
                      style={[
                        styles.fileList,
                        {
                          borderTopColor: theme.colors.border,
                          borderTopWidth: 1,
                          padding: theme.spacing.md,
                          gap: 10,
                        },
                      ]}
                    >
                      {group.files.map((file) => (
                        <View key={file.id} style={styles.fileRow}>
                          <MaterialCommunityIcons
                            name="file-outline"
                            size={16}
                            color={theme.colors.textMuted}
                          />
                          <View style={styles.fileText}>
                            <Text
                              style={[theme.typography.caption, { color: theme.colors.text }]}
                              numberOfLines={1}
                            >
                              {file.fileName}
                            </Text>
                            <Text
                              style={[
                                theme.typography.micro,
                                { color: theme.colors.textMuted, marginTop: 2 },
                              ]}
                            >
                              {formatBytes(file.sizeBytes)}
                            </Text>
                          </View>
                        </View>
                      ))}
                      <Text
                        style={[
                          theme.typography.micro,
                          { color: theme.colors.textMuted, marginTop: 4 },
                        ]}
                      >
                        Sample data — labels only. This app never deletes files.
                      </Text>
                    </View>
                  ) : null}
                </Card>
              );
            })}
          </>
        ) : null}

        {filter !== 'exact' ? (
          <>
            <SectionHeader
              title="Near duplicates"
              subtitle="Sample perceptual clusters"
            />
            {sampleNearDuplicateGroups.map((group) => (
              <Card key={group.groupId}>
                <View style={styles.nearRow}>
                  <View style={styles.nearText}>
                    <Text style={[theme.typography.bodyStrong, { color: theme.colors.text }]}>
                      Cluster #{group.groupId}
                    </Text>
                    <Text
                      style={[
                        theme.typography.caption,
                        { color: theme.colors.textMuted, marginTop: 4 },
                      ]}
                    >
                      {group.fileCount} files · threshold {group.threshold} · hash{' '}
                      {group.representativeHash}
                    </Text>
                  </View>
                  <View style={styles.nearRight}>
                    <Text style={[theme.typography.bodyStrong, { color: theme.colors.accent }]}>
                      {formatBytes(group.duplicateSizeBytes)}
                    </Text>
                    <Text style={[theme.typography.micro, { color: theme.colors.textMuted }]}>
                      SAMPLE
                    </Text>
                  </View>
                </View>
              </Card>
            ))}
          </>
        ) : null}
      </Screen>
    );
  }

  return (
    <Screen testID="duplicates-screen">
      <SectionHeader
        title="Duplicate Finder"
        subtitle="Exact duplicates from mobile scans"
      />

      {scansState.loading ? (
        <Card>
          <EmptyState
            icon="timer-sand"
            title="Loading mobile scans"
            message="Fetching scan records from the configured backend."
          />
        </Card>
      ) : scansState.error ? (
        <Card>
          <EmptyState
            icon="alert-circle-outline"
            title="Could not load mobile scans"
            message={scansState.error}
            action={
              <AppButton
                label="Retry"
                icon="refresh"
                variant="secondary"
                onPress={scansState.refresh}
              />
            }
          />
        </Card>
      ) : scansState.scans.length === 0 ? (
        <Card>
          <EmptyState
            icon="cellphone-link"
            title="No mobile scans yet"
            message="Scan records recorded by the backend will appear here. This stage does not create scans."
          />
        </Card>
      ) : (
        <>
          <SectionHeader title="Select a scan" subtitle="Duplicates are per mobile scan" />

          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.selector}
          >
            {scansState.scans.map((scan) => {
              const selected = scan.scanId === selectedScanId;
              return (
                <Pressable
                  key={scan.scanId}
                  onPress={() => router.setParams({ scanId: String(scan.scanId) })}
                  accessibilityRole="button"
                  accessibilityState={{ selected }}
                  style={[
                    styles.scanChip,
                    {
                      backgroundColor: selected
                        ? theme.colors.accentSoft
                        : theme.colors.surface,
                      borderColor: selected
                        ? theme.colors.accentStrong
                        : theme.colors.border,
                      borderRadius: theme.radius.md,
                    },
                  ]}
                >
                  <Text
                    style={[
                      theme.typography.caption,
                      { color: selected ? theme.colors.accent : theme.colors.text },
                    ]}
                  >
                    {`Scan #${scan.scanId}`}
                  </Text>
                  <Text
                    style={[
                      theme.typography.micro,
                      { color: theme.colors.textMuted, marginTop: 2 },
                    ]}
                  >
                    {scan.platform}
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>

          {selectedScan ? (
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
                    {`Scan #${selectedScan.scanId}`}
                  </Text>
                  <Text
                    style={[
                      theme.typography.caption,
                      { color: theme.colors.textMuted, marginTop: 2 },
                    ]}
                  >
                    {`${selectedScan.deviceLabel ?? selectedScan.platform} · ${formatApiTimestamp(
                      selectedScan.completedAt ?? selectedScan.createdAt
                    )}`}
                  </Text>
                </View>
                <MobileScanStatusTag status={selectedScan.status} />
              </View>
              <Text
                style={[
                  theme.typography.caption,
                  { color: theme.colors.textSecondary, marginTop: 12 },
                ]}
              >
                {`${formatNumber(selectedScan.filesIngested)} ingested · ${formatBytes(
                  selectedScan.totalSizeBytes
                )} · ${formatNumber(selectedScan.duplicateGroupCount)} duplicate groups`}
              </Text>
              {detail.error ? (
                <Text
                  style={[
                    theme.typography.caption,
                    { color: theme.colors.danger, marginTop: 8 },
                  ]}
                >
                  {detail.error}
                </Text>
              ) : null}
            </Card>
          ) : null}

          <StatGrid>
            <StatCard
              label="Exact groups"
              value={formatNumber(duplicates.total)}
              caption={`in scan #${selectedScanId ?? '—'}`}
              accent
            />
            <StatCard
              label="Reported duplicated"
              value={
                selectedScan ? formatBytes(selectedScan.duplicateSizeBytes) : '—'
              }
              caption="from the scan record"
            />
          </StatGrid>

          <SectionHeader title="Exact duplicates" subtitle="Identical content hashes" />

          {duplicates.loading ? (
            <Card>
              <EmptyState
                icon="timer-sand"
                title="Loading duplicates"
                message="Fetching duplicate groups for the selected scan."
              />
            </Card>
          ) : duplicates.error && duplicates.groups.length === 0 ? (
            <Card>
              <EmptyState
                icon="alert-circle-outline"
                title="Could not load duplicates"
                message={duplicates.error}
                action={
                  <AppButton
                    label="Retry"
                    icon="refresh"
                    variant="secondary"
                    onPress={duplicates.refresh}
                  />
                }
              />
            </Card>
          ) : duplicates.groups.length === 0 ? (
            <Card>
              <EmptyState
                icon="check-circle-outline"
                title="No exact duplicates"
                message="The backend reported no byte-identical groups for this scan."
              />
            </Card>
          ) : (
            <>
              {duplicates.error ? (
                <Text style={[theme.typography.caption, { color: theme.colors.danger }]}>
                  {duplicates.error}
                </Text>
              ) : null}

              {duplicates.groups.map((group) => {
                const isOpen = expanded === group.id;
                return (
                  <Card key={group.id} padded={false}>
                    <Pressable
                      onPress={() => setExpanded(isOpen ? null : group.id)}
                      accessibilityRole="button"
                      accessibilityLabel={`Duplicate group ${group.id}`}
                      style={[styles.groupHeader, { padding: theme.spacing.md }]}
                    >
                      <View
                        style={[
                          styles.groupIcon,
                          {
                            backgroundColor: theme.colors.accentSoft,
                            borderRadius: theme.radius.md,
                          },
                        ]}
                      >
                        <MaterialCommunityIcons
                          name="file-multiple-outline"
                          size={18}
                          color={theme.colors.accent}
                        />
                      </View>

                      <View style={styles.groupText}>
                        <Text style={[theme.typography.bodyStrong, { color: theme.colors.text }]}>
                          {`Group #${group.id} · ${group.fileCount} files`}
                        </Text>
                        <Text
                          style={[
                            theme.typography.caption,
                            { color: theme.colors.textMuted, marginTop: 2 },
                          ]}
                        >
                          {`${formatBytes(group.totalSizeBytes)} · ${formatBytes(
                            group.duplicateSizeBytes
                          )} duplicated`}
                        </Text>
                      </View>

                      <MaterialCommunityIcons
                        name={isOpen ? 'chevron-up' : 'chevron-down'}
                        size={20}
                        color={theme.colors.textMuted}
                      />
                    </Pressable>

                    {isOpen ? (
                      <View
                        style={[
                          styles.fileList,
                          {
                            borderTopColor: theme.colors.border,
                            borderTopWidth: 1,
                            padding: theme.spacing.md,
                            gap: 10,
                          },
                        ]}
                      >
                        {group.assets.length === 0 ? (
                          <Text
                            style={[
                              theme.typography.caption,
                              { color: theme.colors.textMuted },
                            ]}
                          >
                            Asset labels were not included in this response.
                          </Text>
                        ) : (
                          group.assets.map((asset) => (
                            <View key={asset.assetId} style={styles.fileRow}>
                              <MaterialCommunityIcons
                                name="file-outline"
                                size={16}
                                color={theme.colors.textMuted}
                              />
                              <View style={styles.fileText}>
                                <Text
                                  style={[
                                    theme.typography.caption,
                                    { color: theme.colors.text },
                                  ]}
                                  numberOfLines={1}
                                >
                                  {asset.label}
                                </Text>
                                <Text
                                  style={[
                                    theme.typography.micro,
                                    { color: theme.colors.textMuted, marginTop: 2 },
                                  ]}
                                  numberOfLines={1}
                                >
                                  {`${formatBytes(asset.sizeBytes)} · sha256 ${asset.sha256.slice(0, 12)}…`}
                                </Text>
                              </View>
                            </View>
                          ))
                        )}

                        <Text
                          style={[
                            theme.typography.micro,
                            { color: theme.colors.textMuted, marginTop: 4 },
                          ]}
                        >
                          Hash {group.fileHash.slice(0, 16)}… · review and remove files manually —
                          this app never deletes anything on its own.
                        </Text>
                      </View>
                    ) : null}
                  </Card>
                );
              })}

              {duplicates.hasMore ? (
                <AppButton
                  label="Load more groups"
                  icon="chevron-down"
                  variant="secondary"
                  fullWidth
                  loading={duplicates.loadingMore}
                  disabled={duplicates.loadingMore}
                  onPress={duplicates.loadMore}
                />
              ) : null}
            </>
          )}

          <SectionHeader title="Near duplicates" subtitle="Reported by the backend" />
          <Card>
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
                {nearDuplicateMessage(
                  capabilities.capabilities,
                  capabilities.loading,
                  capabilities.error
                )}
              </Text>
            </View>
            <Tag
              label={
                capabilities.capabilities?.mobile.nearDuplicates.available
                  ? 'NEAR DATA NOT SHOWN'
                  : 'NO NEAR-DUPLICATE DATA'
              }
              tone={
                capabilities.capabilities?.mobile.nearDuplicates.available
                  ? 'warning'
                  : 'neutral'
              }
              style={{ marginTop: 12 }}
            />
          </Card>
        </>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  filterRow: {
    flexDirection: 'row',
    gap: 8,
  },
  filterChip: {
    borderWidth: 1,
    paddingHorizontal: 16,
    paddingVertical: 8,
  },
  selector: {
    flexDirection: 'row',
    gap: 8,
    paddingRight: 8,
  },
  scanChip: {
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 10,
    minWidth: 96,
  },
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
  groupHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  groupIcon: {
    width: 38,
    height: 38,
    alignItems: 'center',
    justifyContent: 'center',
  },
  groupText: {
    flex: 1,
  },
  fileList: {
    width: '100%',
  },
  fileRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  fileText: {
    flex: 1,
  },
  nearRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  nearText: {
    flex: 1,
  },
  nearRight: {
    alignItems: 'flex-end',
  },
  noticeRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
  },
});
