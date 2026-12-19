/**
 * Android/iOS device file discovery for the mobile scanner.
 *
 * Access model:
 *   - The user explicitly picks a folder through the system SAF picker on
 *     Android (`Directory.pickDirectoryAsync`, which submits
 *     ACTION_OPEN_DOCUMENT_TREE and takes a persistable read grant) or the
 *     document picker on iOS. No broad storage permission is requested and the
 *     app never claims to scan the whole device.
 *   - Only files inside the picked folder (and its nested folders) are read.
 *
 * Privacy model:
 *   - Local `content://`/`file://` URIs live only in `local` structures on this
 *     device. `DeviceFileMetadata` contains no URI and is the only shape that
 *     may reach the API layer.
 *
 * Hashing model:
 *   - `File.digest('SHA-256')` streams the file natively (64 KiB buffers in the
 *     SDK implementation), so large files are never loaded into JS memory.
 *   - The native digest call cannot be interrupted; cancellation is cooperative
 *     between files and directory entries.
 *
 * Size limitation (M1):
 *   - Expo SDK 58 exposes `File.size` as a non-null number and the Android
 *     implementation returns `file.size ?: 0` (see `FileSystemModule.kt`), while
 *     SAF reports `documentFile.length() ?: 0`. A provider that cannot report a
 *     size is therefore indistinguishable from a genuine zero-byte file, so this
 *     module treats `0` as a real size and does not try to detect "unknown".
 */

import { Directory, File } from 'expo-file-system';
import { uuid } from 'expo';

import {
  buildDeviceFileMetadata,
  nextClientAssetId,
  normalizeDeviceTimestamp,
  normalizeMimeType,
  normalizeSizeBytes,
  resolveDiscoveryCompletion,
  traverseDirectoryTree,
  type DeviceFileMetadata,
  type MetadataFailureReason,
  type TraversalOptions,
  type TraversalSkip,
  type TreeEntry,
  type TreeReader,
} from './deviceFileMetadata';

/** A local-only reference. Never serialise this into an API payload. */
export interface LocalFileReference {
  /** URI granted by the picker; only valid while the grant persists. */
  uri: string;
  /** Path relative to the picked folder, used for local display only. */
  relativePath: string;
}

export interface DiscoveredAsset {
  metadata: DeviceFileMetadata;
  /** LOCAL ONLY. Must not be sent to the server. */
  local: LocalFileReference;
}

export type DiscoveryFailureReason =
  | MetadataFailureReason
  | 'unreadable_metadata'
  | 'hash_failed'
  | 'hash_unsupported';

export interface DiscoveryFailure {
  label: string;
  /** LOCAL ONLY relative path. */
  relativePath: string;
  reason: DiscoveryFailureReason;
  message: string;
}

export interface DeviceDiscoveryResult {
  /** LOCAL ONLY: the picked folder URI. */
  folderUri: string;
  /** LOCAL ONLY: display name of the picked folder, when available. */
  folderLabel: string;
  assets: DiscoveredAsset[];
  failures: DiscoveryFailure[];
  skipped: TraversalSkip[];
  directoriesVisited: number;
  hashedFiles: number;
  truncated: boolean;
}

export type PickFolderOutcome =
  | { status: 'picked'; directory: Directory }
  | { status: 'cancelled' }
  | { status: 'unavailable'; message: string };

export type DeviceDiscoveryOutcome =
  | { status: 'completed'; result: DeviceDiscoveryResult }
  | { status: 'cancelled' }
  | { status: 'unavailable'; message: string };

export interface DiscoveryOptions extends TraversalOptions {
  onProgress?: (processed: number, total: number) => void;
}

/**
 * True when a picker rejection means the user dismissed the sheet rather than a
 * genuine failure. The SDK reports `ERR_PICKER_CANCELLED` on Android and
 * `ERR_FILE_PICKING_CANCELLED` on iOS; both are matched case-insensitively.
 */
