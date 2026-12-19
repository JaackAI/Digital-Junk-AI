import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  buildDeviceFileMetadata,
  deriveExtension,
  isValidClientAssetId,
  isValidSha256,
  nextClientAssetId,
  normalizeDeviceTimestamp,
  normalizeLabel,
  normalizeMimeType,
  normalizeSizeBytes,
  resolveDiscoveryCompletion,
  traverseDirectoryTree,
  DEFAULT_MAX_DEPTH,
  DEFAULT_MAX_FILES,
  type TreeEntry,
  type TreeReader,
} from '../deviceFileMetadata.ts';

const ID = '3f2b1c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
const HASH = 'a'.repeat(64);

/* ------------------------------- extensions ------------------------------- */

test('deriveExtension returns lowercase dot extension', () => {
  assert.equal(deriveExtension('Report.PDF'), '.pdf');
  assert.equal(deriveExtension('archive.tar.gz'), '.gz');
  assert.equal(deriveExtension('photo.JPG'), '.jpg');
});

test('deriveExtension rejects missing, leading-dot and unsafe extensions', () => {
  assert.equal(deriveExtension('README'), null);
  assert.equal(deriveExtension('.gitignore'), null);
  assert.equal(deriveExtension('trailing.'), null);
  assert.equal(deriveExtension('weird.a-b'), null);
  assert.equal(deriveExtension('long.abcdefghijklmnop'), null);
  assert.equal(deriveExtension('space. file'), null);
});

/* ------------------------------- MIME types ------------------------------- */

test('normalizeMimeType accepts standard and lowercases', () => {
  assert.equal(normalizeMimeType('Image/JPEG'), 'image/jpeg');
  assert.equal(normalizeMimeType('text/plain; charset=utf-8'), 'text/plain');
  assert.equal(normalizeMimeType('application/pdf'), 'application/pdf');
  assert.equal(normalizeMimeType('image/svg+xml'), 'image/svg+xml');
});

test('normalizeMimeType rejects empty, extension-like and malformed values', () => {
  assert.equal(normalizeMimeType(''), null);
  assert.equal(normalizeMimeType(null), null);
  assert.equal(normalizeMimeType(undefined), null);
  assert.equal(normalizeMimeType('PDF'), null);
  assert.equal(normalizeMimeType('application/'), null);
  assert.equal(normalizeMimeType('/pdf'), null);
  assert.equal(normalizeMimeType('image//jpeg'), null);
  assert.equal(normalizeMimeType(`${'a'.repeat(260)}/pdf`), null);
});

/* --------------------------------- labels --------------------------------- */

test('normalizeLabel trims and accepts normal names', () => {
  assert.equal(normalizeLabel('  report.pdf  '), 'report.pdf');
  assert.equal(normalizeLabel('notes.txt'), 'notes.txt');
});

test('normalizeLabel rejects empty, path separators and control characters', () => {
  assert.equal(normalizeLabel(''), null);
  assert.equal(normalizeLabel('   '), null);
  assert.equal(normalizeLabel('dir/file.txt'), null);
  assert.equal(normalizeLabel('dir\\file.txt'), null);
  assert.equal(normalizeLabel('file\u0000.txt'), null);
  assert.equal(normalizeLabel('x'.repeat(256)), null);
  assert.equal(normalizeLabel(undefined), null);
});

/* ---------------------------------- hash ---------------------------------- */

test('isValidSha256 accepts exactly 64 lowercase hex characters', () => {
  assert.equal(isValidSha256(HASH), true);
  assert.equal(isValidSha256('0123456789abcdef'.repeat(4)), true);
});

test('isValidSha256 rejects uppercase, short, long and non-hex values', () => {
  assert.equal(isValidSha256(HASH.toUpperCase()), false);
  assert.equal(isValidSha256(HASH.slice(0, 63)), false);
  assert.equal(isValidSha256(`${HASH}a`), false);
  assert.equal(isValidSha256('g'.repeat(64)), false);
  assert.equal(isValidSha256(null), false);
});

/* ------------------------------ identifiers ------------------------------- */

test('isValidClientAssetId accepts UUID v4 only', () => {
  assert.equal(isValidClientAssetId(ID), true);
  assert.equal(isValidClientAssetId('3f2b1c4d-5e6f-1a7b-8c9d-0e1f2a3b4c5d'), false);
  assert.equal(isValidClientAssetId('not-a-uuid'), false);
});

test('nextClientAssetId normalises generator output and rejects bad values', () => {
  assert.equal(nextClientAssetId(() => ID.toUpperCase()), ID);
  assert.throws(() => nextClientAssetId(() => 'bad'));
  assert.throws(() => nextClientAssetId(() => ''));
});

/* -------------------------------- timestamps ------------------------------- */

test('normalizeDeviceTimestamp keeps positive integers only', () => {
  assert.equal(normalizeDeviceTimestamp(1_700_000_000_000), 1_700_000_000_000);
  assert.equal(normalizeDeviceTimestamp(0), null);
  assert.equal(normalizeDeviceTimestamp(-1), null);
  assert.equal(normalizeDeviceTimestamp(1.5), null);
  assert.equal(normalizeDeviceTimestamp(null), null);
  assert.equal(normalizeDeviceTimestamp(Number.MAX_SAFE_INTEGER + 2), null);
});

