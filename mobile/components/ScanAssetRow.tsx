import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';

import { Tag, type TagTone } from '@/components/Tag';
import { formatBytes } from '@/constants/format';
import { useTheme } from '@/hooks/useTheme';
import type { MobileAsset, MobileUploadState } from '@/services/api/types';

interface UploadAppearance {
  label: string;
  tone: TagTone;
  /** Honest content summary derived from the server's upload state. */
  content: string;
}

/**
 * The server's upload state is the only source of truth for content handling.
 * `extracted` is reported only when the backend itself recorded extracted text;
 * this component never infers extraction from a filename or extension and never
 * mentions OCR.
 */
const APPEARANCE: Record<MobileUploadState, UploadAppearance> = {
  metadata_only: {
    label: 'METADATA ONLY',
    tone: 'neutral',
    content: 'Content not uploaded — metadata only.',
  },
  uploaded: {
    label: 'UPLOADED',
    tone: 'warning',
    content: 'Uploaded — no extracted text is on record.',
  },
  extracted: {
    label: 'EXTRACTED',
    tone: 'success',
    content: 'Content available — extracted by the backend.',
  },
  failed: {
    label: 'FAILED',
    tone: 'danger',
    content: 'Upload failed — content is not available.',
  },
};

const UNKNOWN_APPEARANCE: UploadAppearance = {
  label: 'UNKNOWN',
  tone: 'neutral',
  content: 'Content status not reported by the backend.',
};

export interface ScanAssetRowProps {
  asset: MobileAsset;
}

/**
 * Read-only summary of one scan asset. Renders server fields only: the label,
 * size, hash and upload state. The mobile asset projection carries no device or
 * server paths, and none are displayed.
 */
export function ScanAssetRow({ asset }: ScanAssetRowProps) {
  const theme = useTheme();
  const appearance = APPEARANCE[asset.uploadState] ?? UNKNOWN_APPEARANCE;

  const hash =
    typeof asset.sha256 === 'string' && asset.sha256.length >= 12
      ? ` · sha256 ${asset.sha256.slice(0, 12)}…`
      : '';

  return (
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
          name="file-outline"
          size={18}
          color={theme.colors.textSecondary}
        />
      </View>

      <View style={styles.body}>
        <View style={styles.titleRow}>
          <Text
            style={[theme.typography.bodyStrong, { color: theme.colors.text, flex: 1 }]}
            numberOfLines={1}
          >
            {asset.label}
          </Text>
          <Tag label={appearance.label} tone={appearance.tone} />
        </View>

        <Text
          style={[theme.typography.micro, { color: theme.colors.textMuted, marginTop: 4 }]}
          numberOfLines={1}
        >
          {`${formatBytes(asset.sizeBytes)}${hash}`}
        </Text>

        <Text
          style={[theme.typography.caption, { color: theme.colors.textMuted, marginTop: 4 }]}
          numberOfLines={2}
        >
          {appearance.content}
        </Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 12,
  },
  icon: {
    width: 38,
    height: 38,
    alignItems: 'center',
    justifyContent: 'center',
  },
  body: {
    flex: 1,
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
});
