/**
 * Local settings persistence.
 *
 * Settings live in AsyncStorage so the mobile client remembers the backend
 * URL and user preferences between launches. No credentials are stored.
 */

import AsyncStorage from '@react-native-async-storage/async-storage';

import type { AppSettings } from '@/types';

const SETTINGS_KEY = 'digital-junk-ai:settings:v1';

export const defaultSettings: AppSettings = {
  backendUrl: '',
  backendEnabled: false,
  hapticsEnabled: true,
  analyticsEnabled: false,
  defaultScanDepth: 'standard',
  theme: 'dark',
};

export async function loadSettings(): Promise<AppSettings> {
  try {
    const raw = await AsyncStorage.getItem(SETTINGS_KEY);
    if (!raw) {
      return defaultSettings;
    }

    const parsed = JSON.parse(raw) as Partial<AppSettings>;
    return { ...defaultSettings, ...parsed };
  } catch {
    return defaultSettings;
  }
}

export async function saveSettings(settings: AppSettings): Promise<void> {
  await AsyncStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
}
