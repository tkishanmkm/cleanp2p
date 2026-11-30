'use client';

const KEY_PATTERN = /^[A-Za-z0-9._:-]{16,128}$/;
const STORAGE_KEY_PATTERN = /^pax:idem:v1:[a-z0-9-]{1,48}$/;

interface StoredAttempt {
  fingerprintHash: string;
  key: string;
}

async function hashFingerprint(fingerprint: string): Promise<string> {
  if (typeof fingerprint !== 'string' || fingerprint.length === 0 || fingerprint.length > 4096) {
    throw new Error('A valid idempotency request fingerprint is required.');
  }

  if (!globalThis.crypto?.subtle || typeof TextEncoder === 'undefined') {
    throw new Error('Secure retry-key storage is unavailable in this browser.');
  }

  const bytes = new TextEncoder().encode(fingerprint);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (value) => value.toString(16).padStart(2, '0')).join('');
}

/**
 * Keep one active retry key per operation and browser tab.
 *
 * The raw fingerprint (which may contain a recipient identifier) is never
 * stored. A SHA-256 digest selects the existing key for an unchanged request;
 * changing any fingerprint field rotates the key before the next request.
 */
export async function getOrCreateSessionIdempotencyKey(
  storageKey: string,
  fingerprint: string,
): Promise<string> {
  if (!STORAGE_KEY_PATTERN.test(storageKey)) {
    throw new Error('Invalid idempotency storage namespace.');
  }

  const fingerprintHash = await hashFingerprint(fingerprint);

  let storage: Storage;
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) {
      throw new Error('Session storage is unavailable.');
    }
    storage = window.sessionStorage;
  } catch {
    throw new Error('Secure retry-key storage is unavailable. Please enable session storage and retry.');
  }

  try {
    const raw = storage.getItem(storageKey);
    if (raw) {
      const existing = JSON.parse(raw) as Partial<StoredAttempt>;
      if (
        existing.fingerprintHash === fingerprintHash &&
        typeof existing.key === 'string' &&
        KEY_PATTERN.test(existing.key)
      ) {
        return existing.key;
      }
    }

    const key = globalThis.crypto.randomUUID();
    if (!KEY_PATTERN.test(key)) {
      throw new Error('Unable to create a valid idempotency key.');
    }

    storage.setItem(storageKey, JSON.stringify({ fingerprintHash, key } satisfies StoredAttempt));
    return key;
  } catch (error) {
    if (error instanceof Error && error.message.includes('idempotency key')) throw error;
    throw new Error('Unable to persist the retry key. The financial request was not sent.');
  }
}

/** Clear only the key that just succeeded; do not remove a newer changed-intent key. */
export function clearSessionIdempotencyKey(storageKey: string, expectedKey: string): void {
  if (!STORAGE_KEY_PATTERN.test(storageKey) || !KEY_PATTERN.test(expectedKey)) return;

  try {
    const raw = window.sessionStorage.getItem(storageKey);
    if (!raw) return;
    const stored = JSON.parse(raw) as Partial<StoredAttempt>;
    if (stored.key === expectedKey) {
      window.sessionStorage.removeItem(storageKey);
    }
  } catch {
    // Clearing a completed request key is best-effort; retaining it only leads
    // to a harmless server-confirmed idempotent replay, never another debit.
  }
}
