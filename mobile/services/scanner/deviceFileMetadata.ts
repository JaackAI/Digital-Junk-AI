/**
 * Pure metadata and traversal logic for device file discovery.
 *
 * This module deliberately imports nothing native so it can be unit-tested
 * outside React Native. It never accepts or produces filesystem URIs: the
 * server-safe metadata below is the only shape that may be sent to the API.
 */

/** Metadata that is safe to place in a mobile asset ingestion payload. */
export interface DeviceFileMetadata {
  clientAssetId: string;
  label: string;
  extension: string | null;
  mimeType: string | null;
  sizeBytes: number;
  sha256: string;
  modifiedAtDeviceMs: number | null;
  createdAtDeviceMs: number | null;
}

export interface RawDeviceFileMetadata {
  clientAssetId: string;
  label: string;
  mimeType: string | null;
  sizeBytes: number | null;
  sha256: string;
  modifiedAtDeviceMs: number | null;
  createdAtDeviceMs: number | null;
}

export type MetadataFailureReason =
  | 'invalid_client_asset_id'
  | 'invalid_label'
  | 'size_unavailable'
  | 'hash_invalid';

export type MetadataBuildResult =
  | { ok: true; metadata: DeviceFileMetadata }
  | { ok: false; reason: MetadataFailureReason; message: string };

const EXTENSION_RE = /^\.[a-z0-9]{1,15}$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
const CLIENT_ASSET_ID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const MIME_RE = /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/;
const CONTROL_RE = /[\u0000-\u001f\u007f]/;

const MAX_LABEL_LENGTH = 255;
const MAX_MIME_LENGTH = 255;

/** Lowercase extension including the dot, or `null` when not a safe extension. */
export function deriveExtension(label: string): string | null {
  const lastDot = label.lastIndexOf('.');
  if (lastDot <= 0 || lastDot === label.length - 1) {
    return null;
  }
  const candidate = label.slice(lastDot).toLowerCase();
  return EXTENSION_RE.test(candidate) ? candidate : null;
}

/**
 * Normalises a provider-reported MIME type. Empty, malformed or excessively
 * long values become `null`; nothing is inferred from the file name.
 */
export function normalizeMimeType(value: string | null | undefined): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const base = value.split(';')[0].trim().toLowerCase();
  if (!base || base.length > MAX_MIME_LENGTH) {
    return null;
  }
  return MIME_RE.test(base) ? base : null;
}

/** Display-only file name, or `null` when it cannot be sent to the API safely. */
export function normalizeLabel(value: string | null | undefined): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const text = value.trim();
  if (!text || text.length > MAX_LABEL_LENGTH) {
    return null;
  }
  if (CONTROL_RE.test(text) || text.includes('/') || text.includes('\\')) {
    return null;
  }
  return text;
}

/** True only for exactly 64 lowercase hexadecimal characters. */
export function isValidSha256(value: unknown): value is string {
  return typeof value === 'string' && SHA256_RE.test(value);
}

/** True only for opaque UUID-v4 identifiers used as `clientAssetId`. */
export function isValidClientAssetId(value: unknown): value is string {
  return typeof value === 'string' && CLIENT_ASSET_ID_RE.test(value);
}

/**
 * Wraps an injected random UUID generator and validates its output. The device
 * service passes the platform UUID-v4 generator; tests pass a stub.
 */
export function nextClientAssetId(generate: () => string): string {
  const candidate = generate();
  const value = typeof candidate === 'string' ? candidate.trim().toLowerCase() : '';
  if (!isValidClientAssetId(value)) {
    throw new Error('Generated clientAssetId is not a UUID v4 value.');
  }
  return value;
}

/**
 * Epoch milliseconds reported by the device, or `null` when unknown. A zero or
 * negative value is treated as unknown rather than as a real instant.
 */
export function normalizeDeviceTimestamp(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    return null;
  }
  if (value <= 0 || value > Number.MAX_SAFE_INTEGER) {
    return null;
  }
  return value;
}

export function normalizeSizeBytes(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    return null;
  }
  if (value < 0 || value > Number.MAX_SAFE_INTEGER) {
    return null;
  }
  return value;
}

/**
 * Builds the API-safe metadata object from already-hashed, device-reported
 * values. Failures carry a fixed message and never contain the local URI.
 */
export function buildDeviceFileMetadata(raw: RawDeviceFileMetadata): MetadataBuildResult {
  const clientAssetId =
    typeof raw.clientAssetId === 'string' ? raw.clientAssetId.trim().toLowerCase() : '';
  if (!isValidClientAssetId(clientAssetId)) {
    return {
      ok: false,
      reason: 'invalid_client_asset_id',
      message: 'Asset identifier was not a valid opaque identifier.',
    };
  }

  const label = normalizeLabel(raw.label);
  if (label === null) {
    return {
      ok: false,
      reason: 'invalid_label',
      message: 'File name is empty, too long or contains unsupported characters.',
    };
  }

  const sizeBytes = normalizeSizeBytes(raw.sizeBytes);
  if (sizeBytes === null) {
    return {
      ok: false,
      reason: 'size_unavailable',
      message: 'File size could not be read from the provider.',
    };
  }

  if (!isValidSha256(raw.sha256)) {
    return {
      ok: false,
      reason: 'hash_invalid',
      message: 'SHA-256 digest was not 64 lowercase hexadecimal characters.',
    };
  }

  return {
    ok: true,
    metadata: {
      clientAssetId,
      label,
      extension: deriveExtension(label),
      mimeType: normalizeMimeType(raw.mimeType),
      sizeBytes,
      sha256: raw.sha256,
      modifiedAtDeviceMs: normalizeDeviceTimestamp(raw.modifiedAtDeviceMs),
      createdAtDeviceMs: normalizeDeviceTimestamp(raw.createdAtDeviceMs),
    },
  };
}

