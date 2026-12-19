import React, { useMemo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Svg, { Circle, G } from 'react-native-svg';

import { useTheme } from '@/hooks/useTheme';

export interface DonutSegment {
  label: string;
  value: number;
  color: string;
}

export interface DonutChartProps {
  segments: DonutSegment[];
  size?: number;
  thickness?: number;
  centerLabel?: string;
  centerValue?: string;
}

/**
 * Minimal donut chart with a centred summary. Built on react-native-svg so
 * it stays crisp on every density without pulling in a charting library.
 */
export function DonutChart({
  segments,
  size = 168,
  thickness = 18,
  centerLabel,
  centerValue,
}: DonutChartProps) {
  const theme = useTheme();
  const radius = (size - thickness) / 2;
  const circumference = 2 * Math.PI * radius;

  const total = useMemo(
    () => segments.reduce((sum, segment) => sum + Math.max(segment.value, 0), 0),
    [segments]
  );

  let offset = 0;

  return (
    <View style={styles.wrapper}>
      <View style={{ width: size, height: size }}>
        <Svg width={size} height={size}>
          <G rotation={-90} origin={`${size / 2}, ${size / 2}`}>
            <Circle
              cx={size / 2}
              cy={size / 2}
              r={radius}
              stroke={theme.colors.surfaceMuted}
              strokeWidth={thickness}
              fill="none"
            />
            {total > 0 &&
              segments.map((segment) => {
                const fraction = Math.max(segment.value, 0) / total;
                const dash = fraction * circumference;
                const dashOffset = -offset;
                offset += dash;

                return (
                  <Circle
                    key={segment.label}
                    cx={size / 2}
                    cy={size / 2}
                    r={radius}
                    stroke={segment.color}
                    strokeWidth={thickness}
                    strokeLinecap="round"
                    strokeDasharray={`${dash} ${circumference - dash}`}
                    strokeDashoffset={dashOffset}
                    fill="none"
                  />
                );
              })}
          </G>
        </Svg>

        <View style={[styles.center, { width: size, height: size }]}>
          {centerValue ? (
            <Text style={[theme.typography.numeric, { color: theme.colors.text }]}>
              {centerValue}
            </Text>
          ) : null}
          {centerLabel ? (
            <Text style={[theme.typography.micro, { color: theme.colors.textMuted }]}>
              {centerLabel.toUpperCase()}
            </Text>
          ) : null}
        </View>
      </View>

      <View style={styles.legend}>
        {segments.map((segment) => (
          <View key={segment.label} style={styles.legendRow}>
            <View style={[styles.swatch, { backgroundColor: segment.color }]} />
            <Text style={[theme.typography.caption, { color: theme.colors.textSecondary, flex: 1 }]}>
              {segment.label}
            </Text>
            <Text style={[theme.typography.caption, { color: theme.colors.text }]}>
              {total > 0 ? Math.round((segment.value / total) * 100) : 0}%
            </Text>
          </View>
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrapper: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 18,
  },
  center: {
    position: 'absolute',
    alignItems: 'center',
    justifyContent: 'center',
  },
  legend: {
    flex: 1,
    gap: 8,
  },
  legendRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  swatch: {
    width: 10,
    height: 10,
    borderRadius: 3,
  },
});
