import React, { useState } from 'react';
import {
  StyleSheet,
  Text,
  View,
  type LayoutChangeEvent,
  type StyleProp,
  type ViewStyle,
} from 'react-native';

import { useTheme } from '@/hooks/useTheme';

export interface StatCardProps {
  label: string;
  value: string;
  /** Optional supporting detail, e.g. "of 68.4 GB total". */
  caption?: string;
  icon?: React.ReactNode;
  /** Highlight the card with the accent colour. */
  accent?: boolean;
  /** Width is normally assigned by <StatGrid />. */
  width?: number;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

/**
 * Compact metric tile used across the dashboard and analytics screens.
 */
export function StatCard({
  label,
  value,
  caption,
  icon,
  accent = false,
  width,
  style,
  testID,
}: StatCardProps) {
  const theme = useTheme();

  return (
    <View
      testID={testID}
      style={[
        styles.container,
        {
          backgroundColor: accent ? theme.colors.accentSoft : theme.colors.surfaceMuted,
          borderColor: accent ? theme.colors.accentStrong : theme.colors.border,
          borderRadius: theme.radius.lg,
          padding: theme.spacing.md,
          width,
        },
        style,
      ]}
    >
      <View style={styles.row}>
        <Text
          style={[
            theme.typography.micro,
            {
              color: accent ? theme.colors.accent : theme.colors.textMuted,
              textTransform: 'uppercase',
            },
          ]}
        >
          {label}
        </Text>
        {icon}
      </View>
      <Text
        style={[
          theme.typography.numeric,
          { color: accent ? theme.colors.accent : theme.colors.text, marginTop: 8 },
        ]}
      >
        {value}
      </Text>
      {caption ? (
        <Text
          style={[
            theme.typography.caption,
            { color: theme.colors.textMuted, marginTop: 4 },
          ]}
        >
          {caption}
        </Text>
      ) : null}
    </View>
  );
}

export interface StatGridProps {
  children: React.ReactElement<StatCardProps>[];
  columns?: 2;
  gap?: number;
}

/**
 * Responsive metric grid. Children are measured so the tiles always fill
 * the available width exactly, on every device size.
 */
export function StatGrid({ children, columns = 2, gap = 12 }: StatGridProps) {
  const [width, setWidth] = useState(0);

  const handleLayout = (event: LayoutChangeEvent) => {
    setWidth(event.nativeEvent.layout.width);
  };

  const tileWidth = width > 0 ? (width - gap * (columns - 1)) / columns : undefined;

  return (
    <View onLayout={handleLayout} style={[styles.grid, { gap }]}>
      {children.map((child, index) =>
        React.cloneElement(child, {
          key: child.key ?? index,
          width: tileWidth,
        })
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    borderWidth: 1,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    width: '100%',
  },
});
