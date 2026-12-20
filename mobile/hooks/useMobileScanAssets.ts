/**
 * Paginated assets for a single mobile scan from
 * `GET /api/mobile/scans/{scanId}/assets`.
 *
 * Read-only: this hook never issues a write request. Loaded pages accumulate and
 * `total` is the server's count for the scan. Server fields only — the mobile
 * asset projection carries no device paths or local URIs.
 */

import { useCallback, useEffect, useRef, useState } from 'react';

import type { MobileAsset } from '@/services/api/types';
import { describeMobileApiError, useMobileApi } from './useMobileApi';

export interface UseMobileScanAssetsOptions {
  limit?: number;
}

export interface UseMobileScanAssetsResult {
  assets: MobileAsset[];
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

export function useMobileScanAssets(
  scanId: number | null,
  { limit = 50 }: UseMobileScanAssetsOptions = {}
): UseMobileScanAssetsResult {
  const { hydrated, enabled, baseUrl, getApi } = useMobileApi();

  const [assets, setAssets] = useState<MobileAsset[]>([]);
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

    if (!enabled || scanId === null) {
      setAssets([]);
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
        return api.listAssets(scanId, { limit, offset: 0 });
      })
      .then((response) => {
        if (!active) {
          return;
        }
        setAssets(response.assets);
        setTotal(response.total);
        setHasMore(response.hasMore);
        offsetRef.current = response.assets.length;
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
  }, [hydrated, enabled, baseUrl, scanId, limit, nonce, getApi]);

  const loadMore = useCallback(() => {
    if (!enabled || scanId === null || loading || loadingMore || !hasMoreRef.current) {
      return;
    }

    setLoadingMore(true);
    setError(null);

    getApi()
      .then((api) => {
        if (!api) {
          return null;
        }
        return api.listAssets(scanId, { limit, offset: offsetRef.current });
      })
      .then((response) => {
        if (!response) {
          return;
        }
        setAssets((current) => {
          const seen = new Set(current.map((asset) => asset.assetId));
          return [...current, ...response.assets.filter((asset) => !seen.has(asset.assetId))];
        });
        setTotal(response.total);
        setHasMore(response.hasMore);
        hasMoreRef.current = response.hasMore;
        offsetRef.current += response.assets.length;
      })
      .catch((cause: unknown) => setError(describeMobileApiError(cause)))
      .finally(() => setLoadingMore(false));
  }, [enabled, scanId, loading, loadingMore, getApi, limit]);

  return {
    assets,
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
