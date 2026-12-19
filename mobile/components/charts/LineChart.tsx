import React, { useMemo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Svg, { Defs, LinearGradient, Path, Stop } from 'react-native-svg';

import { useTheme } from '@/hooks/useTheme';

const CHART_WIDTH = 320;
const PADDING = { top: 16, right: 8, bottom: 24, left: 8 };

export interface TrendPoint {
  label: string;
  value: number;
}

export interface LineChartProps {
  data: TrendPoint[];
  height?: number;
  unit?: string;
  color?: string;
}

/**
 * Smooth area chart used for the storage growth trend.
 */
export function LineChart({
  data,
  height = 160,
  unit = 'GB',
  color,
}: LineChartProps) {
  const theme = useTheme();
  const stroke = color ?? theme.colors.accent;

  const width = CHART_WIDTH;

  const { path, areaPath, max, min, points } = useMemo(() => {
    if (data.length === 0) {
      return { path: '', areaPath: '', max: 0, min: 0, points: [] as { x: number; y: number; label: string; value: number }[] };
    }

    const values = data.map((point) => point.value);
    const highest = Math.max(...values);
    const lowest = Math.min(...values);
    const range = highest - lowest || 1;

    const chartWidth = width - PADDING.left - PADDING.right;
    const chartHeight = height - PADDING.top - PADDING.bottom;
    const step = data.length > 1 ? chartWidth / (data.length - 1) : 0;

    const coords = data.map((point, index) => ({
      x: PADDING.left + index * step,
      y: PADDING.top + chartHeight - ((point.value - lowest) / range) * chartHeight,
      label: point.label,
      value: point.value,
    }));

    const line = coords
      .map((coord, index) => {
        if (index === 0) {
          return `M ${coord.x} ${coord.y}`;
        }

        const previous = coords[index - 1];
        const controlX = (previous.x + coord.x) / 2;
        return `C ${controlX} ${previous.y}, ${controlX} ${coord.y}, ${coord.x} ${coord.y}`;
      })
      .join(' ');

    const first = coords[0];
    const last = coords[coords.length - 1];
    const area = `${line} L ${last.x} ${height - PADDING.bottom} L ${first.x} ${height - PADDING.bottom} Z`;

    return { path: line, areaPath: area, max: highest, min: lowest, points: coords };
  }, [data, height, width]);

  return (
    <View>
      <View style={styles.header}>
        <Text style={[theme.typography.heading, { color: theme.colors.text }]}>
          {max.toFixed(1)} {unit}
        </Text>
        <Text style={[theme.typography.caption, { color: theme.colors.textMuted }]}>
          peak · min {min.toFixed(1)} {unit}
        </Text>
      </View>

      <Svg width="100%" height={height} viewBox={`0 0 ${width} ${height}`}>
        <Defs>
          <LinearGradient id="trendFill" x1="0" y1="0" x2="0" y2="1">
            <Stop offset="0" stopColor={stroke} stopOpacity="0.34" />
            <Stop offset="1" stopColor={stroke} stopOpacity="0" />
          </LinearGradient>
        </Defs>
        <Path d={areaPath} fill="url(#trendFill)" />
        <Path
          d={path}
          stroke={stroke}
          strokeWidth={2.5}
          strokeLinecap="round"
          fill="none"
        />
      </Svg>

      <View style={styles.axis}>
        {points.map((point) => (
          <Text
            key={point.label}
            style={[theme.typography.micro, { color: theme.colors.textMuted }]}
          >
            {point.label}
          </Text>
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    marginBottom: 6,
  },
  axis: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginTop: -6,
    paddingHorizontal: 4,
  },
});
