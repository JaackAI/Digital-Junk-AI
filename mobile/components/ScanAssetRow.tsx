import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';

import { Tag, type TagTone } from '@/components/Tag';
import { formatBytes } from '@/constants/format';
import { useTheme } from '@/hooks/useTheme';
import type { MobileAsset, MobileAssetContentSummary } from '@/services/api/types';

interface UploadAppearance {
  label: string;
  tone: TagTone;
  /** Honest content summary derived from the server's reported state. */
  content: string;
}

const METADATA_ONLY: UploadAppearance = {
  label: 'METADATA ONLY',
  tone: 'neutral',
  content: 'Content not uploaded — metadata only.',
};
const UPLOADED_NO_TEXT: UploadAppearance = {
  label: 'UPLOADED',
  tone: 'warning',
  content: 'Uploaded — no extracted text is on record.',
};
const UPLOADED_EXPIRED: UploadAppearance = {
  label: 'UPLOADED',
  tone: 'warning',
  content: 'Uploaded — text expired on the server.',
};
const EXTRACTED: UploadAppearance = {
  label: 'EXTRACTED',
  tone: 'success',
  content: 'Content available — extracted by the backend.',
};
const FAILED: UploadAppearance = {
  label: 'FAILED',
  tone: 'danger',
  content: 'Upload failed — content is not available.',
};
const EXTRACTION_FAILED: UploadAppearance = {
  label: 'METADATA ONLY',
  tone: 'neutral',
  content: 'Text extraction failed — the asset remains metadata only.',
};
const NOT_AVAILABLE: UploadAppearance = {
  label: 'NOT AVAILABLE',
  tone: 'neutral',
  content: 'Content is not available.',
};
const PROCESSED_UNCONFIRMED: UploadAppearance = {
  label: 'PROCESSED',
  tone: 'neutral',
  content: 'Processed by the backend — text availability is not included in this list.',
};
const UNKNOWN_APPEARANCE: UploadAppearance = {
  label: 'UNKNOWN',
  tone: 'neutral',
  content: 'Content status not reported by the backend.',
};

/** Appearance for an upload state when no content summary is available. */
function appearanceForUploadState(uploadState: MobileAsset['uploadState']): UploadAppearance {
  switch (uploadState) {
    case 'metadata_only':
      return METADATA_ONLY;
    case 'uploaded':
      return UPLOADED_NO_TEXT;
    case 'extracted':
      return EXTRACTED;
    case 'failed':
      return FAILED;
    default:
      return UNKNOWN_APPEARANCE;
  }
}

/**
 * Resolve the honest appearance for one asset.
 *
 * A server-confirmed content summary is authoritative: `EXTRACTED` is shown
 * only when the backend reports `available === true` and
 * `extractionStatus === 'success'`. `no_text` is shown as uploaded-without-text,
 * an extraction error keeps the asset metadata-only, and every other
 * unavailable/inconsistent state is never presented as extracted.
 *
 * The paginated list endpoint carries no content summary, so an `extracted`
 * upload state there cannot distinguish a text-bearing file from a `no_text`
 * one. Callers that know this pass `contentConfirmed={false}`, and an
 * unconfirmed `extracted` state is shown as a neutral "processed" status rather
 * than claiming content is available.
 */
function appearanceFor(
  asset: MobileAsset,
  content: MobileAssetContentSummary | null | undefined,
  contentConfirmed: boolean
): UploadAppearance {
  if (content) {
    if (content.available && content.extractionStatus === 'success') {
      return EXTRACTED;
    }
    if (content.extractionStatus === 'no_text') {
      return UPLOADED_NO_TEXT;
    }
    if (content.extractionStatus === 'expired') {
      return UPLOADED_EXPIRED;
    }
    if (content.extractionStatus === 'error') {
      return EXTRACTION_FAILED;
    }
    return NOT_AVAILABLE;
  }

  if (!contentConfirmed && asset.uploadState === 'extracted') {
    return PROCESSED_UNCONFIRMED;
  }

  return appearanceForUploadState(asset.uploadState);
}

export interface ScanAssetRowProps {
  asset: MobileAsset;
  /** Server-confirmed content summary, when the caller has one. */
  content?: MobileAssetContentSummary | null;
  /**
   * When false, the caller cannot confirm per-file text availability (the list
   * endpoint omits the content summary). An unconfirmed `extracted` state is
   * then shown as processed rather than "content available". Defaults to true.
   */
  contentConfirmed?: boolean;
}

/**
 * Read-only summary of one scan asset. Renders server fields only: the label,
 * size, hash and upload state. The mobile asset projection carries no device or
 * server paths, and none are displayed.
 */
export function ScanAssetRow({ asset, content, contentConfirmed = true }: ScanAssetRowProps) {
  const theme = useTheme();
  const appearance = appearanceFor(asset, content, contentConfirmed);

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
