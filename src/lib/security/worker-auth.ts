import crypto from 'crypto';
import { NextRequest } from 'next/server';

/**
 * Constant-time string comparison to prevent timing attacks.
 */
export function timingSafeEqualString(a: string, b: string): boolean {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  // Hash both inputs to a fixed-length digest before comparison. This avoids
  // a length-dependent early return while keeping request-controlled work bounded.
  if (bufA.length > 4096 || bufB.length > 4096) return false;
  const digestA = crypto.createHash('sha256').update(bufA).digest();
  const digestB = crypto.createHash('sha256').update(bufB).digest();
  return crypto.timingSafeEqual(digestA, digestB);
}

/**
 * Internal service/worker credentials must be at least 256 bits long.
 * This enforces a minimum byte length, not proof of randomness; generate
 * values with a cryptographically secure random generator.
 */
export const MIN_INTERNAL_SECRET_BYTES = 32;

export function isStrongInternalSecret(value: string | null | undefined): value is string {
  if (typeof value !== 'string') return false;
  const normalized = value.trim();
  if (!normalized || /\s/.test(normalized)) return false;
  if (/^(?:placeholder-key|placeholder-secret|placeholder-anon-key|changeme|change-me|replace-me|your-secret)$/i.test(normalized)) {
    return false;
  }
  const byteLength = Buffer.byteLength(normalized, 'utf8');
  return byteLength >= MIN_INTERNAL_SECRET_BYTES && byteLength <= 4096;
}

/**
 * Extracts candidate credentials from request headers and optional URL search params.
 */
export function extractCandidateTokens(
  req: Request | NextRequest,
  customHeaderNames: string[] = [],
  checkQueryParam: boolean = false
): string[] {
  const candidates: string[] = [];

  const authHeader = req.headers.get('authorization');
  if (authHeader) {
    const trimmed = authHeader.trim();
    if (trimmed.toLowerCase().startsWith('bearer ')) {
      const token = trimmed.substring(7).trim();
      if (token && Buffer.byteLength(token, 'utf8') <= 4096) candidates.push(token);
    }
  }

  for (const headerName of customHeaderNames) {
    const val = req.headers.get(headerName);
    if (val && val.trim().length > 0 && Buffer.byteLength(val.trim(), 'utf8') <= 4096) {
      candidates.push(val.trim());
    }
  }

  if (checkQueryParam) {
    try {
      const url = new URL(req.url);
      const key = url.searchParams.get('key');
      if (key && key.trim().length > 0 && Buffer.byteLength(key.trim(), 'utf8') <= 4096) {
        candidates.push(key.trim());
      }
    } catch {
      // Ignore URL parsing errors
    }
  }

  return candidates;
}

export interface VerifyWorkerAuthOptions {
  allowedSecrets: (string | undefined | null)[];
  customHeaderNames?: string[];
  checkQueryParam?: boolean;
}

export interface WorkerAuthResult {
  authorized: boolean;
  error?: string;
}

/**
 * Authoritatively verifies worker credentials against configured secrets.
 * 
 * Rules:
 * 1. Fails closed if NO secrets are configured or all are empty. Never allows unauthenticated bypass.
 * 2. Extracts candidate credentials from Authorization Bearer, custom headers, or optional query params.
 * 3. Compares tokens using timing-safe comparison.
 * 4. Never logs secret values.
 */
export function verifyWorkerAuth(
  req: Request | NextRequest,
  options: VerifyWorkerAuthOptions
): WorkerAuthResult {
  const validSecrets = options.allowedSecrets
    .filter(isStrongInternalSecret)
    .map((secret) => secret.trim());

  // FAIL CLOSED: Missing, placeholder, or sub-256-bit secrets cannot authorize a worker.
  if (validSecrets.length === 0) {
    return {
      authorized: false,
      error: 'A worker secret of at least 32 bytes is not configured on server. Request failed closed.',
    };
  }

  const defaultHeaders = ['x-worker-secret', 'x-service-key'];
  const allHeaders = Array.from(new Set([...defaultHeaders, ...(options.customHeaderNames || [])]));
  const candidateTokens = extractCandidateTokens(req, allHeaders, options.checkQueryParam);

  if (candidateTokens.length === 0) {
    return {
      authorized: false,
      error: 'Missing worker authentication credentials',
    };
  }

  for (const token of candidateTokens) {
    for (const secret of validSecrets) {
      if (timingSafeEqualString(token, secret)) {
        return { authorized: true };
      }
    }
  }

  return {
    authorized: false,
    error: 'Invalid worker authentication credentials',
  };
}
