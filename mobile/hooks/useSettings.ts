import { useCallback, useEffect, useState } from 'react';

import {
  defaultSettings,
  loadSettings,
  saveSettings,
} from '@/services/settingsStorage';
import { setHapticsEnabled } from '@/services/haptics';
import type { AppSettings } from '@/types';

export interface UseSettingsResult {
  settings: AppSettings;
  hydrated: boolean;
  update: (patch: Partial<AppSettings>) => Promise<void>;
  reset: () => Promise<void>;
}

/**
 * Reads persisted settings and exposes a typed updater.
 */
export function useSettings(): UseSettingsResult {
  const [settings, setSettings] = useState<AppSettings>(defaultSettings);
  const [hydrated, setHydrated] = useState(false);

  useEffect(() => {
    let active = true;

    loadSettings().then((loaded) => {
      if (active) {
        setSettings(loaded);
        setHapticsEnabled(loaded.hapticsEnabled);
        setHydrated(true);
      }
    });

    return () => {
      active = false;
    };
  }, []);

  const update = useCallback(async (patch: Partial<AppSettings>) => {
    setSettings((current) => {
      const next = { ...current, ...patch };
      setHapticsEnabled(next.hapticsEnabled);
      void saveSettings(next);
      return next;
    });
  }, []);

  const reset = useCallback(async () => {
    setSettings(defaultSettings);
    setHapticsEnabled(defaultSettings.hapticsEnabled);
    await saveSettings(defaultSettings);
  }, []);

  return { settings, hydrated, update, reset };
}
