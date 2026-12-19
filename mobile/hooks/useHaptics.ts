import { useMemo } from 'react';
import { ImpactFeedbackStyle, NotificationFeedbackType } from 'expo-haptics';

import * as haptics from '@/services/haptics';

export interface UseHapticsResult {
  select: () => void;
  impact: (style?: ImpactFeedbackStyle) => void;
  notify: (type?: NotificationFeedbackType) => void;
}

/**
 * Convenience wrapper around the haptics service.
 *
 * Functions are fire-and-forget so callers can wire them straight into
 * `onPress` handlers without making those handlers async.
 */
export function useHaptics(): UseHapticsResult {
  return useMemo(
    () => ({
      select: () => {
        void haptics.selection();
      },
      impact: (style) => {
        void haptics.impact(style);
      },
      notify: (type) => {
        void haptics.notify(type);
      },
    }),
    []
  );
}
