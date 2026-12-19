/**
 * Durable storage for the current scan session.
 *
 * The session (including local-only URIs) lives in AsyncStorage under a
 * versioned key. Only the most recent session is kept: a new discovery replaces
 * the previous one. Reads validate the stored version and shape and never throw;
 * a malformed or unsupported record is treated as absent.
 *
 * Nothing here is sent to the backend. Callers must project assets through
 * `toMobileAssetInput` before any request.
 */

import AsyncStorage from '@react-native-async-storage/async-storage';

import { parseScanSession, serializeScanSession, type ScanSession } from './scanSession.ts';

/** Versioned key; bump the suffix only alongside `SCAN_SESSION_VERSION`. */
export const SCAN_SESSION_KEY = 'digital-junk-ai:scan-session:v1';

export interface ScanSessionStore {
  load(): Promise<ScanSession | null>;
  save(session: ScanSession): Promise<void>;
  clear(): Promise<void>;
}

/**
 * Production store backed by AsyncStorage. Writes are whole-record overwrites;
 * callers must persist before sending a batch so a crash cannot lose the
 * write-ahead state.
 */
export function createScanSessionStore(): ScanSessionStore {
  return {
    async load(): Promise<ScanSession | null> {
      try {
        const raw = await AsyncStorage.getItem(SCAN_SESSION_KEY);
        if (!raw) {
          return null;
        }
        return parseScanSession(raw);
      } catch {
        return null;
      }
    },

    async save(session: ScanSession): Promise<void> {
      await AsyncStorage.setItem(SCAN_SESSION_KEY, serializeScanSession(session));
    },

    async clear(): Promise<void> {
      await AsyncStorage.removeItem(SCAN_SESSION_KEY);
    },
  };
}

/** In-memory store for tests and previews; never persists across launches. */
export function createMemoryScanSessionStore(
  initial: ScanSession | null = null
): ScanSessionStore & { peek(): ScanSession | null } {
  let current = initial;
  return {
    async load() {
      return current;
    },
    async save(session) {
      current = session;
    },
    async clear() {
      current = null;
    },
    peek() {
      return current;
    },
  };
}
