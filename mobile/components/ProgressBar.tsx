import React from 'react';
import { StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';

import { useTheme } from '@/hooks/useTheme';

export interface ProgressBarProps {
  /** Completion ratio between 0 and 1. */
  value: number;
  height?: number;
  color?: string;
  trackColor?: string;
  label?: string;
  style?: StyleProp<ViewStyle>;
}

export function ProgressBar({
  value,
  height = 8,
  color,
  trackColor,
  label,
  style,
}: ProgressBarProps) {
  const theme = useTheme();
  const clamped = Math.min(Math.max(Number.isFinite(value) ? value : 0, 0), 1);

  return (
    <View style={style}>
      {label ? (
        <View style={styles.labelRow}>
          <Text style={[theme.typography.caption, { color: theme.colors.textMuted }]}>
            {label}
          </Text>
          <Text style={[theme.typography.caption, { color: theme.colors.textSecondary }]}>
            {Math.round(clamped * 100)}%
          </Text>
        </View>
      ) : null}
      <View
        style={[
          styles.track,
          {
            height,
            borderRadius: height / 2,
            backgroundColor: trackColor ?? theme.colors.surfaceMuted,
          },
        ]}
      >
        <View
          style={[
            styles.fill,
            {
              width: `${clamped * 100}%`,
              height,
              borderRadius: height / 2,
              backgroundColor: color ?? theme.colors.accent,
            },
          ]}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  track: {
    width: '100%',
    overflow: 'hidden',
  },
  fill: {
    minWidth: 2,
  },
  labelRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginBottom: 6,
  },
});
