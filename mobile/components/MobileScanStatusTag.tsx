import React from 'react';

import { Tag, type TagTone } from '@/components/Tag';
import type { MobileScanStatus } from '@/services/api/types';

interface StatusAppearance {
  label: string;
  tone: TagTone;
}

/**
 * Mobile scan statuses are not the desktop vocabulary. `unknown` is reported
 * as unknown and is never styled or labelled as a successful completion.
 */
const APPEARANCE: Record<MobileScanStatus, StatusAppearance> = {
  ingesting: { label: 'INGESTING', tone: 'accent' },
  completed: { label: 'COMPLETED', tone: 'success' },
  partial: { label: 'PARTIAL', tone: 'warning' },
  failed: { label: 'FAILED', tone: 'danger' },
  cancelled: { label: 'CANCELLED', tone: 'neutral' },
  unknown: { label: 'UNKNOWN', tone: 'warning' },
};

export function MobileScanStatusTag({ status }: { status: MobileScanStatus }) {
  const appearance = APPEARANCE[status] ?? APPEARANCE.unknown;
  return <Tag label={appearance.label} tone={appearance.tone} />;
}
