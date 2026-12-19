import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Svg, { Rect } from 'react-native-svg';

import { useTheme } from '@/hooks/useTheme';
import { formatBytes } from '@/constants/format';

export interface BarDatum {
  label: string;
  value: number;
  color?: string;
}

export interface BarChartProps {
  data: BarDatum[];
  height?: number;
  valueFormatter?: (value: number) => string;
}

/**
 * Horizontal bar chart with rounded caps — used for storage by extension.
 */
export function BarChart({
  data,
  height = 24,
  valueFormatter = (value) => formatBytes(value),
}: BarChartProps) {
  const theme = useTheme();
  const max = data.reduce((acc, item) => Math.max(acc, item.value), 0) || 1;
  const barColor = theme.colors.accent;

  return (
    <View style={styles.list}>
      {data.map((item) => (
        <View key={item.label} style={styles.row}>
          <Text style={[theme.typography.caption, { color: theme.colors.textSecondary, width: 62 }]}>
            {item.label}
          </Text>

          <View style={styles.track}>
            <Svg width="100%" height={height} viewBox="0 0 100 24" preserveAspectRatio="none">
              <Rect
                x={0}
                y={0}
                width={Math.max((item.value / max) * 100, 1.5)}
                height={24}
                rx={6}
                fill={item.color ?? barColor}
                opacity={item.color ? 1 : 0.85}
              />
            </Svg>
          </View>

          <Text
            style={[
              theme.typography.caption,
              { color: theme.colors.text, width: 74, textAlign: 'right' },
            ]}
          >
            {valueFormatter(item.value)}
          </Text>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  list: {
    gap: 10,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  track: {
    flex: 1,
    height: 24,
    justifyContent: 'center',
    backgroundColor: 'transparent',
  },
});