export function isPickerCancellation(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return false;
  }
  const candidate = error as { code?: unknown; message?: unknown };
  const code = typeof candidate.code === 'string' ? candidate.code : '';
  const message = typeof candidate.message === 'string' ? candidate.message : '';
  if (/CANCEL/i.test(code)) {
    return true;
  }
  return /cancel/i.test(message);
}

/** Opens the system folder picker. Never requests broad storage access. */
export async function pickScanFolder(): Promise<PickFolderOutcome> {
  try {
    const directory = await Directory.pickDirectoryAsync();
    return { status: 'picked', directory };
  } catch (error) {
    if (isPickerCancellation(error)) {
      return { status: 'cancelled' };
    }
    return {
      status: 'unavailable',
      message: 'The folder picker is unavailable on this platform.',
    };
  }
}

function createTreeReader(): TreeReader<File, Directory> {
  return {
    list(directory: Directory): TreeEntry<File, Directory>[] {
      return directory.list().map((item) => {
        if (item instanceof Directory) {
          return { kind: 'directory', name: item.name, directory: item };
        }
        if (item instanceof File) {
          return { kind: 'file', name: item.name, file: item };
        }
        return { kind: 'other', name: '' };
      });
    },
  };
}

/**
 * Hash a file with the SDK's streaming SHA-256 implementation and validate the
 * digest shape. Returns a tagged outcome rather than throwing, so the caller can
 * record a per-file failure without aborting discovery.
 */
async function hashFile(file: File): Promise<HashOutcome> {
  let digest: string;
  try {
    digest = await file.digest('SHA-256');
  } catch {
    return {
      ok: false,
      reason: 'hash_failed',
      message: 'SHA-256 hashing failed; the file may be unreadable or changed.',
    };
  }

  const value = typeof digest === 'string' ? digest.trim() : '';
  if (!/^[0-9a-f]{64}$/.test(value)) {
    return {
      ok: false,
      reason: 'hash_unsupported',
      message: 'The platform returned a digest that is not a 64-character SHA-256 value.',
    };
  }
  return { ok: true, sha256: value };
}

type HashOutcome =
  | { ok: true; sha256: string }
  | { ok: false; reason: 'hash_failed' | 'hash_unsupported'; message: string };

interface FileSnapshot {
  label: string;
  mimeType: string | null;
  sizeBytes: number | null;
  modifiedAtDeviceMs: number | null;
  createdAtDeviceMs: number | null;
}

/**
 * Read provider metadata. Throws when the handle cannot be inspected at all so
 * the caller reports a per-file failure instead of silently dropping the file.
 */
function readSnapshot(file: File): FileSnapshot {
  const label = file.name;
  let size: number | null = null;
  let modified: number | null = null;
  let created: number | null = null;
  let mime: string | null = null;

  try {
    // `File.size` is non-null on SDK 58; 0 is treated as a real (possibly
    // provider-unknown) size, see the module-level "Size limitation" note.
    size = normalizeSizeBytes(file.size);
  } catch {
    size = null;
  }

  try {
    // `lastModified` is the documented replacement for `modificationTime`.
    modified = normalizeDeviceTimestamp(file.lastModified);
  } catch {
    modified = null;
  }

  try {
    // SAF on Android always reports null here, which stays null (never invented).
    created = normalizeDeviceTimestamp(file.creationTime);
  } catch {
    created = null;
  }

  try {
    mime = normalizeMimeType(file.type);
  } catch {
    mime = null;
  }

  return {
    label,
    mimeType: mime,
    sizeBytes: size,
    modifiedAtDeviceMs: modified,
    createdAtDeviceMs: created,
  };
}

