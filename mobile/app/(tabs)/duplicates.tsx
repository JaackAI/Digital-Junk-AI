import React, { useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';

import { Card } from '@/components/Card';
import { EmptyState } from '@/components/EmptyState';
import { SampleDataBanner } from '@/components/SampleDataBanner';
import { Screen } from '@/components/Screen';
import { SectionHeader } from '@/components/SectionHeader';
import { StatCard, StatGrid } from '@/components/StatCard';
import { Tag } from '@/components/Tag';
import { formatBytes, formatNumber } from '@/constants/format';
import { useDashboardData } from '@/hooks/useDashboardData';
import { useSettings } from '@/hooks/useSettings';
import { useTheme } from '@/hooks/useTheme';

type Filter = 'all' | 'exact' | 'near';

export default function DuplicatesScreen() {
  const theme = useTheme();
  const { settings } = useSettings();
  const { data, isSampleData } = useDashboardData(settings.backendEnabled, settings.backendUrl);
  const [filter, setFilter] = useState<Filter>('all');
  const [expanded, setExpanded] = useState<number | null>(data.duplicateGroups[0]?.id ?? null);

  const exactTotal = useMemo(
    () =>
      data.duplicateGroups.reduce((sum, group) => sum + group.duplicateSizeBytes, 0),
    [data.duplicateGroups]
  );

  const nearTotal = useMemo(
    () =>
      data.nearDuplicateGroups.reduce((sum, group) => sum + group.duplicateSizeBytes, 0),
    [data.nearDuplicateGroups]
  );

  const filters: { key: Filter; label: string }[] = [
    { key: 'all', label: 'All' },
    { key: 'exact', label: 'Exact' },
    { key: 'near', label: 'Near' },
  ];

  return (
    <Screen testID="duplicates-screen">
      <SectionHeader
        title="Duplicate Finder"
        subtitle="Exact copies and visually similar files"
      />

      {isSampleData ? <SampleDataBanner /> : null}

      <StatGrid>
        <StatCard
          label="Exact groups"
          value={formatNumber(data.duplicateGroups.length)}
          caption={`${formatBytes(exactTotal)} duplicated`}
          accent
        />
        <StatCard
          label="Near groups"
          value={formatNumber(data.nearDuplicateGroups.length)}
          caption={`${formatBytes(nearTotal)} visually similar`}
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

          {data.duplicateGroups.length === 0 ? (
            <Card>
              <EmptyState
                icon="check-circle-outline"
                title="No exact duplicates"
                message="Nothing in the current index matched byte for byte."
              />
            </Card>
          ) : (
            data.duplicateGroups.map((group) => {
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
                        Group #{group.id} · {group.fileCount} files
                      </Text>
                      <Text
                        style={[
                          theme.typography.caption,
                          { color: theme.colors.textMuted, marginTop: 2 },
                        ]}
                      >
                        {formatBytes(group.totalSizeBytes)} · {formatBytes(group.duplicateSizeBytes)} recoverable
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
                              {file.filePath}
                            </Text>
                            <Text
                              style={[
                                theme.typography.micro,
                                { color: theme.colors.textMuted, marginTop: 2 },
                              ]}
                            >
                              {formatBytes(file.sizeBytes)} · {file.modifiedAt.slice(0, 10)}
                            </Text>
                          </View>
                          <Tag label="KEEP" tone="neutral" />
                        </View>
                      ))}

                      <Text
                        style={[
                          theme.typography.micro,
                          { color: theme.colors.textMuted, marginTop: 4 },
                        ]}
                      >
                        Review and remove files manually — this app never deletes anything on its own.
                      </Text>
                    </View>
                  ) : null}
                </Card>
              );
            })
          )}
        </>
      ) : null}

      {filter !== 'exact' ? (
        <>
          <SectionHeader title="Near duplicates" subtitle="Perceptually similar images" />

          {data.nearDuplicateGroups.map((group) => (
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
                    {group.fileCount} files · threshold {group.threshold} · hash {group.representativeHash}
                  </Text>
                </View>
                <View style={styles.nearRight}>
                  <Text style={[theme.typography.bodyStrong, { color: theme.colors.accent }]}>
                    {formatBytes(group.duplicateSizeBytes)}
                  </Text>
                  <Text style={[theme.typography.micro, { color: theme.colors.textMuted }]}>
                    RECOVERABLE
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
});
