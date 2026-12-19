/**
 * Public liveness probe from `GET /api/health`.
 *
 * Health only proves reachability; it says nothing about authentication.
 * Screens that show connection status must not treat it as a login result.
 */

import { useCallback, useEffect, useState } from 'react';

import type { HealthResponse } from '@/services/api/types';
import { describeMobileApiError, useMobileApi } from './useMobileApi';

export interface UseBackendHealthResult {
  health: HealthResponse | null;
  loading: boolean;
  error: string | null;
  hydrated: boolean;
  enabled: boolean;
  refresh: () => void;
}

export function useBackendHealth(): UseBackendHealthResult {
  const { hydrated, enabled, baseUrl, getApi } = useMobileApi();
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);

  const refresh = useCallback(() => setNonce((value) => value + 1), []);

  useEffect(() => {
    if (!hydrated) {
      return;
    }

    if (!enabled) {
      setHealth(null);
      setLoading(false);
      setError(null);
      return;
    }

    let active = true;
    setLoading(true);
    setError(null);

    getApi()
      .then((api) => {
        if (!api) {
          throw new Error('Backend is not configured');
        }
        return api.health();
      })
      .then((response) => {
        if (active) {
          setHealth(response);
        }
      })
      .catch((cause: unknown) => {
        if (active) {
          setError(describeMobileApiError(cause));
        }
      })
      .finally(() => {
        if (active) {
          setLoading(false);
        }
      });

    return () => {
      active = false;
    };
  }, [hydrated, enabled, baseUrl, nonce, getApi]);

  return { health, loading, error, hydrated, enabled, refresh };
}
