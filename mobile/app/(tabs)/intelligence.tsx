import React, { useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';
import { MaterialCommunityIcons } from '@expo/vector-icons';

import { AppButton } from '@/components/AppButton';
import { Card } from '@/components/Card';
import { EmptyState } from '@/components/EmptyState';
import { Screen } from '@/components/Screen';
import { SectionHeader } from '@/components/SectionHeader';
import { Tag, type TagTone } from '@/components/Tag';
import { useBackendHealth } from '@/hooks/useBackendHealth';
import { useCapabilities } from '@/hooks/useCapabilities';
import { useTheme } from '@/hooks/useTheme';

interface CapabilityRow {
  id: string;
  label: string;
  description: string;
  icon: React.ComponentProps<typeof MaterialCommunityIcons>['name'];
  available: boolean;
  statusLabel: string;
  tone: TagTone;
  detail: string;
}

function humanizeReason(reason: string | null): string {
  if (!reason) {
    return 'No reason was provided by the backend.';
  }
  const known: Record<string, string> = {
    requires_compatible_perceptual_hashes:
      'Requires perceptual hashes from a compatible generator, which mobile ingestion does not produce.',
  };
  return known[reason] ?? reason.replace(/_/g, ' ');
}

export default function IntelligenceScreen() {
  const theme = useTheme();
  const capabilities = useCapabilities();
  const health = useBackendHealth();
  const [selected, setSelected] = useState<string | null>(null);

  const rows = useMemo<CapabilityRow[]>(() => {
    const caps = capabilities.capabilities;
    if (!caps) {
      return [];
    }

    const formats = [
      caps.textExtractionFormats.txt ? 'TXT' : null,
      caps.textExtractionFormats.csv ? 'CSV' : null,
      caps.textExtractionFormats.pdfSelectableText ? 'PDF (selectable text)' : null,
      caps.textExtractionFormats.docx ? 'DOCX' : null,
      caps.textExtractionFormats.xlsx ? 'XLSX' : null,
    ].filter((value): value is string => value !== null);

    const nearReason = caps.mobile.nearDuplicates.reason;

    return [
      {
        id: 'text-extraction',
        label: 'Text extraction',
        description: 'Pulls text from supported document formats.',
        icon: 'file-document-outline',
        available: caps.textExtraction,
        statusLabel: caps.textExtraction ? 'AVAILABLE' : 'UNAVAILABLE',
        tone: caps.textExtraction ? 'success' : 'neutral',
        detail:
          formats.length > 0
            ? `Formats: ${formats.join(', ')}.`
            : 'The backend reports no text-extraction formats.',
      },
      {
        id: 'pdf-ocr',
        label: 'PDF OCR fallback',
        description: 'Recognises text in scanned PDFs using OCR.',
        icon: 'scanner',
        available: caps.pdfOcrFallback,
        statusLabel: caps.pdfOcrFallback ? 'AVAILABLE' : 'UNAVAILABLE',
        tone: caps.pdfOcrFallback ? 'success' : 'neutral',
        detail: caps.pdfOcrFallback
          ? 'The backend reports OCR fallback for PDFs.'
          : 'The backend reports no OCR fallback. Scanned PDFs are not recognised.',
      },
      {
        id: 'desktop-near-duplicates',
        label: 'Desktop near-duplicate support',
        description: 'Perceptual matching for the desktop analyser.',
        icon: 'image-multiple-outline',
        available: caps.nearDuplicates,
        statusLabel: caps.nearDuplicates ? 'AVAILABLE' : 'UNAVAILABLE',
        tone: caps.nearDuplicates ? 'success' : 'neutral',
        detail: `${caps.nearDuplicateProfile.algorithm} via ${
          caps.nearDuplicateProfile.library
        } ${caps.nearDuplicateProfile.version} · ${
          caps.nearDuplicateProfile.bitLength
        }-bit ${caps.nearDuplicateProfile.hashFormat} hash · ${
          caps.nearDuplicateProfile.distanceMetric
        } distance · threshold ${caps.fixedNearDuplicateThreshold}.`,
      },
      {
        id: 'mobile-perceptual',
        label: 'Mobile perceptual-hash generation',
        description: 'Whether device ingestion produces perceptual hashes.',
        icon: 'fingerprint',
        available: caps.mobile.perceptualHashGeneration,
        statusLabel: caps.mobile.perceptualHashGeneration ? 'AVAILABLE' : 'UNAVAILABLE',
        tone: caps.mobile.perceptualHashGeneration ? 'success' : 'neutral',
        detail: caps.mobile.perceptualHashGeneration
          ? 'Mobile ingestion generates perceptual hashes.'
          : 'Mobile ingestion reports metadata and content hashes only; no perceptual hashes are generated.',
      },
      {
        id: 'mobile-near-duplicates',
        label: 'Mobile near-duplicate availability',
        description: 'Visually similar detection for mobile scans.',
        icon: 'image-search-outline',
        available: caps.mobile.nearDuplicates.available,
        statusLabel: caps.mobile.nearDuplicates.available ? 'AVAILABLE' : 'UNAVAILABLE',
        tone: caps.mobile.nearDuplicates.available ? 'success' : 'neutral',
        detail: caps.mobile.nearDuplicates.available
          ? 'The backend reports mobile near-duplicate detection as available.'
          : `${humanizeReason(nearReason)} Backend reason: ${
              nearReason ?? 'not provided'
            }.`,
      },
      {
        id: 'content-upload',
        label: 'Content upload & retention',
        description: 'Whether extracted content can be uploaded, and for how long.',
        icon: 'cloud-upload-outline',
        available: caps.mobile.contentUpload === 'explicit_opt_in',
        statusLabel: caps.mobile.contentUpload.replace(/_/g, ' ').toUpperCase(),
        tone: caps.mobile.contentUpload === 'explicit_opt_in' ? 'success' : 'neutral',
        detail: `Retention: ${caps.mobile.contentRetentionDays} days. Server verifies SHA-256 on upload: ${
          caps.mobile.serverSha256VerifiedOnUpload ? 'yes' : 'no'
        }. Device SHA-256 reported: ${
          caps.mobile.deviceSha256Reported ? 'yes' : 'no'
        }. Metadata ingestion: ${caps.mobile.metadataIngestion ? 'yes' : 'no'}.`,
      },
    ];
  }, [capabilities.capabilities]);

  return (
    <Screen testID="intelligence-screen">
      <SectionHeader
        title="AI File Intelligence"
        subtitle="Capability values reported by the backend — no generated insights"
      />

      <Card>
        <View style={styles.noticeRow}>
          <MaterialCommunityIcons name="lightbulb" size={20} color={theme.colors.accent} />
          <Text
            style={[
              theme.typography.body,
              { color: theme.colors.textSecondary, flex: 1, marginLeft: 10 },
            ]}
          >
            These values come from the authenticated /api/capabilities endpoint. No AI inference
            service is connected, and this app does not fabricate classifications or
            recommendations.
          </Text>
        </View>
      </Card>

      {!capabilities.hydrated ? (
        <Card>
          <EmptyState
            icon="timer-sand"
            title="Loading"
            message="Resolving the backend connection."
          />
        </Card>
      ) : !capabilities.enabled ? (
        <Card>
          <EmptyState
            icon="lan-disconnect"
            title="Backend not connected"
            message="Enable the backend and save a bearer token in Settings to read real capability values."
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
      ) : capabilities.loading ? (
        <Card>
          <EmptyState
            icon="timer-sand"
            title="Reading capabilities"
            message="Fetching /api/capabilities from the configured backend."
          />
        </Card>
      ) : capabilities.error ? (
        <Card>
          <EmptyState
            icon="alert-circle-outline"
            title="Could not read capabilities"
            message={capabilities.error}
            action={
              <AppButton
                label="Retry"
                icon="refresh"
                variant="secondary"
                onPress={capabilities.refresh}
              />
            }
          />
        </Card>
      ) : capabilities.capabilities === null ? (
        <Card>
          <EmptyState
            icon="file-question-outline"
            title="No capability report"
            message="The backend returned no capability report. Retry the request."
            action={
              <AppButton
                label="Retry"
                icon="refresh"
                variant="secondary"
                onPress={capabilities.refresh}
              />
            }
          />
        </Card>
      ) : (
        <>
          <View style={styles.healthRow}>
            <Tag
              label={health.health ? `API v${health.health.version}` : 'API VERSION UNKNOWN'}
              tone={health.health ? 'accent' : 'neutral'}
            />
            <Text style={[theme.typography.micro, { color: theme.colors.textMuted, flex: 1 }]}>
              {health.error
                ? health.error
                : 'Capability report loaded from the authenticated endpoint.'}
            </Text>
          </View>

          <SectionHeader
            title="Reported capabilities"
            subtitle="Tap a row for the values returned by the backend"
          />

          <Card padded={false}>
            {rows.map((row, index) => {
              const isOpen = selected === row.id;
              return (
                <Pressable
                  key={row.id}
                  onPress={() => setSelected(isOpen ? null : row.id)}
                  accessibilityRole="button"
                  accessibilityLabel={row.label}
                  style={[
                    styles.stageRow,
                    {
                      borderBottomWidth: index === rows.length - 1 ? 0 : 1,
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
                          backgroundColor: row.available
                            ? theme.colors.accentSoft
                            : theme.colors.surfaceMuted,
                          borderRadius: theme.radius.md,
                        },
                      ]}
                    >
                      <MaterialCommunityIcons
                        name={row.icon}
                        size={18}
                        color={
                          row.available ? theme.colors.accent : theme.colors.textMuted
                        }
                      />
                    </View>

                    <View style={styles.stageText}>
                      <Text style={[theme.typography.bodyStrong, { color: theme.colors.text }]}>
                        {row.label}
                      </Text>
                      <Text
                        style={[
                          theme.typography.caption,
                          { color: theme.colors.textMuted, marginTop: 2 },
                        ]}
                      >
                        {row.description}
                      </Text>
                    </View>

                    <Tag label={row.statusLabel} tone={row.tone} />
                  </View>

                  {isOpen ? (
                    <View style={styles.stageDetail}>
                      <Text
                        style={[
                          theme.typography.caption,
                          { color: theme.colors.textSecondary },
                        ]}
                      >
                        {row.detail}
                      </Text>
                    </View>
                  ) : null}
                </Pressable>
              );
            })}
          </Card>
        </>
      )}

      <Card>
        <EmptyState
          icon="robot-off-outline"
          title="No generated insights"
          message="Digital Junk AI does not fabricate classifications or advice. This screen reports only capabilities the backend actually exposes."
        />
      </Card>
    </Screen>
  );
}

const styles = StyleSheet.create({
  noticeRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
  },
  healthRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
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
