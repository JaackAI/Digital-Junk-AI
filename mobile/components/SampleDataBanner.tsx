import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';

import { useTheme } from '@/hooks/useTheme';

export interface SampleDataBannerProps {
  message?: string;
}

/**
 * Persistent, unmissable notice that the figures on screen are fabricated.
 *
 * It is rendered on every screen that displays sample values so that demo
 * data can never be mistaken for real scan results.
 */
export function SampleDataBanner({ message }: SampleDataBannerProps) {
  const theme = useTheme();

  return (
    <View
      style={[
        styles.container,
        {
          backgroundColor: theme.colors.accentSofter,
          borderColor: theme.colors.accentStrong,
          borderRadius: theme.radius.md,
          padding: theme.spacing.sm,
        },
      ]}
      accessibilityRole="alert"
      testID="sample-data-banner"
    >
      <MaterialCommunityIcons name="flask-outline" size={16} color={theme.colors.accent} />
      <Text
        style={[
          theme.typography.caption,
          { color: theme.colors.accent, flex: 1, marginLeft: 8 },
        ]}
      >
        {message ?? 'Sample data — illustrative only. Not connected to a real scan.'}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
  },
});
