import type { NextRequest } from 'next/server';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

const CSRF_EXEMPT_API_PREFIXES = [
  '/api/webhooks/',
  '/api/didit/webhook',
  '/api/kyc/webhook',
  '/api/cron/',
  '/api/auth/callback',
];

export interface CsrfValidationResult {
  allowed: boolean;
  code?:
    | 'CSRF_NULL_ORIGIN'
    | 'CSRF_INVALID_ORIGIN'
    | 'CSRF_ORIGIN_MISMATCH'
    | 'CSRF_SEC_FETCH_SITE_BLOCKED'
    | 'CSRF_INVALID_REFERER'
    | 'CSRF_REFERER_MISMATCH'
    | 'CSRF_ORIGIN_REQUIRED';
  reason?: string;
}

function normalizeHost(rawHost: string | null | undefined): string | null {
  if (!rawHost || typeof rawHost !== 'string') return null;
  const trimmed = rawHost.split(',')[0]?.trim().toLowerCase() || '';
  if (!trimmed || /[\s/\\@?]/.test(trimmed)) return null;
  return trimmed;
}

function parseOriginUrl(raw: string): URL | null {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function isLocalHostname(hostWithPort: string): boolean {
  const hostOnly = hostWithPort.replace(/:\d+$/, '').toLowerCase();
  return (
    hostOnly === 'localhost' ||
    hostOnly === '127.0.0.1' ||
    hostOnly === '[::1]' ||
    hostOnly === '::1'
  );
}

export function getAllowedApiHosts(req: {
  headers: Headers;
  nextUrl?: { host?: string | null };
}): Set<string> {
  const hosts = new Set<string>();
  const headerHost = normalizeHost(req.headers.get('host'));
  if (headerHost) {
    hosts.add(headerHost);
  }
  const forwardedHost = normalizeHost(req.headers.get('x-forwarded-host'));
  if (forwardedHost && headerHost && forwardedHost === headerHost) {
    hosts.add(forwardedHost);
  }
  const nextHost = normalizeHost(req.nextUrl?.host);
  if (nextHost) {
    hosts.add(nextHost);
  }

  for (const envUrl of [
    process.env.NEXT_PUBLIC_SITE_URL,
    process.env.NEXT_PUBLIC_APP_URL,
    process.env.SITE_URL,
  ]) {
    if (!envUrl) continue;
    try {
      const parsed = new URL(envUrl);
      const envHost = normalizeHost(parsed.host);
      if (envHost) hosts.add(envHost);
    } catch {
      // Ignore malformed optional env URLs
    }
  }

  return hosts;
}

function isAllowedSameOriginUrl(
  candidateUrl: URL,
  allowedHosts: Set<string>,
  req: { headers: Headers; nextUrl?: { protocol?: string | null } },
): boolean {
  const candidateHost = normalizeHost(candidateUrl.host);
  if (!candidateHost || !allowedHosts.has(candidateHost)) {
    return false;
  }

  // Require HTTPS in production except explicit loopback dev/test origins.
  const forwardedProto = req.headers.get('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase();
  const expectsHttps =
    forwardedProto === 'https' ||
    (process.env.NODE_ENV === 'production' && !isLocalHostname(candidateHost));

  if (expectsHttps && candidateUrl.protocol !== 'https:') {
    return false;
  }

  return true;
}

function isExplicitNonCookieCredentialRequest(headers: Headers): boolean {
  const auth = (headers.get('authorization') || '').trim();
  if (/^Bearer\s+\S+/i.test(auth)) {
    return true;
  }
  if ((headers.get('x-provision-secret') || '').trim()) {
    return true;
  }
  if ((headers.get('x-cron-secret') || '').trim()) {
    return true;
  }
  return false;
}

export function validateApiCsrfRequest(req: {
  method: string;
  headers: Headers;
  nextUrl: { pathname: string; host?: string | null; protocol?: string | null };
}): CsrfValidationResult {
  const method = (req.method || 'GET').toUpperCase();
  if (SAFE_METHODS.has(method)) {
    return { allowed: true };
  }

  const pathname = req.nextUrl.pathname || '';
  if (!pathname.startsWith('/api/')) {
    return { allowed: true };
  }

  if (CSRF_EXEMPT_API_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(prefix))) {
    return { allowed: true };
  }

  if (isExplicitNonCookieCredentialRequest(req.headers)) {
    return { allowed: true };
  }

  // Without ambient browser cookies there is no cookie-CSRF risk.
  const rawCookie = (req.headers.get('cookie') || '').trim();
  if (!rawCookie) {
    return { allowed: true };
  }

  const secFetchSite = (req.headers.get('sec-fetch-site') || '').trim().toLowerCase();
  if (secFetchSite && secFetchSite !== 'same-origin') {
    return {
      allowed: false,
      code: 'CSRF_SEC_FETCH_SITE_BLOCKED',
      reason: 'Cross-site browser requests with session cookies are not allowed.',
    };
  }

  const allowedHosts = getAllowedApiHosts(req);
  const rawOrigin = req.headers.get('origin');
  if (rawOrigin !== null) {
    const trimmedOrigin = rawOrigin.trim();
    if (!trimmedOrigin || trimmedOrigin.toLowerCase() === 'null') {
      return {
        allowed: false,
        code: 'CSRF_NULL_ORIGIN',
        reason: 'Null Origin is not permitted for authenticated API mutations.',
      };
    }

    const originUrl = parseOriginUrl(trimmedOrigin);
    if (!originUrl) {
      return {
        allowed: false,
        code: 'CSRF_INVALID_ORIGIN',
        reason: 'Malformed Origin header.',
      };
    }

    if (!isAllowedSameOriginUrl(originUrl, allowedHosts, req)) {
      return {
        allowed: false,
        code: 'CSRF_ORIGIN_MISMATCH',
        reason: 'Cross-origin request blocked.',
      };
    }

    return { allowed: true };
  }

  const rawReferer = req.headers.get('referer');
  if (rawReferer !== null && rawReferer.trim() !== '') {
    const refererUrl = parseOriginUrl(rawReferer.trim());
    if (!refererUrl) {
      return {
        allowed: false,
        code: 'CSRF_INVALID_REFERER',
        reason: 'Malformed Referer header.',
      };
    }

    if (!isAllowedSameOriginUrl(refererUrl, allowedHosts, req)) {
      return {
        allowed: false,
        code: 'CSRF_REFERER_MISMATCH',
        reason: 'Cross-origin Referer blocked.',
      };
    }

    return { allowed: true };
  }

  if (secFetchSite === 'same-origin') {
    return { allowed: true };
  }

  return {
    allowed: false,
    code: 'CSRF_ORIGIN_REQUIRED',
    reason: 'Missing Origin or same-origin header for cookie-authenticated mutation.',
  };
}

export function applyMiddlewareSecurity(req: NextRequest): CsrfValidationResult {
  return validateApiCsrfRequest(req);
}
