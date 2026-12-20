/**
 * The only module that touches `expo-file-system` for content upload.
 *
 * Contract (verified against the installed SDK 58.0.18 source):
 *   - `File.upload(url, options)` uses `UploadType.BINARY_CONTENT` by default and
 *     streams the file natively (Android SAF `content://` included) rather than
 *     loading it into JS memory.
 *   - `options.headers` are added to the native request, which is how the bearer
 *     token and the one-time upload ticket travel.
 *   - The promise resolves with `{ status, body }` for any completed HTTP
 *     response, including non-2xx; classification is the caller's job.
 *   - `options.signal` aborts the native task (rejects with `AbortError`).
 *   - Native connect/read/write timeouts are fixed at 60 s and cannot be
 *     overridden from JS; the controller therefore bounds retries.
 *
 * Secrets: the ticket and bearer token are passed per call and never stored,
 * logged, or returned in an error object.
 */

import { File, UploadType } from 'expo-file-system';

export interface UploadTransportRequest {
  baseUrl: string;
  token: string;
  ticket: string;
  /** LOCAL ONLY. The provider URI for the file being uploaded. */
  uri: string;
  signal?: AbortSignal;
}

export interface UploadTransportResult {
  status: number;
  body: string;
}

/** Absolute upload endpoint; the ticket (not a path) identifies the asset. */
export function uploadEndpoint(baseUrl: string): string {
  return `${baseUrl.replace(/\/+$/, '')}/api/mobile/uploads`;
}

/**
 * Upload one file's exact bytes. A zero-byte file is sent as an empty binary
 * body; the server performs the normal size/hash verification and decides
 * whether there is text.
 *
 * Throws on transport failure (offline, timeout, abort). Such a throw is
 * inherently ambiguous — the server may already have committed — so callers
 * must reconcile before retrying.
 */
export async function uploadFileBytes(
  request: UploadTransportRequest
): Promise<UploadTransportResult> {
  const file = new File(request.uri);
  const result = await file.upload(uploadEndpoint(request.baseUrl), {
    httpMethod: 'POST',
    uploadType: UploadType.BINARY_CONTENT,
    headers: {
      Authorization: `Bearer ${request.token}`,
      'X-Upload-Ticket': request.ticket,
      Accept: 'application/json',
    },
    signal: request.signal,
  });
  return { status: result.status, body: result.body };
}