/* -------------------------------------------------------------------------- */
/* Directory traversal                                                        */
/* -------------------------------------------------------------------------- */

export interface TreeEntry<FileHandle, DirectoryHandle> {
  kind: 'file' | 'directory' | 'other';
  name: string;
  file?: FileHandle;
  directory?: DirectoryHandle;
}

export interface TreeReader<FileHandle, DirectoryHandle> {
  list(directory: DirectoryHandle): TreeEntry<FileHandle, DirectoryHandle>[];
}

export type TraversalSkipReason =
  | 'unreadable_directory'
  | 'max_depth'
  | 'max_files'
  | 'unsupported_entry';

export interface TraversalSkip {
  /** Local-only relative path; never send this to the API. */
  relativePath: string;
  label: string;
  reason: TraversalSkipReason;
  message: string;
}

export interface TraversalOptions {
  /** Maximum directory depth below the picked folder. Defaults to 8. */
  maxDepth?: number;
  /** Maximum files collected before stopping. Defaults to 2000. */
  maxFiles?: number;
  isCancelled?: () => boolean;
}

export interface TraversedFile<FileHandle> {
  file: FileHandle;
  /** Local-only relative path; never send this to the API. */
  relativePath: string;
  name: string;
}

export interface TraversalResult<FileHandle> {
  files: TraversedFile<FileHandle>[];
  skipped: TraversalSkip[];
  directoriesVisited: number;
  truncated: boolean;
  cancelled: boolean;
}

export const DEFAULT_MAX_DEPTH = 8;
export const DEFAULT_MAX_FILES = 2000;

/**
 * Decides whether a discovery pass finished or was cancelled. Cancellation
 * always wins over completion — including when traversal was cancelled before
 * collecting any file (empty folder, or cancel during listing). This is the
 * single source of truth for the service's final outcome status.
 */
export function resolveDiscoveryCompletion(
  traversalCancelled: boolean,
  externallyCancelled: boolean
): 'cancelled' | 'completed' {
  return traversalCancelled || externallyCancelled ? 'cancelled' : 'completed';
}

function baseName(relativePath: string): string {
  const segments = relativePath.split('/').filter(Boolean);
  return segments.length > 0 ? segments[segments.length - 1] : '';
}

/**
 * Recursively walks the picked folder. Nested directories are traversed in the
 * order the provider lists them; depth and file-count caps bound runaway trees.
 * Unreadable directories and capped branches are reported, never silently
 * dropped. Cancellation is cooperative between directory entries because the
 * native directory listing call itself cannot be interrupted.
 */
export function traverseDirectoryTree<FileHandle, DirectoryHandle>(
  root: DirectoryHandle,
  reader: TreeReader<FileHandle, DirectoryHandle>,
  options: TraversalOptions = {}
): TraversalResult<FileHandle> {
  const maxDepth = options.maxDepth ?? DEFAULT_MAX_DEPTH;
  const maxFiles = options.maxFiles ?? DEFAULT_MAX_FILES;
  const isCancelled = options.isCancelled;

  const files: TraversedFile<FileHandle>[] = [];
  const skipped: TraversalSkip[] = [];
  let directoriesVisited = 0;
  let truncated = false;
  let cancelled = false;

  const visit = (directory: DirectoryHandle, depth: number, relativePath: string): void => {
    if (cancelled || truncated) {
      return;
    }
    if (isCancelled?.()) {
      cancelled = true;
      return;
    }

    directoriesVisited += 1;

    let entries: TreeEntry<FileHandle, DirectoryHandle>[];
    try {
      entries = reader.list(directory);
    } catch {
      skipped.push({
        relativePath: relativePath || '.',
        label: baseName(relativePath) || '.',
        reason: 'unreadable_directory',
        message: 'Folder could not be read with the granted permission.',
      });
      return;
    }

    for (const entry of entries) {
      if (cancelled || truncated) {
        return;
      }
      if (isCancelled?.()) {
        cancelled = true;
        return;
      }

      const name = typeof entry.name === 'string' ? entry.name : '';
      const childPath = relativePath ? `${relativePath}/${name}` : name;

      if (entry.kind === 'directory') {
        if (!entry.directory) {
          skipped.push({
            relativePath: childPath,
            label: name || '.',
            reason: 'unsupported_entry',
            message: 'Folder entry did not expose a readable directory handle.',
          });
          continue;
        }
        if (depth >= maxDepth) {
          skipped.push({
            relativePath: childPath,
            label: name || '.',
            reason: 'max_depth',
            message: `Nested folder was not entered because the depth cap (${maxDepth}) was reached.`,
          });
          continue;
        }
        visit(entry.directory, depth + 1, childPath);
        continue;
      }

      if (entry.kind === 'file') {
        if (!entry.file) {
          skipped.push({
            relativePath: childPath,
            label: name || '.',
            reason: 'unsupported_entry',
            message: 'File entry did not expose a readable file handle.',
          });
          continue;
        }
        if (files.length >= maxFiles) {
          truncated = true;
          skipped.push({
            relativePath: childPath,
            label: name || '.',
            reason: 'max_files',
            message: `Discovery stopped after the file cap (${maxFiles}) was reached.`,
          });
          return;
        }
        files.push({ file: entry.file, relativePath: childPath, name });
        continue;
      }

      skipped.push({
        relativePath: childPath,
        label: name || '.',
        reason: 'unsupported_entry',
        message: 'Entry was neither a regular file nor a folder.',
      });
    }
  };

  visit(root, 0, '');

  return { files, skipped, directoriesVisited, truncated, cancelled };
}
