/**
 * Paginated exact-duplicate groups from
 * `GET /api/mobile/scans/{scanId}/duplicates`.
 *
 * Near-duplicate groups are intentionally not requested: the mobile backend
 * does not generate compatible perceptual hashes, and its near-duplicate
 * tables are not populated.
 */

import { useCallback, useEffect, useRef, useState } from 'react';

import type { MobileDuplicateGroup } from '@/services/api/types';
import { describeMobileApiError, useMobileApi } from './useMobileApi';

export interface UseMobileDuplicatesOptions {
  limit?: number;
  includeAssets?: boolean;
  minFileCount?: number;
}

export interface UseMobileDuplicatesResult {
  groups: MobileDuplicateGroup[];
  total: number;
  hasMore: boolean;
  loading: boolean;
  loadingMore: boolean;
  error: string | null;
  enabled: boolean;
  refresh: () => void;
  loadMore: () => void;
}

export function useMobileDuplicates(
  scanId: number | null,
  {
    limit = 50,
    includeAssets = true,
    minFileCount = 2,
  }: UseMobileDuplicatesOptions = {}
): UseMobileDuplicatesResult {
  const { hydrated, enabled, baseUrl, getApi } = useMobileApi();

  const [groups, setGroups] = useState<MobileDuplicateGroup[]>([]);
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
      setGroups([]);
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
        return api.listDuplicates(scanId, {
          limit,
          offset: 0,
          includeAssets,
          minFileCount,
        });
      })
      .then((response) => {
        if (!active) {
          return;
        }
        setGroups(response.groups);
        setTotal(response.total);
        setHasMore(response.hasMore);
        offsetRef.current = response.groups.length;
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
  }, [
    hydrated,
    enabled,
    baseUrl,
    scanId,
    limit,
    includeAssets,
    minFileCount,
    nonce,
    getApi,
  ]);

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
        return api.listDuplicates(scanId, {
          limit,
          offset: offsetRef.current,
          includeAssets,
          minFileCount,
        });
      })
      .then((response) => {
        if (!response) {
          return;
        }
        setGroups((current) => {
          const seen = new Set(current.map((group) => group.id));
          return [...current, ...response.groups.filter((group) => !seen.has(group.id))];
        });
        setTotal(response.total);
        setHasMore(response.hasMore);
        hasMoreRef.current = response.hasMore;
        offsetRef.current += response.groups.length;
      })
      .catch((cause: unknown) => setError(describeMobileApiError(cause)))
      .finally(() => setLoadingMore(false));
  }, [enabled, scanId, loading, loadingMore, getApi, limit, includeAssets, minFileCount]);

  return {
    groups,
    total,
    hasMore,
    loading,
    loadingMore,
    error,
    enabled,
    refresh,
    loadMore,
  };
}
