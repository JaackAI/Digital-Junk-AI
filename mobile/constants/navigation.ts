import type { ComponentProps } from 'react';
import type { MaterialCommunityIcons } from '@expo/vector-icons';

export type TabIconName = ComponentProps<typeof MaterialCommunityIcons>['name'];

export interface TabDefinition {
  /** Route name relative to the (tabs) group. */
  name: string;
  /** Title shown under the icon. */
  label: string;
  icon: TabIconName;
  /** Icon shown when the tab is focused. */
  activeIcon: TabIconName;
}

export const TAB_DEFINITIONS: TabDefinition[] = [
  { name: 'index', label: 'Home', icon: 'view-dashboard-outline', activeIcon: 'view-dashboard' },
  { name: 'scanner', label: 'Scan', icon: 'crosshairs-gps', activeIcon: 'radar' },
  { name: 'duplicates', label: 'Duplicates', icon: 'layers-triple-outline', activeIcon: 'layers-triple' },
  { name: 'intelligence', label: 'AI', icon: 'lightbulb-outline', activeIcon: 'lightbulb' },
  { name: 'analytics', label: 'Insights', icon: 'chart-donut-variant', activeIcon: 'chart-donut' },
];

/** Stack routes that are not part of the bottom tab bar. */
export const STACK_ROUTES = {
  home: '/',
  scanner: '/scanner',
  duplicates: '/duplicates',
  intelligence: '/intelligence',
  analytics: '/analytics',
  history: '/history',
  settings: '/settings',
} as const;