test('normalizeSizeBytes keeps zero and positive integers', () => {
  assert.equal(normalizeSizeBytes(0), 0);
  assert.equal(normalizeSizeBytes(2048), 2048);
  assert.equal(normalizeSizeBytes(-1), null);
  assert.equal(normalizeSizeBytes(1.2), null);
  assert.equal(normalizeSizeBytes('12'), null);
});

/* ------------------------------ metadata build ---------------------------- */

test('buildDeviceFileMetadata produces API-safe metadata with no URI', () => {
  const built = buildDeviceFileMetadata({
    clientAssetId: ID,
    label: 'Holiday.JPG',
    mimeType: 'image/jpeg',
    sizeBytes: 1234,
    sha256: HASH,
    modifiedAtDeviceMs: 1_700_000_000_000,
    createdAtDeviceMs: null,
  });
  assert.equal(built.ok, true);
  if (!built.ok) return;
  assert.deepEqual(built.metadata, {
    clientAssetId: ID,
    label: 'Holiday.JPG',
    extension: '.jpg',
    mimeType: 'image/jpeg',
    sizeBytes: 1234,
    sha256: HASH,
    modifiedAtDeviceMs: 1_700_000_000_000,
    createdAtDeviceMs: null,
  });
  assert.equal('uri' in built.metadata, false);
});

test('buildDeviceFileMetadata reports each failure reason', () => {
  const base = {
    clientAssetId: ID,
    label: 'file.txt',
    mimeType: null,
    sizeBytes: 1,
    sha256: HASH,
    modifiedAtDeviceMs: null,
    createdAtDeviceMs: null,
  };
  const idFail = buildDeviceFileMetadata({ ...base, clientAssetId: 'bad' });
  assert.equal(idFail.ok, false);
  if (!idFail.ok) assert.equal(idFail.reason, 'invalid_client_asset_id');

  const labelFail = buildDeviceFileMetadata({ ...base, label: 'a/b' });
  assert.equal(labelFail.ok, false);
  if (!labelFail.ok) assert.equal(labelFail.reason, 'invalid_label');

  const sizeFail = buildDeviceFileMetadata({ ...base, sizeBytes: null });
  assert.equal(sizeFail.ok, false);
  if (!sizeFail.ok) assert.equal(sizeFail.reason, 'size_unavailable');

  const hashFail = buildDeviceFileMetadata({ ...base, sha256: 'xyz' });
  assert.equal(hashFail.ok, false);
  if (!hashFail.ok) assert.equal(hashFail.reason, 'hash_invalid');
});

test('metadata failures never contain a filesystem path', () => {
  const result = buildDeviceFileMetadata({
    clientAssetId: ID,
    label: '/etc/passwd',
    mimeType: null,
    sizeBytes: 1,
    sha256: HASH,
    modifiedAtDeviceMs: null,
    createdAtDeviceMs: null,
  });
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.message.includes('/etc/passwd'), false);
    assert.equal(result.message.includes('content://'), false);
  }
});

/* --------------------------- directory traversal -------------------------- */

interface FakeFile {
  name: string;
}
type FakeDir = string;

function makeReader(
  tree: Record<string, TreeEntry<FakeFile, FakeDir>[]>,
  unreadable: string[] = []
): TreeReader<FakeFile, FakeDir> {
  return {
    list(directory) {
      if (unreadable.includes(directory)) {
        throw new Error('denied');
      }
      return tree[directory] ?? [];
    },
  };
}

const fileEntry = (name: string): TreeEntry<FakeFile, FakeDir> => ({
  kind: 'file',
  name,
  file: { name },
});
const dirEntry = (name: string, dir: FakeDir): TreeEntry<FakeFile, FakeDir> => ({
  kind: 'directory',
  name,
  directory: dir,
});

test('traverseDirectoryTree collects nested files with relative paths', () => {
  const reader = makeReader({
    root: [fileEntry('a.txt'), dirEntry('sub', 'sub')],
    sub: [fileEntry('b.txt'), dirEntry('deep', 'deep')],
    deep: [fileEntry('c.txt')],
  });
  const result = traverseDirectoryTree('root', reader);
  assert.deepEqual(
    result.files.map((f) => f.relativePath),
    ['a.txt', 'sub/b.txt', 'sub/deep/c.txt']
  );
  assert.equal(result.directoriesVisited, 3);
  assert.equal(result.skipped.length, 0);
  assert.equal(result.truncated, false);
});

test('traverseDirectoryTree reports unreadable directories without dropping siblings', () => {
  const reader = makeReader(
    {
      root: [dirEntry('blocked', 'blocked'), fileEntry('ok.txt')],
      blocked: [],
    },
    ['blocked']
  );
  const result = traverseDirectoryTree('root', reader);
  assert.deepEqual(result.files.map((f) => f.name), ['ok.txt']);
  assert.equal(result.skipped.length, 1);
  assert.equal(result.skipped[0].reason, 'unreadable_directory');
  assert.equal(result.skipped[0].relativePath, 'blocked');
});

