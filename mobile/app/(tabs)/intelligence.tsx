import React, { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';
import { MaterialCommunityIcons } from '@expo/vector-icons';

import { AppButton } from '@/components/AppButton';
import { Card } from '@/components/Card';
import { EmptyState } from '@/components/EmptyState';
import { Screen } from '@/components/Screen';
import { SectionHeader } from '@/components/SectionHeader';
import { StatCard, StatGrid } from '@/components/StatCard';
import { Tag } from '@/components/Tag';
import { useSettings } from '@/hooks/useSettings';
import { useTheme } from '@/hooks/useTheme';

const PIPELINE_STAGES = [
  {
    id: 'extraction',
    label: 'Content extraction',
    description: 'Reads text from PDF, DOCX, XLSX and image files.',
    icon: 'file-document-outline' as const,
    backend: 'app/content/content_extractor.py',
  },
  {
    id: 'hashing',
    label: 'Hashing',
    description: 'Content hashes identify exact duplicates.',
    icon: 'tag-multiple-outline' as const,
    backend: 'app/duplicates/hash_detector.py',
  },
  {
    id: 'perceptual',
    label: 'Perceptual hashing',
    description: 'Image fingerprints find visually similar files.',
    icon: 'image-multiple-outline' as const,
    backend: 'app/duplicates/perceptual_hash_detector.py',
  },
  {
    id: 'categorisation',
    label: 'Auto-categorisation',
    description: 'Files are grouped into storage categories.',
    icon: 'shape-outline' as const,
    backend: 'app/database/database.py',
  },
];

export default function IntelligenceScreen() {
  const theme = useTheme();
  const { settings } = useSettings();
  const [selectedStage, setSelectedStage] = useState<string | null>(null);

  const backendReady = settings.backendEnabled && settings.backendUrl.trim().length > 0;

  return (
    <Screen testID="intelligence-screen">
      <SectionHeader
        title="AI File Intelligence"
        subtitle="What the analyser can already do — and what is not connected yet"
      />

      <Card>
        <View style={styles.noticeRow}>
          <MaterialCommunityIcons name="lightbulb" size={20} color={theme.colors.accent} />
          <Text style={[theme.typography.body, { color: theme.colors.textSecondary, flex: 1, marginLeft: 10 }]}>
            No AI inference service is connected. Everything below is an analysis capability that
            already exists in the Python backend, not a generated answer.
          </Text>
        </View>
      </Card>

      <StatGrid>
        <StatCard label="Indexed files" value="—" caption="requires backend" />
        <StatCard label="Analysed files" value="—" caption="requires backend" accent />
      </StatGrid>

      <SectionHeader title="Analysis pipeline" subtitle="Tap a stage for implementation detail" />

      <Card padded={false}>
        {PIPELINE_STAGES.map((stage, index) => {
          const isOpen = selectedStage === stage.id;
          return (
            <Pressable
              key={stage.id}
              onPress={() => setSelectedStage(isOpen ? null : stage.id)}
              accessibilityRole="button"
              accessibilityLabel={stage.label}
              style={[
                styles.stageRow,
                {
                  borderBottomWidth: index === PIPELINE_STAGES.length - 1 ? 0 : 1,
                  borderBottomColor: theme.colors.border,
                  padding: theme.spacing.md,
                },
              ]}
            >
              <View style={styles.stageHeader}>
                <View
                  style={[
                    styles.stageIcon,
                    {
                      backgroundColor: theme.colors.accentSoft,
                      borderRadius: theme.radius.md,
                    },
                  ]}
                >
                  <MaterialCommunityIcons name={stage.icon} size={18} color={theme.colors.accent} />
                </View>

                <View style={styles.stageText}>
                  <Text style={[theme.typography.bodyStrong, { color: theme.colors.text }]}>
                    {stage.label}
                  </Text>
                  <Text
                    style={[
                      theme.typography.caption,
                      { color: theme.colors.textMuted, marginTop: 2 },
                    ]}
                  >
                    {stage.description}
                  </Text>
                </View>

                <MaterialCommunityIcons
                  name={isOpen ? 'chevron-up' : 'chevron-down'}
                  size={20}
                  color={theme.colors.textMuted}
                />
              </View>

              {isOpen ? (
                <View style={styles.stageDetail}>
                  <Tag label={stage.backend} tone="neutral" />
                  <Text
                    style={[
                      theme.typography.caption,
                      { color: theme.colors.textSecondary, marginTop: 8 },
                    ]}
                  >
                    {backendReady
                      ? 'The configured backend exposes this capability.'
                      : 'Runs inside the Python backend. Enable the backend connection in Settings to query it from the app.'}
                  </Text>
                </View>
              ) : null}
            </Pressable>
          );
        })}
      </Card>

      <Card>
        <EmptyState
          icon="robot-off-outline"
          title="No generated insights yet"
          message="Digital Junk AI does not fabricate classifications or advice. Insights appear here once a real analysis service is connected to the backend."
        />

        {!backendReady ? (
          <AppButton
            label="Open settings"
            icon="cog-outline"
            variant="secondary"
            fullWidth
            onPress={() => router.push('/settings')}
          />
        ) : null}
      </Card>
    </Screen>
  );
}

const styles = StyleSheet.create({
  noticeRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
  },
  stageRow: {},
  stageHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  stageIcon: {
    width: 38,
    height: 38,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stageText: {
    flex: 1,
  },
  stageDetail: {
    paddingLeft: 50,
    paddingTop: 10,
  },
});
