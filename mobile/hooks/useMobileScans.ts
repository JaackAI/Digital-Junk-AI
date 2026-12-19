/**
 * Paginated mobile scan history from `GET /api/mobile/scans`.
 *
 * Mobile scans only; desktop `/api/scans` records are never merged in.
 * Loaded pages accumulate, and `total` is the server's count for the filter.
 */

import { useCallback, useEffect, useRef, useState } from 'react';

import type { MobileScan } from '@/services/api/types';
import { describeMobileApiError, useMobileApi } from './useMobileApi';

export interface UseMobileScansResult {
  scans: MobileScan[];
  total: number;
  hasMore: boolean;
  loading: boolean;
  loadingMore: boolean;
  error: string | null;
  hydrated: boolean;
  enabled: boolean;
  refresh: () => void;
  loadMore: () => void;
}

export function useMobileScans(limit = 20): UseMobileScansResult {
  const { hydrated, enabled, baseUrl, getApi } = useMobileApi();

  const [scans, setScans] = useState<MobileScan[]>([]);
  const [total, setTotal] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);

  const offsetRef = useRef(0);
  const hasMoreRef = useRef(false);

  const refresh = useCallback(() => setNonce((value) => value + 1), []);

  useEffect(() => {
    if (!hydrated) {
      return;
    }

    if (!enabled) {
      setScans([]);
      setTotal(0);
      setHasMore(false);
      offsetRef.current = 0;
      hasMoreRef.current = false;
      setLoading(false);
      setError(null);
      return;
    }

    let active = true;
    setLoading(true);
    setError(null);
    offsetRef.current = 0;

    getApi()
      .then((api) => {
        if (!api) {
          throw new Error('Backend is not configured');
        }
        return api.listScans({ limit, offset: 0 });
      })
      .then((response) => {
        if (!active) {
          return;
        }
        setScans(response.scans);
        setTotal(response.total);
        setHasMore(response.hasMore);
        offsetRef.current = response.scans.length;
        hasMoreRef.current = response.hasMore;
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
  }, [hydrated, enabled, baseUrl, limit, nonce, getApi]);

  const loadMore = useCallback(() => {
    if (!enabled || loading || loadingMore || !hasMoreRef.current) {
      return;
    }

    setLoadingMore(true);
    setError(null);

    getApi()
      .then((api) => {
        if (!api) {
          return null;
        }
        return api.listScans({ limit, offset: offsetRef.current });
      })
      .then((response) => {
        if (!response) {
          return;
        }
        setScans((current) => {
          const seen = new Set(current.map((scan) => scan.scanId));
          return [...current, ...response.scans.filter((scan) => !seen.has(scan.scanId))];
        });
        setTotal(response.total);
        setHasMore(response.hasMore);
        hasMoreRef.current = response.hasMore;
        offsetRef.current += response.scans.length;
      })
      .catch((cause: unknown) => setError(describeMobileApiError(cause)))
      .finally(() => setLoadingMore(false));
  }, [enabled, loading, loadingMore, getApi, limit]);

  return {
    scans,
    total,
    hasMore,
    loading,
    loadingMore,
    error,
    hydrated,
    enabled,
    refresh,
    loadMore,
  };
}