/**
 * Discover and hash every readable file under the picked folder.
 *
 * Traversal is depth-first over the provider's listing order. Nested folders
 * are entered (see `traverseDirectoryTree`) up to a depth and file cap; skipped
 * folders and capped branches are reported with a reason. An empty folder
 * yields `assets: []` and no failures.
 *
 * Cancellation is checked independently of file processing: if traversal was
 * cancelled, the `cancelled` outcome is returned even when no files were
 * collected, and any partial results are discarded.
 */
export async function discoverFolderFiles(
  directory: Directory,
  options: DiscoveryOptions = {}
): Promise<DeviceDiscoveryOutcome> {
  const reader = createTreeReader();

  let listing;
  try {
    listing = traverseDirectoryTree<File, Directory>(directory, reader, options);
  } catch {
    return {
      status: 'unavailable',
      message: 'The picked folder could not be listed. Re-select the folder to grant access again.',
    };
  }

  // Traversal (including an empty folder cancelled during listing) must never
  // be reported as a completed scan. Checked before the file loop so a
  // cancellation with zero files is still surfaced.
  if (resolveDiscoveryCompletion(listing.cancelled, options.isCancelled?.() ?? false) === 'cancelled') {
    return { status: 'cancelled' };
  }

  const assets: DiscoveredAsset[] = [];
  const failures: DiscoveryFailure[] = [];
  let hashedFiles = 0;

  const total = listing.files.length;
  options.onProgress?.(0, total);

  for (let index = 0; index < listing.files.length; index += 1) {
    if (options.isCancelled?.()) {
      return { status: 'cancelled' };
    }

    const entry = listing.files[index];
    const label = entry.name || 'file';

    let snapshot: FileSnapshot;
    try {
      snapshot = readSnapshot(entry.file);
    } catch {
      failures.push({
        label,
        relativePath: entry.relativePath,
        reason: 'unreadable_metadata',
        message: 'File metadata could not be read with the granted permission.',
      });
      options.onProgress?.(index + 1, total);
      continue;
    }

    const hash = await hashFile(entry.file);
    if (!hash.ok) {
      failures.push({
        label: snapshot.label || label,
        relativePath: entry.relativePath,
        reason: hash.reason,
        message: hash.message,
      });
      options.onProgress?.(index + 1, total);
      continue;
    }
    hashedFiles += 1;

    let clientAssetId: string;
    try {
      clientAssetId = nextClientAssetId(() => uuid.v4());
    } catch {
      failures.push({
        label: snapshot.label || label,
        relativePath: entry.relativePath,
        reason: 'invalid_client_asset_id',
        message: 'A local asset identifier could not be generated.',
      });
      options.onProgress?.(index + 1, total);
      continue;
    }

    const built = buildDeviceFileMetadata({
      clientAssetId,
      label: snapshot.label,
      mimeType: snapshot.mimeType,
      sizeBytes: snapshot.sizeBytes,
      sha256: hash.sha256,
      modifiedAtDeviceMs: snapshot.modifiedAtDeviceMs,
      createdAtDeviceMs: snapshot.createdAtDeviceMs,
    });

    if (!built.ok) {
      failures.push({
        label: snapshot.label || label,
        relativePath: entry.relativePath,
        reason: built.reason,
        message: built.message,
      });
      options.onProgress?.(index + 1, total);
      continue;
    }

    assets.push({
      metadata: built.metadata,
      local: { uri: entry.file.uri, relativePath: entry.relativePath },
    });
    options.onProgress?.(index + 1, total);
  }

  // Final completion decision: a cancellation that flips true after the last
  // per-iteration check but before this return must still discard the results.
  if (resolveDiscoveryCompletion(false, options.isCancelled?.() ?? false) === 'cancelled') {
    return { status: 'cancelled' };
  }

  return {
    status: 'completed',
    result: {
      folderUri: directory.uri,
      folderLabel: directory.name,
      assets,
      failures,
      skipped: listing.skipped,
      directoriesVisited: listing.directoriesVisited,
      hashedFiles,
      truncated: listing.truncated,
    },
  };
}
