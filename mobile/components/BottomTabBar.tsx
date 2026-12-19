import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import type { BottomTabBarProps } from 'expo-router/js-tabs';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useTheme } from '@/hooks/useTheme';

/**
 * Premium floating bottom navigation bar.
 *
 * Replaces the platform tab bar with a rounded surface that holds the five
 * primary destinations, an active indicator and the app wordmark.
 */
export function BottomTabBar({ state, descriptors, navigateToTab }: BottomTabBarProps) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();

  return (
    <View
      style={[
        styles.wrapper,
        { paddingBottom: Math.max(insets.bottom, 12) },
      ]}
    >
      <View
        style={[
          styles.bar,
          {
            backgroundColor: theme.colors.surface,
            borderColor: theme.colors.border,
            borderRadius: theme.radius.xl,
            shadowColor: theme.shadows.raised.shadowColor,
            shadowOpacity: theme.shadows.raised.shadowOpacity,
            shadowRadius: theme.shadows.raised.shadowRadius,
            shadowOffset: theme.shadows.raised.shadowOffset,
            elevation: theme.shadows.raised.elevation,
          },
        ]}
      >
        {state.routes.map((route, index) => {
          const focused = state.index === index;
          const options = optionsFor(route.name);
          const descriptorTitle = descriptors[route.key]?.options?.title;
          const label =
            typeof descriptorTitle === 'string' && descriptorTitle.length > 0
              ? descriptorTitle
              : (options?.title ?? route.name);

          const onPress = () => {
            navigateToTab(route.key);
          };

          const iconName = focused
            ? (options?.icon ?? 'circle')
            : (options?.unselectedIcon ?? options?.icon ?? 'circle-outline');

          return (
            <Pressable
              key={route.key}
              onPress={onPress}
              accessibilityRole="button"
              accessibilityState={focused ? { selected: true } : {}}
              accessibilityLabel={label}
              style={styles.item}
              testID={`tab-${route.name}`}
            >
              <View
                style={[
                  styles.iconWrap,
                  focused && {
                    backgroundColor: theme.colors.accentSoft,
                    borderColor: theme.colors.accentStrong,
                  },
                ]}
              >
                <MaterialCommunityIcons
                  name={iconName}
                  size={21}
                  color={focused ? theme.colors.accent : theme.colors.textMuted}
                />
              </View>
              <Text
                style={[
                  theme.typography.micro,
                  {
                    color: focused ? theme.colors.accent : theme.colors.textMuted,
                    marginTop: 4,
                    fontSize: 10,
                    letterSpacing: 0.2,
                  },
                ]}
                numberOfLines={1}
              >
                {label}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

interface TabOptions {
  title: string;
  icon: React.ComponentProps<typeof MaterialCommunityIcons>['name'];
  unselectedIcon: React.ComponentProps<typeof MaterialCommunityIcons>['name'];
}

function optionsFor(routeName: string): TabOptions | undefined {
  const map: Record<string, TabOptions> = {
    index: { title: 'Home', icon: 'view-dashboard', unselectedIcon: 'view-dashboard-outline' },
    scanner: { title: 'Scan', icon: 'radar', unselectedIcon: 'crosshairs-gps' },
    duplicates: { title: 'Duplicates', icon: 'layers-triple', unselectedIcon: 'layers-triple-outline' },
    intelligence: { title: 'AI', icon: 'lightbulb', unselectedIcon: 'lightbulb-outline' },
    analytics: { title: 'Insights', icon: 'chart-donut', unselectedIcon: 'chart-donut-variant' },
  };

  return map[routeName];
}

const styles = StyleSheet.create({
  wrapper: {
    paddingHorizontal: 16,
    paddingTop: 8,
  },
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-around',
    paddingVertical: 10,
    paddingHorizontal: 6,
    borderWidth: 1,
  },
  item: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  iconWrap: {
    width: 42,
    height: 32,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: 'transparent',
  },
});
