import 'server-only';

import { createHash } from 'node:crypto';
import { createAdminClient } from '@/lib/supabase/server';

export interface DistributedRateLimitPolicy {
  scope: string;
  identifier: string;
  maxRequests: number;
  windowSeconds: number;
  failClosed?: boolean;
}

export interface DistributedRateLimitDecision {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
  unavailable?: boolean;
}

/**
 * Produces a fixed-length opaque SHA-256 key so customer IPs, emails, or user IDs
 * do not sit in clear text inside rate-limit tables or diagnostic logs.
 */
export function buildHashedRateLimitBucketKey(scope: string, identifier: string): string {
  const cleanScope = scope.trim().toLowerCase().replace(/[^a-z0-9:_-]/g, '_').slice(0, 64);
  const digest = createHash('sha256')
    .update(`${cleanScope}:${identifier.trim()}`)
    .digest('hex');
  return `${cleanScope}:${digest}`;
}

export async function consumeDistributedRateLimit(
  policy: DistributedRateLimitPolicy,
): Promise<DistributedRateLimitDecision> {
  const failClosed = policy.failClosed !== false;
  if (
    !policy.scope.trim() ||
    !policy.identifier.trim() ||
    !Number.isSafeInteger(policy.maxRequests) ||
    policy.maxRequests < 1 ||
    !Number.isSafeInteger(policy.windowSeconds) ||
    policy.windowSeconds < 1
  ) {
    return { allowed: false, remaining: 0, retryAfterSeconds: 60, unavailable: true };
  }

  const bucketKey = buildHashedRateLimitBucketKey(policy.scope, policy.identifier);

  try {
    const admin = createAdminClient();
    const { data, error } = await admin.rpc('consume_distributed_rate_limit', {
      p_bucket_key: bucketKey,
      p_max_requests: policy.maxRequests,
      p_window_seconds: policy.windowSeconds,
    });

    if (error || !data || typeof data !== 'object' || Array.isArray(data)) {
      console.error('[Distributed Rate Limit] RPC error:', { scope: policy.scope, code: error?.code || 'invalid' });
      return failClosed
        ? { allowed: false, remaining: 0, retryAfterSeconds: 30, unavailable: true }
        : { allowed: true, remaining: 1, retryAfterSeconds: 0, unavailable: true };
    }

    const row = data as Record<string, unknown>;
    const allowed = typeof row.allowed === 'boolean' ? row.allowed : false;
    const remaining = typeof row.remaining === 'number' && Number.isInteger(row.remaining) ? Math.max(0, row.remaining) : 0;
    const retryAfterSeconds =
      typeof row.retry_after_seconds === 'number' && Number.isInteger(row.retry_after_seconds)
        ? Math.max(0, row.retry_after_seconds)
        : 0;

    return { allowed, remaining, retryAfterSeconds };
  } catch (err) {
    console.error('[Distributed Rate Limit] Unexpected failure:', err instanceof Error ? err.name : 'UnknownError');
    return failClosed
      ? { allowed: false, remaining: 0, retryAfterSeconds: 30, unavailable: true }
      : { allowed: true, remaining: 1, retryAfterSeconds: 0, unavailable: true };
  }
}
