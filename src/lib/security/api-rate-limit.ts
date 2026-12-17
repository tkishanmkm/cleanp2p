import 'server-only';

import { NextResponse } from 'next/server';
import { hasSupabaseServiceConfig } from '@/lib/supabase/service-role';
import { consumeDistributedRateLimit } from '@/lib/security/distributed-rate-limit';

export interface RouteRateLimitOptions {
  scope: string;
  userId?: string | null;
  maxRequests: number;
  windowSeconds: number;
  failClosedInProduction?: boolean;
}

export function extractClientRateLimitIdentifier(
  req: Request,
  userId?: string | null,
): string {
  const cleanUser = typeof userId === 'string' && userId.trim() ? userId.trim() : '';
  const forwarded = req.headers.get('x-forwarded-for') || '';
  const firstHop = forwarded.split(',')[0]?.trim() || '';
  const realIp = req.headers.get('x-real-ip')?.trim() || '';
  const cfIp = req.headers.get('cf-connecting-ip')?.trim() || '';
  const clientIp = firstHop || realIp || cfIp || 'unknown';
  return cleanUser ? `user:${cleanUser}:ip:${clientIp}` : `ip:${clientIp}`;
}

/**
 * Shared PostgreSQL-backed API rate-limit guard safe across multiple Render
 * instances and cron/worker processes.
 */
export async function enforceApiRateLimit(
  req: Request,
  options: RouteRateLimitOptions,
): Promise<NextResponse | null> {
  const identifier = extractClientRateLimitIdentifier(req, options.userId);
  const failClosed = options.failClosedInProduction !== false;
  const decision = await consumeDistributedRateLimit({
    scope: options.scope,
    identifier,
    maxRequests: options.maxRequests,
    windowSeconds: options.windowSeconds,
    failClosed: true,
  });

  if (decision.allowed) {
    return null;
  }

  if (decision.unavailable) {
    const mustEnforceUnavailable =
      failClosed && (process.env.NODE_ENV === 'production' || hasSupabaseServiceConfig());
    if (!mustEnforceUnavailable) {
      return null;
    }
    return NextResponse.json(
      {
        error: 'Rate-limit protection is temporarily unavailable. Please try again shortly.',
        code: 'RATE_LIMIT_UNAVAILABLE',
      },
      {
        status: 503,
        headers: {
          'Retry-After': String(Math.max(5, decision.retryAfterSeconds || 30)),
          'Cache-Control': 'no-store, max-age=0',
        },
      },
    );
  }

  const retryAfter = Math.max(1, decision.retryAfterSeconds || options.windowSeconds);
  return NextResponse.json(
    {
      error: 'Too many requests. Please wait before trying again.',
      code: 'RATE_LIMIT_EXCEEDED',
      retryAfterSeconds: retryAfter,
    },
    {
      status: 429,
      headers: {
        'Retry-After': String(retryAfter),
        'X-RateLimit-Remaining': String(Math.max(0, decision.remaining)),
        'Cache-Control': 'no-store, max-age=0',
      },
    },
  );
}