test('traverseDirectoryTree handles empty directories', () => {
  const result = traverseDirectoryTree('root', makeReader({ root: [] }));
  assert.deepEqual(result.files, []);
  assert.deepEqual(result.skipped, []);
  assert.equal(result.directoriesVisited, 1);
});

test('traverseDirectoryTree honours the depth cap and reports skipped branches', () => {
  const reader = makeReader({
    root: [dirEntry('one', 'one')],
    one: [dirEntry('two', 'two')],
    two: [fileEntry('deep.txt')],
  });
  const result = traverseDirectoryTree('root', reader, { maxDepth: 1 });
  assert.deepEqual(result.files, []);
  assert.equal(result.skipped.length, 1);
  assert.equal(result.skipped[0].reason, 'max_depth');
  assert.equal(result.skipped[0].relativePath, 'one/two');
});

test('traverseDirectoryTree stops at the file cap and marks truncated', () => {
  const reader = makeReader({
    root: [fileEntry('a'), fileEntry('b'), fileEntry('c')],
  });
  const result = traverseDirectoryTree('root', reader, { maxFiles: 2 });
  assert.deepEqual(result.files.map((f) => f.name), ['a', 'b']);
  assert.equal(result.truncated, true);
  assert.equal(result.skipped.at(-1)?.reason, 'max_files');
});

test('traverseDirectoryTree reports unsupported entries and cooperates with cancellation', () => {
  const reader = makeReader({
    root: [
      { kind: 'other', name: 'socket' },
      { kind: 'file', name: 'ghost' },
      fileEntry('real.txt'),
    ],
  });
  const result = traverseDirectoryTree('root', reader);
  assert.deepEqual(result.files.map((f) => f.name), ['real.txt']);
  assert.deepEqual(
    result.skipped.map((s) => s.reason),
    ['unsupported_entry', 'unsupported_entry']
  );

  let calls = 0;
  const cancelled = traverseDirectoryTree('root', reader, {
    isCancelled: () => {
      calls += 1;
      return calls > 2;
    },
  });
  assert.equal(cancelled.cancelled, true);
});

test('traversal defaults are bounded', () => {
  assert.equal(DEFAULT_MAX_DEPTH, 8);
  assert.equal(DEFAULT_MAX_FILES, 2000);
});

/* ------------------------------ cancellation ------------------------------ */

test('cancellation during listing before any file is discovered', () => {
  const result = traverseDirectoryTree('root', makeReader({ root: [fileEntry('a.txt')] }), {
    isCancelled: () => true,
  });
  assert.deepEqual(result.files, []);
  assert.equal(result.cancelled, true);
  assert.equal(result.directoriesVisited, 0);
});

test('cancellation of an empty directory is reported as cancelled', () => {
  const result = traverseDirectoryTree('root', makeReader({ root: [] }), {
    isCancelled: () => true,
  });
  assert.deepEqual(result.files, []);
  assert.equal(result.cancelled, true);
});

test('cancellation after files are discovered but before processing completes', () => {
  let calls = 0;
  const result = traverseDirectoryTree(
    'root',
    makeReader({ root: [fileEntry('a'), fileEntry('b'), fileEntry('c')] }),
    {
      isCancelled: () => {
        calls += 1;
        // Allow the initial visit check and the first entry, then cancel.
        return calls > 2;
      },
    }
  );
  assert.equal(result.cancelled, true);
  // Partial discovery is retained by the traversal primitive; the device
  // service discards it and returns the `cancelled` outcome.
  assert.ok(result.files.length < 3);
});

test('normal empty-directory completion is not cancelled', () => {
  const result = traverseDirectoryTree('root', makeReader({ root: [] }), {
    isCancelled: () => false,
  });
  assert.deepEqual(result.files, []);
  assert.deepEqual(result.skipped, []);
  assert.equal(result.cancelled, false);
  assert.equal(result.truncated, false);
  assert.equal(result.directoriesVisited, 1);
});

/* --------------------- discovery completion resolution -------------------- */

test('resolveDiscoveryCompletion treats any cancellation as cancelled', () => {
  assert.equal(resolveDiscoveryCompletion(true, false), 'cancelled');
  assert.equal(resolveDiscoveryCompletion(false, true), 'cancelled');
  assert.equal(resolveDiscoveryCompletion(true, true), 'cancelled');
});

test('resolveDiscoveryCompletion returns completed only when nothing cancelled', () => {
  assert.equal(resolveDiscoveryCompletion(false, false), 'completed');
});

test('cancellation flipping true after the last processing check wins the final decision', () => {
  // Mirrors the service's final guard: traversal already finished
  // (traversalCancelled = false), but isCancelled() only becomes true after the
  // per-file loop has run. The last call represents the final completion check.
  const checks = [false, false, true];
  let call = 0;
  const isCancelled = () => checks[call++] ?? true;

  // Per-iteration checks pass...
  assert.equal(isCancelled(), false);
  assert.equal(isCancelled(), false);
  // ...then the final guard observes the late cancellation.
  assert.equal(resolveDiscoveryCompletion(false, isCancelled()), 'cancelled');
});


