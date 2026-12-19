/**
 * Typed client for the mobile read endpoints of the Digital Junk AI backend.
 *
 * Only read methods are implemented at Stage 1. Scan creation, ingestion,
 * upload tickets and file uploads arrive in later stages.
 *
 * All ids are server ids; device ids (`clientScanId`, `clientAssetId`) are
 * used only for idempotency and never as paths.
 */

import { ApiClient, type ApiClientOptions, type RequestOptions } from './client';
import type {
  CapabilitiesResponse,
  GetAssetContentQuery,
  HealthResponse,
  ListAssetsQuery,
  ListDuplicatesQuery,
  ListScansQuery,
  MobileAssetContent,
  MobileAssetDetail,
  MobileAssetListResponse,
  MobileDuplicateListResponse,
  MobileScan,
  MobileScanListResponse,
} from './types';

type QueryValue = string | number | boolean | undefined | null;

function buildQuery(params: Record<string, QueryValue>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null) {
      continue;
    }
    search.append(key, String(value));
  }
  const query = search.toString();
  return query.length > 0 ? `?${query}` : '';
}

export class MobileApi {
  private readonly client: ApiClient;

  constructor(client: ApiClient) {
    this.client = client;
  }

  static fromOptions(options: ApiClientOptions): MobileApi {
    return new MobileApi(new ApiClient(options));
  }

  /** Attach or clear the bearer token used by every request. */
  setToken(token: string | null): void {
    this.client.setToken(token);
  }

  get hasToken(): boolean {
    return this.client.hasToken;
  }

  /** `GET /api/health` — public, no authentication required. */
  health(options?: RequestOptions): Promise<HealthResponse> {
    return this.client.get<HealthResponse>('/api/health', options);
  }

  /** `GET /api/capabilities` — requires authentication. */
  capabilities(options?: RequestOptions): Promise<CapabilitiesResponse> {
    return this.client.get<CapabilitiesResponse>('/api/capabilities', options);
  }

  /** `GET /api/mobile/scans`. */
  listScans(
    query: ListScansQuery = {},
    options?: RequestOptions
  ): Promise<MobileScanListResponse> {
    const qs = buildQuery({
      limit: query.limit,
      offset: query.offset,
      status: query.status,
      platform: query.platform,
      clientScanId: query.clientScanId,
    });
    return this.client.get<MobileScanListResponse>(
      `/api/mobile/scans${qs}`,
      options
    );
  }

  /** `GET /api/mobile/scans/{scanId}`. */
  getScan(scanId: number, options?: RequestOptions): Promise<MobileScan> {
    return this.client.get<MobileScan>(
      `/api/mobile/scans/${encodeURIComponent(scanId)}`,
      options
    );
  }

  /** `GET /api/mobile/scans/{scanId}/assets`. */
  listAssets(
    scanId: number,
    query: ListAssetsQuery = {},
    options?: RequestOptions
  ): Promise<MobileAssetListResponse> {
    const qs = buildQuery({
      limit: query.limit,
      offset: query.offset,
      q: query.q,
      searchIn: query.searchIn,
      uploadState: query.uploadState,
      extension: query.extension,
      minSizeBytes: query.minSizeBytes,
      maxSizeBytes: query.maxSizeBytes,
      sort: query.sort,
      order: query.order,
    });
    return this.client.get<MobileAssetListResponse>(
      `/api/mobile/scans/${encodeURIComponent(scanId)}/assets${qs}`,
      options
    );
  }

  /** `GET /api/mobile/scans/{scanId}/assets/{assetId}` (asset + content summary). */
  getAsset(
    scanId: number,
    assetId: number,
    options?: RequestOptions
  ): Promise<MobileAssetDetail> {
    return this.client.get<MobileAssetDetail>(
      `/api/mobile/scans/${encodeURIComponent(scanId)}/assets/${encodeURIComponent(assetId)}`,
      options
    );
  }

  /** `GET /api/mobile/scans/{scanId}/assets/{assetId}/content`. */
  getAssetContent(
    scanId: number,
    assetId: number,
    query: GetAssetContentQuery = {},
    options?: RequestOptions
  ): Promise<MobileAssetContent> {
    const qs = buildQuery({ maxCharacters: query.maxCharacters });
    return this.client.get<MobileAssetContent>(
      `/api/mobile/scans/${encodeURIComponent(scanId)}/assets/${encodeURIComponent(assetId)}/content${qs}`,
      options
    );
  }

  /** `GET /api/mobile/scans/{scanId}/duplicates`. */
  listDuplicates(
    scanId: number,
    query: ListDuplicatesQuery = {},
    options?: RequestOptions
  ): Promise<MobileDuplicateListResponse> {
    const qs = buildQuery({
      limit: query.limit,
      offset: query.offset,
      includeAssets: query.includeAssets,
      minFileCount: query.minFileCount,
    });
    return this.client.get<MobileDuplicateListResponse>(
      `/api/mobile/scans/${encodeURIComponent(scanId)}/duplicates${qs}`,
      options
    );
  }
}
