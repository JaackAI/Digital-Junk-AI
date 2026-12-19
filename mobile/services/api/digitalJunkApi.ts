/**
 * Backend data access layer.
 *
 * These methods describe the JSON contract the Python backend must expose
 * for the mobile client. They are not exercised today: the backend is still
 * a Streamlit application and returns no JSON. Every call therefore fails
 * loudly rather than silently returning fabricated data.
 */

import { ApiClient } from './client';
import type {
  DuplicateGroup,
  NearDuplicateGroup,
  ScanRecord,
  ScanRequest,
  StorageByCategory,
  StorageByExtension,
  StorageSummary,
} from '@/types';

export class DigitalJunkApi {
  constructor(private readonly client: ApiClient) {}

  static fromBaseUrl(baseUrl: string): DigitalJunkApi {
    return new DigitalJunkApi(new ApiClient({ baseUrl }));
  }

  get storageSummary(): Promise<StorageSummary> {
    return this.client.get<StorageSummary>('/api/storage/summary');
  }

  get storageByExtension(): Promise<StorageByExtension[]> {
    return this.client.get<StorageByExtension[]>('/api/storage/by-extension');
  }

  get storageByCategory(): Promise<StorageByCategory[]> {
    return this.client.get<StorageByCategory[]>('/api/storage/by-category');
  }

  get duplicates(): Promise<DuplicateGroup[]> {
    return this.client.get<DuplicateGroup[]>('/api/duplicates');
  }

  get nearDuplicates(): Promise<NearDuplicateGroup[]> {
    return this.client.get<NearDuplicateGroup[]>('/api/duplicates/near');
  }

  get scanHistory(): Promise<ScanRecord[]> {
    return this.client.get<ScanRecord[]>('/api/scans');
  }

  startScan(payload: ScanRequest): Promise<ScanRecord> {
    return this.client.post<ScanRecord>('/api/scans', payload);
  }
}
