/**
 * Shared plumbing for hooks that call the mobile backend.
 *
 * Every hook resolves the configured backend URL and bearer token the same
 * way: URL/enablement from persisted settings, token from SecureStore at
 * request time. The token is read into a short-lived local only and never
 * placed in React state.
 */

import { useCallback } from 'react';

import { ApiError } from '@/services/api/client';
import { MobileApi } from '@/services/api/mobileApi';
import { readToken } from '@/services/auth/tokenStorage';
import { useSettings } from './useSettings';

export interface MobileApiEnvironment {
  hydrated: boolean;
  /** True when a URL is configured and backend requests are enabled. */
  enabled: boolean;
  baseUrl: string;
  /** Builds a client for one request run; returns null when disabled. */
  getApi: () => Promise<MobileApi | null>;
}

export function useMobileApi(): MobileApiEnvironment {
  const { settings, hydrated } = useSettings();
  const baseUrl = settings.backendUrl.trim();
  const enabled = hydrated && settings.backendEnabled && baseUrl.length > 0;

  const getApi = useCallback(async () => {
    if (!enabled) {
      return null;
    }

    const token = await readToken();
    return MobileApi.fromOptions({ baseUrl, token });
  }, [enabled, baseUrl]);

  return { hydrated, enabled, baseUrl, getApi };
}

/** Human-readable, token-free descriptions of backend failures. */
export function describeMobileApiError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.isAuthError) {
      return 'Authentication failed. Check the bearer token in Settings.';
    }
    if (error.isNetworkError) {
      return 'Backend unreachable. Check the URL and your network connection.';
    }
    if (error.status >= 500) {
      return 'The backend reported a server error. Try again.';
    }
    return error.message;
  }

  return 'Unable to load data from the backend.';
}
