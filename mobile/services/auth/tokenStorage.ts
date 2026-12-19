/**
 * Secure bearer-token storage backed by `expo-secure-store`.
 *
 * The backend uses a single process-wide bearer token, not per-user accounts.
 * The token is therefore a high-value secret: it is kept in the platform
 * secure store (Android Keystore-backed SharedPreferences / iOS Keychain),
 * never in AsyncStorage, and never logged.
 *
 * UI code should use `hasStoredToken()` for the configured indicator. Only
 * request wiring should call `readToken()`, and the value it returns must not
 * be placed in React state, error messages or logs.
 */

import * as SecureStore from 'expo-secure-store';

/** Keys may contain alphanumeric characters, `.`, `-` and `_`. */
const TOKEN_KEY = 'digital-junk-ai.bearer-token.v1';

export type TokenStorageFailure = 'unavailable' | 'storage_error';

export type TokenStorageResult =
  | { ok: true }
  | { ok: false; reason: TokenStorageFailure };

/** True when the platform secure store is usable (false on web/tvOS). */
export async function isTokenStorageAvailable(): Promise<boolean> {
  try {
    return await SecureStore.isAvailableAsync();
  } catch {
    return false;
  }
}

/**
 * Persist a bearer token. Blank values are rejected rather than stored.
 * The token is never logged; failures return a generic reason.
 */
export async function saveToken(token: string): Promise<TokenStorageResult> {
  const value = token.trim();
  if (value.length === 0) {
    return { ok: false, reason: 'storage_error' };
  }

  if (!(await isTokenStorageAvailable())) {
    return { ok: false, reason: 'unavailable' };
  }

  try {
    await SecureStore.setItemAsync(TOKEN_KEY, value, {
      // Do not migrate the token to another device via a backup restore.
      keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
    });
    return { ok: true };
  } catch {
    return { ok: false, reason: 'storage_error' };
  }
}

/**
 * Read the stored token for request wiring. Returns `null` when no token is
 * stored or secure storage is unavailable. The value must not be surfaced in
 * UI state, errors or logs.
 */
export async function readToken(): Promise<string | null> {
  if (!(await isTokenStorageAvailable())) {
    return null;
  }

  try {
    const value = await SecureStore.getItemAsync(TOKEN_KEY);
    return value && value.length > 0 ? value : null;
  } catch {
    return null;
  }
}

/** Presence check for UI indicators; never returns the token itself. */
export async function hasStoredToken(): Promise<boolean> {
  return (await readToken()) !== null;
}

/** Remove the stored token. Safe to call when none is stored. */
export async function clearToken(): Promise<TokenStorageResult> {
  if (!(await isTokenStorageAvailable())) {
    return { ok: false, reason: 'unavailable' };
  }

  try {
    await SecureStore.deleteItemAsync(TOKEN_KEY);
    return { ok: true };
  } catch {
    return { ok: false, reason: 'storage_error' };
  }
}
