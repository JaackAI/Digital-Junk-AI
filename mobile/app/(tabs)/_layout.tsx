import React from 'react';
import { Tabs } from 'expo-router/js-tabs';

import { BottomTabBar } from '@/components/BottomTabBar';
import { colors } from '@/constants/theme';

export default function TabsLayout() {
  return (
    <Tabs
      tabBar={(props) => <BottomTabBar {...props} />}
      screenOptions={{
        headerShown: false,
        sceneStyle: { backgroundColor: colors.background },
        tabBarHideOnKeyboard: true,
      }}
    >
      <Tabs.Screen name="index" options={{ title: 'Home' }} />
      <Tabs.Screen name="scanner" options={{ title: 'Scan' }} />
      <Tabs.Screen name="duplicates" options={{ title: 'Duplicates' }} />
      <Tabs.Screen name="intelligence" options={{ title: 'AI' }} />
      <Tabs.Screen name="analytics" options={{ title: 'Insights' }} />
    </Tabs>
  );
}
