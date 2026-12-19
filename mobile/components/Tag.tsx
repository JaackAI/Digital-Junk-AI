import React from 'react';
import { StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';

import { useTheme } from '@/hooks/useTheme';

export type TagTone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger';

export interface TagProps {
  label: string;
  tone?: TagTone;
  style?: StyleProp<ViewStyle>;
}

export function Tag({ label, tone = 'neutral', style }: TagProps) {
  const theme = useTheme();

  const palette = {
    neutral: { bg: theme.colors.surfaceMuted, fg: theme.colors.textSecondary, border: theme.colors.border },
    accent: { bg: theme.colors.accentSoft, fg: theme.colors.accent, border: theme.colors.accentStrong },
    success: { bg: theme.colors.successSoft, fg: theme.colors.success, border: theme.colors.success },
    warning: { bg: 'rgba(251, 191, 36, 0.14)', fg: theme.colors.warning, border: theme.colors.warning },
    danger: { bg: theme.colors.dangerSoft, fg: theme.colors.danger, border: theme.colors.danger },
  }[tone];

  return (
    <View
      style={[
        styles.tag,
        {
          backgroundColor: palette.bg,
          borderColor: palette.border,
          borderRadius: theme.radius.pill,
          paddingHorizontal: 10,
          paddingVertical: 4,
        },
        style,
      ]}
    >
      <Text style={[theme.typography.micro, { color: palette.fg }]}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  tag: {
    borderWidth: 1,
    alignSelf: 'flex-start',
  },
});
