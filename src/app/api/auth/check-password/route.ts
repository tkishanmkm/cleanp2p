import { NextResponse } from 'next/server';
import { enforceApiRateLimit } from '@/lib/security/api-rate-limit';
import {
  checkPasswordWithPwnedPasswords,
  PasswordBreachLookupUnavailableError,
} from '@/lib/security/password-breach';

export const dynamic = 'force-dynamic';

const MAX_BODY_BYTES = 4 * 1024;

async function readBoundedBody(req: Request): Promise<string | null> {
  const reader = req.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      totalBytes += value.byteLength;
      if (totalBytes > MAX_BODY_BYTES) {
        await reader.cancel().catch(() => undefined);
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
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
    return null;
  }
}

export async function POST(req: Request) {
  const rateLimited = await enforceApiRateLimit(req, {
    scope: 'auth:password_breach_check',
    maxRequests: 8,
    windowSeconds: 900,
    ipMaxRequests: 24,
  });
  if (rateLimited) return rateLimited;

  const contentLength = Number(req.headers.get('content-length') || 0);
  if (Number.isFinite(contentLength) && contentLength > MAX_BODY_BYTES) {
    return NextResponse.json(
      { error: 'Password screening request is too large.', code: 'INVALID_REQUEST' },
      { status: 413, headers: { 'Cache-Control': 'no-store, max-age=0' } },
    );
  }

  const rawBody = await readBoundedBody(req);
  if (rawBody === null) {
    return NextResponse.json(
      { error: 'Password screening request is too large or malformed.', code: 'INVALID_REQUEST' },
      { status: 413, headers: { 'Cache-Control': 'no-store, max-age=0' } },
    );
  }

  let body: unknown;
  try {
    body = JSON.parse(rawBody);
  } catch {
    return NextResponse.json(
      { error: 'Malformed password screening request.', code: 'INVALID_REQUEST' },
      { status: 400, headers: { 'Cache-Control': 'no-store, max-age=0' } },
    );
  }

  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return NextResponse.json(
      { error: 'Invalid password screening request.', code: 'INVALID_REQUEST' },
      { status: 400, headers: { 'Cache-Control': 'no-store, max-age=0' } },
    );
  }

  const password = (body as Record<string, unknown>).password;
  if (typeof password !== 'string' || password.length < 8 || password.length > 128) {
    return NextResponse.json(
      { error: 'Password must contain between 8 and 128 characters.', code: 'INVALID_PASSWORD' },
      { status: 400, headers: { 'Cache-Control': 'no-store, max-age=0' } },
    );
  }

  try {
    const result = await checkPasswordWithPwnedPasswords(password);
    if (result.compromised) {
      return NextResponse.json(
        {
          error: 'This password has appeared in known data breaches. Choose a different, unique password.',
          code: 'PASSWORD_COMPROMISED',
        },
        { status: 422, headers: { 'Cache-Control': 'no-store, max-age=0' } },
      );
    }
    return NextResponse.json(
      { safe: true, code: 'PASSWORD_SCREENING_PASSED' },
      { status: 200, headers: { 'Cache-Control': 'no-store, max-age=0' } },
    );
  } catch (error) {
    const unavailable = error instanceof PasswordBreachLookupUnavailableError;
    console.warn('[PASSWORD SECURITY] Breach screening unavailable.', {
      errorType: unavailable ? 'ProviderUnavailable' : error instanceof Error ? error.name : 'UnknownError',
    });
    return NextResponse.json(
      {
        error: 'Password security screening is temporarily unavailable. Please try again shortly.',
        code: 'PASSWORD_SCREENING_UNAVAILABLE',
      },
      { status: 503, headers: { 'Cache-Control': 'no-store, max-age=0', 'Retry-After': '30' } },
    );
  }
}
