import { useCallback, useEffect, useMemo, useState } from 'react';

import {
  sampleDuplicateGroups,
  sampleNearDuplicateGroups,
  sampleScanHistory,
  sampleStorageByCategory,
  sampleStorageByExtension,
  sampleStorageSummary,
  sampleStorageTrend,
} from '@/services/sampleData';
import { DigitalJunkApi } from '@/services/api/digitalJunkApi';
import { ApiError } from '@/services/api/client';
import type {
  DuplicateGroup,
  NearDuplicateGroup,
  ScanRecord,
  StorageByCategory,
  StorageByExtension,
  StorageSummary,
} from '@/types';

export interface DashboardData {
  storageSummary: StorageSummary;
  storageByExtension: StorageByExtension[];
  storageByCategory: StorageByCategory[];
  duplicateGroups: DuplicateGroup[];
  nearDuplicateGroups: NearDuplicateGroup[];
  scanHistory: ScanRecord[];
  storageTrend: { label: string; value: number }[];
}

export interface UseDashboardDataResult {
  data: DashboardData;
  /** True while the figures on screen are the labelled sample dataset. */
  isSampleData: boolean;
  loading: boolean;
  error: string | null;
  refresh: () => void;
}

const SAMPLE_DATA: DashboardData = {
  storageSummary: sampleStorageSummary,
  storageByExtension: sampleStorageByExtension,
  storageByCategory: sampleStorageByCategory,
  duplicateGroups: sampleDuplicateGroups,
  nearDuplicateGroups: sampleNearDuplicateGroups,
  scanHistory: sampleScanHistory,
  storageTrend: sampleStorageTrend,
};

/**
 * Resolves the data shown by the dashboard.
 *
 * While the backend is disabled (default) the hook serves the clearly
 * labelled sample dataset. When a backend URL is configured it queries the
 * real endpoints; failures surface as an error message and never fall back
 * to sample data silently, so a broken backend is visible rather than
 * disguised by placeholder numbers.
 */
export function useDashboardData(backendEnabled: boolean, backendUrl: string): UseDashboardDataResult {
  const [data, setData] = useState<DashboardData>(SAMPLE_DATA);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);

  const refresh = useCallback(() => setNonce((value) => value + 1), []);

  useEffect(() => {
    if (!backendEnabled || backendUrl.trim().length === 0) {
      setData(SAMPLE_DATA);
      setError(null);
      setLoading(false);
      return;
    }

    let active = true;
    setLoading(true);
    setError(null);

    const api = DigitalJunkApi.fromBaseUrl(backendUrl.trim());

    Promise.all([
      api.storageSummary,
      api.storageByExtension,
      api.storageByCategory,
      api.duplicates,
      api.nearDuplicates,
      api.scanHistory,
    ])
      .then(([summary, byExtension, byCategory, duplicates, nearDuplicates, history]) => {
        if (!active) {
          return;
        }

        setData({
          storageSummary: summary,
          storageByExtension: byExtension,
          storageByCategory: byCategory,
          duplicateGroups: duplicates,
          nearDuplicateGroups: nearDuplicates,
          scanHistory: history,
          storageTrend: SAMPLE_DATA.storageTrend,
        });
      })
      .catch((cause: unknown) => {
        if (!active) {
          return;
        }

        const message =
          cause instanceof ApiError
            ? `${cause.message} (${cause.endpoint})`
            : 'Unable to reach the backend.';
        setError(message);
      })
      .finally(() => {
        if (active) {
          setLoading(false);
        }
      });

    return () => {
      active = false;
    };
  }, [backendEnabled, backendUrl, nonce]);

  return useMemo(
    () => ({
      data,
      isSampleData: !backendEnabled || backendUrl.trim().length === 0,
      loading,
      error,
      refresh,
    }),
    [data, backendEnabled, backendUrl, loading, error, refresh]
  );
}
