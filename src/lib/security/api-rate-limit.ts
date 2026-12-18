import 'server-only';

import { NextResponse } from 'next/server';
import { hasSupabaseServiceConfig } from '@/lib/supabase/service-role';
import {
  consumeDistributedRateLimit,
  type DistributedRateLimitDecision,
} from '@/lib/security/distributed-rate-limit';
import {
  resolveVerifiedClientIp,
  type ClientIpProvenance,
} from '@/lib/security/client-ip';

export interface RouteRateLimitOptions {
  scope: string;
  userId?: string | null;
  maxRequests: number;
  windowSeconds: number;
  /**
   * Independent shared cap applied across all accounts sharing a client IP.
   * Defaults to maxRequests when unauthenticated, or max(maxRequests * 3, maxRequests + 10)
   * when authenticated so NAT users do not starve while shared botnets stay bounded.
   */
  ipMaxRequests?: number;
  failClosedInProduction?: boolean;
}

export interface ClientRateLimitDimensions {
  clientIp: string | null;
  ipProvenance: ClientIpProvenance;
  ipIdentifier: string;
  accountIdentifier: string | null;
}

/**
 * Resolves independent rate-limit dimensions:
 * - IP-wide key (`ip:<verifiedIp>` or `ip:unverified`) derived from trusted proxy hops.
 * - Account-wide key (`user:<userId>`) independent of IP so rotating IPs never resets user quota.
 */
export function extractClientRateLimitDimensions(
  req: Request,
  userId?: string | null,
): ClientRateLimitDimensions {
  const cleanUser = typeof userId === 'string' && userId.trim() ? userId.trim() : '';
  const resolved = resolveVerifiedClientIp(req);
  const ipLabel = resolved.ip || 'unverified';
  return {
    clientIp: resolved.ip,
    ipProvenance: resolved.provenance,
    ipIdentifier: `ip:${ipLabel}`,
    accountIdentifier: cleanUser ? `user:${cleanUser}` : null,
  };
}

/**
 * Backward-compatible deterministic identifier string using verified IP provenance.
 */
export function extractClientRateLimitIdentifier(
  req: Request,
  userId?: string | null,
): string {
  const dims = extractClientRateLimitDimensions(req, userId);
  const ipLabel = dims.clientIp || 'unverified';
  return dims.accountIdentifier ? `${dims.accountIdentifier}:ip:${ipLabel}` : `ip:${ipLabel}`;
}

function buildRateLimitDeniedResponse(
  decision: DistributedRateLimitDecision,
  fallbackWindowSeconds: number,
  failClosed: boolean,
): NextResponse | null {
  if (decision.allowed) return null;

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

  const retryAfter = Math.max(1, decision.retryAfterSeconds || fallbackWindowSeconds);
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

/**
 * Enforces ONLY the authenticated account-wide bucket (`user:<userId>`), useful inside
 * canonical services (like executeCanonicalWithdrawal) where the HTTP route already enforced
 * the IP-wide limit before authentication.
 */
export async function enforceAccountApiRateLimit(
  options: Omit<RouteRateLimitOptions, 'userId' | 'ipMaxRequests'> & { userId: string },
): Promise<NextResponse | null> {
  const cleanUser = typeof options.userId === 'string' ? options.userId.trim() : '';
  if (!cleanUser) {
    return NextResponse.json(
      { error: 'Rate-limit protection is temporarily unavailable.', code: 'RATE_LIMIT_UNAVAILABLE' },
      { status: 503, headers: { 'Cache-Control': 'no-store, max-age=0' } },
    );
  }

  const failClosed = options.failClosedInProduction !== false;
  const decision = await consumeDistributedRateLimit({
    scope: `${options.scope}:account`,
    identifier: `user:${cleanUser}`,
    maxRequests: options.maxRequests,
    windowSeconds: options.windowSeconds,
    failClosed: true,
  });

  return buildRateLimitDeniedResponse(decision, options.windowSeconds, failClosed);
}

/**
 * Shared PostgreSQL-backed GCRA distributed API rate-limit guard safe across
 * multiple Render instances and workers.
 *
 * Enforces TWO orthogonal dimensions whenever `userId` is supplied:
 * 1. Account-wide limit (`scope:account`, `user:<id>`): rotating IPs cannot reset account quota.
 * 2. IP-wide limit (`scope:ip`, `ip:<verifiedIp>`): multiple accounts on one IP share IP quota.
 */
export async function enforceApiRateLimit(
  req: Request,
  options: RouteRateLimitOptions,
): Promise<NextResponse | null> {
  const dims = extractClientRateLimitDimensions(req, options.userId);
  const failClosed = options.failClosedInProduction !== false;

  const ipLimitBudget = dims.accountIdentifier
    ? (options.ipMaxRequests ?? Math.max(options.maxRequests * 3, options.maxRequests + 10))
    : options.maxRequests;

  const checks: Array<{ scope: string; identifier: string; maxRequests: number }> = [];
  if (dims.accountIdentifier) {
    checks.push({
      scope: `${options.scope}:account`,
      identifier: dims.accountIdentifier,
      maxRequests: options.maxRequests,
    });
  }
  checks.push({
    scope: `${options.scope}:ip`,
    identifier: dims.ipIdentifier,
    maxRequests: ipLimitBudget,
  });

  const decisions = await Promise.all(
    checks.map((check) =>
      consumeDistributedRateLimit({
        scope: check.scope,
        identifier: check.identifier,
        maxRequests: check.maxRequests,
        windowSeconds: options.windowSeconds,
        failClosed: true,
      }),
    ),
  );

  // If any dimension failed due to DB outage, fail closed with 503 before checking 429s
  const unavailableDecision = decisions.find((d) => d.unavailable && !d.allowed);
  if (unavailableDecision) {
    return buildRateLimitDeniedResponse(unavailableDecision, options.windowSeconds, failClosed);
  }

  // If any dimension was rate-limited, enforce the longest Retry-After across denied buckets
  const deniedDecisions = decisions.filter((d) => !d.allowed);
  if (deniedDecisions.length > 0) {
    const worstRetryAfter = Math.max(
      ...deniedDecisions.map((d) => Math.max(1, d.retryAfterSeconds || options.windowSeconds)),
    );
    return buildRateLimitDeniedResponse(
      {
        allowed: false,
        remaining: 0,
        retryAfterSeconds: worstRetryAfter,
      },
      options.windowSeconds,
      failClosed,
    );
  }

  return null;
}
