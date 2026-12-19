import React from 'react';
import { StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';

import { useTheme } from '@/hooks/useTheme';

export interface CardProps {
  children: React.ReactNode;
  /** Optional small label rendered above the content. */
  title?: string;
  subtitle?: string;
  /** Right-aligned slot in the header row. */
  accessory?: React.ReactNode;
  padded?: boolean;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

/**
 * Minimalist surface used for every block of content.
 */
export function Card({
  children,
  title,
  subtitle,
  accessory,
  padded = true,
  style,
  testID,
}: CardProps) {
  const theme = useTheme();

  return (
    <View
      testID={testID}
      style={[
        styles.card,
        {
          backgroundColor: theme.colors.surface,
          borderColor: theme.colors.border,
          borderRadius: theme.radius.xl,
          padding: padded ? theme.spacing.lg : 0,
          shadowColor: theme.shadows.card.shadowColor,
          shadowOpacity: theme.shadows.card.shadowOpacity,
          shadowRadius: theme.shadows.card.shadowRadius,
          shadowOffset: theme.shadows.card.shadowOffset,
          elevation: theme.shadows.card.elevation,
        },
        style,
      ]}
    >
      {(title || accessory) && (
        <View style={styles.header}>
          <View style={styles.headerText}>
            {title ? (
              <Text
                style={[theme.typography.heading, { color: theme.colors.text }]}
              >
                {title}
              </Text>
            ) : null}
            {subtitle ? (
              <Text
                style={[
                  theme.typography.caption,
                  { color: theme.colors.textMuted, marginTop: 2 },
                ]}
              >
                {subtitle}
              </Text>
            ) : null}
          </View>
          {accessory}
        </View>
      )}
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    borderWidth: 1,
    overflow: 'hidden',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    marginBottom: 14,
    gap: 12,
  },
  headerText: {
    flex: 1,
  },
});
