/**
 * Low-level HTTP client for the Digital Junk AI Python backend.
 *
 * This client talks to the FastAPI service in `api/`. It supports bearer
 * authentication, GET/POST/DELETE, per-request headers, and parses the
 * backend's uniform error envelope (`{"error": {"code", "message"}}`).
 *
 * Security notes:
 *   - The bearer token is sent only in the `Authorization` header.
 *   - The token is never logged and never included in error objects.
 *   - No token is persisted here; storage is the caller's responsibility.
 *
 * Desktop callers use the existing GET/POST surface unchanged. The richer
 * methods are used by the mobile client only.
 */

export interface ApiErrorBody {
  code: string;
  message: string;
  details?: unknown;
}

export class ApiError extends Error {
  readonly status: number;
  readonly endpoint: string;
  /** Machine-readable backend error code, when the server supplied one. */
  readonly code: string | null;
  /** Optional structured details (e.g. validation errors). */
  readonly details: unknown;

  constructor(
    message: string,
    status: number,
    endpoint: string,
    code: string | null = null,
    details: unknown = null
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.endpoint = endpoint;
    this.code = code;
    this.details = details;
  }

  /** True for HTTP 401/403 responses (missing or rejected credentials). */
  get isAuthError(): boolean {
    return this.status === 401 || this.status === 403;
  }

  /** True when no HTTP response was received (DNS, timeout, offline). */
  get isNetworkError(): boolean {
    return this.status === 0;
  }
}

export interface ApiClientOptions {
  baseUrl: string;
  timeoutMs?: number;
  /**
   * Optional bearer token. When present it is attached to every request.
   * Never persisted or logged by this module.
   */
  token?: string | null;
}

export interface RequestOptions {
  /** Additional headers merged over the client defaults. */
  headers?: Record<string, string>;
  /** Override the client-wide timeout for a single request. */
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 20_000;

function parseErrorBody(payload: unknown): ApiErrorBody | null {
  if (typeof payload !== 'object' || payload === null) {
    return null;
  }
  const error = (payload as { error?: unknown }).error;
  if (typeof error !== 'object' || error === null) {
    return null;
  }
  const { code, message, details } = error as {
    code?: unknown;
    message?: unknown;
    details?: unknown;
  };
  if (typeof code !== 'string' || typeof message !== 'string') {
    return null;
  }
  return { code, message, details };
}

export class ApiClient {
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private token: string | null;

  constructor({ baseUrl, timeoutMs = DEFAULT_TIMEOUT_MS, token = null }: ApiClientOptions) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.timeoutMs = timeoutMs;
    this.token = token ?? null;
  }

  get enabled(): boolean {
    return this.baseUrl.length > 0;
  }

  /** Replace the bearer token used for subsequent requests. */
  setToken(token: string | null): void {
    this.token = token || null;
  }

  /** True when a bearer token is currently configured (value not exposed). */
  get hasToken(): boolean {
    return this.token !== null;
  }

  private buildHeaders(init?: RequestInit): Record<string, string> {
    const headers: Record<string, string> = {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      ...((init?.headers as Record<string, string> | undefined) ?? {}),
    };

    if (this.token) {
      headers.Authorization = `Bearer ${this.token}`;
    }

    return headers;
  }

  private async request<T>(
    path: string,
    init?: RequestInit,
    options?: RequestOptions
  ): Promise<T> {
    const controller = new AbortController();
    const timeoutMs = options?.timeoutMs ?? this.timeoutMs;
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}${path}`, {
        ...init,
        signal: controller.signal,
        headers: {
          ...this.buildHeaders(init),
          ...(options?.headers ?? {}),
        },
      });
    } catch (error) {
      clearTimeout(timer);
      // Network failures never carry the request (or its token) in the message.
      const message =
        error instanceof Error && error.name === 'AbortError'
          ? `Request timed out after ${timeoutMs}ms`
          : 'Network request failed';
      throw new ApiError(message, 0, path);
    }

    try {
      if (!response.ok) {
        const body = await this.readJson(response);
        const parsed = parseErrorBody(body);
        throw new ApiError(
          parsed?.message ?? `Request failed with status ${response.status}`,
          response.status,
          path,
          parsed?.code ?? null,
          parsed?.details ?? null
        );
      }

      if (response.status === 204) {
        return undefined as T;
      }

      return (await response.json()) as T;
    } catch (error) {
      if (error instanceof ApiError) {
        throw error;
      }
      throw new ApiError(
        error instanceof Error ? error.message : 'Failed to parse response',
        response.status,
        path
      );
    } finally {
      clearTimeout(timer);
    }
  }

  private async readJson(response: Response): Promise<unknown> {
    try {
      return await response.json();
    } catch {
      return null;
    }
  }

  get<T>(path: string, options?: RequestOptions): Promise<T> {
    return this.request<T>(path, { method: 'GET' }, options);
  }

  post<T>(path: string, body: unknown, options?: RequestOptions): Promise<T> {
    return this.request<T>(
      path,
      {
        method: 'POST',
        body: body === undefined ? undefined : JSON.stringify(body),
      },
      options
    );
  }

  delete<T>(path: string, options?: RequestOptions): Promise<T> {
    return this.request<T>(path, { method: 'DELETE' }, options);
  }
}
