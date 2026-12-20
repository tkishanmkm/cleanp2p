import 'server-only';

import { createHash } from 'node:crypto';

const PWNED_PASSWORDS_RANGE_URL = 'https://api.pwnedpasswords.com/range/';
const MAX_RANGE_RESPONSE_BYTES = 256 * 1024;
const REQUEST_TIMEOUT_MS = 5_000;

export class PasswordBreachLookupUnavailableError extends Error {
  constructor() {
    super('Password breach screening is temporarily unavailable.');
    this.name = 'PasswordBreachLookupUnavailableError';
  }
}

async function readBoundedRangeResponseBody(
  body: ReadableStream<Uint8Array> | null,
): Promise<string> {
  if (!body) throw new PasswordBreachLookupUnavailableError();

  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;

      totalBytes += value.byteLength;
      if (totalBytes > MAX_RANGE_RESPONSE_BYTES) {
        await reader.cancel().catch(() => undefined);
        throw new PasswordBreachLookupUnavailableError();
      }
      chunks.push(value);
    }
  } catch {
    await reader.cancel().catch(() => undefined);
    throw new PasswordBreachLookupUnavailableError();
  } finally {
    reader.releaseLock();
  }

  if (totalBytes === 0) {
    throw new PasswordBreachLookupUnavailableError();
  }

  const bytes = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new PasswordBreachLookupUnavailableError();
  }
}

export interface PasswordBreachScreeningResult {
  compromised: boolean;
  occurrences: number;
}

/**
 * Uses the HIBP Pwned Passwords range API with k-anonymity.
 * Only the first five uppercase SHA-1 hex characters leave this process;
 * the password and full digest are never transmitted or logged.
 */
export async function checkPasswordWithPwnedPasswords(
  password: string,
  fetchImpl: typeof fetch = fetch,
): Promise<PasswordBreachScreeningResult> {
  if (typeof password !== 'string' || password.length < 1 || password.length > 128) {
    throw new TypeError('Password screening received an invalid password.');
  }

  const digest = createHash('sha1').update(password, 'utf8').digest('hex').toUpperCase();
  const prefix = digest.slice(0, 5);
  const suffix = digest.slice(5);

  let response: Response;
  try {
    response = await fetchImpl(PWNED_PASSWORDS_RANGE_URL + prefix, {
      method: 'GET',
      headers: {
        Accept: 'text/plain',
        'Add-Padding': 'true',
        'User-Agent': 'CleanP2P-WayOnes-Password-Security',
      },
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    throw new PasswordBreachLookupUnavailableError();
  }

  if (!response.ok) {
    throw new PasswordBreachLookupUnavailableError();
  }

  const declaredLength = Number(response.headers.get('content-length') || 0);
  if (Number.isFinite(declaredLength) && declaredLength > MAX_RANGE_RESPONSE_BYTES) {
    throw new PasswordBreachLookupUnavailableError();
  }

  const body = await readBoundedRangeResponseBody(response.body);

  let occurrences = 0;
  for (const line of body.split(/\r?\n/)) {
    if (!line) continue;
    const separator = line.indexOf(':');
    if (separator !== 35) {
      throw new PasswordBreachLookupUnavailableError();
    }

    const candidateSuffix = line.slice(0, separator).toUpperCase();
    const countText = line.slice(separator + 1);
    if (!/^[A-F0-9]{35}$/.test(candidateSuffix) || !/^\d+$/.test(countText)) {
      throw new PasswordBreachLookupUnavailableError();
    }

    const count = Number(countText);
    if (!Number.isSafeInteger(count) || count < 0) {
      throw new PasswordBreachLookupUnavailableError();
    }

    // HIBP padding rows are synthetic and have count zero; ignore them.
    if (candidateSuffix === suffix && count > 0) {
      occurrences = count;
    }
  }

  return { compromised: occurrences > 0, occurrences };
}
