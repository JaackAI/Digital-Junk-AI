/**
 * Backend capability report from authenticated `GET /api/capabilities`.
 *
 * This is the single source of truth for what the backend can do; screens must
 * not claim a capability the backend does not report.
 */

import { useCallback, useEffect, useState } from 'react';

import type { CapabilitiesResponse } from '@/services/api/types';
import { describeMobileApiError, useMobileApi } from './useMobileApi';

export interface UseCapabilitiesResult {
  capabilities: CapabilitiesResponse | null;
  loading: boolean;
  error: string | null;
  hydrated: boolean;
  enabled: boolean;
  refresh: () => void;
}

export function useCapabilities(): UseCapabilitiesResult {
  const { hydrated, enabled, baseUrl, getApi } = useMobileApi();
  const [capabilities, setCapabilities] = useState<CapabilitiesResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);

  const refresh = useCallback(() => setNonce((value) => value + 1), []);

  useEffect(() => {
    if (!hydrated) {
      return;
    }

    if (!enabled) {
      setCapabilities(null);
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
        return api.capabilities();
      })
      .then((response) => {
        if (active) {
          setCapabilities(response);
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

  return { capabilities, loading, error, hydrated, enabled, refresh };
}
