import 'server-only';

import { createHash } from 'node:crypto';
import { isIP } from 'node:net';

export type ClientIpProvenance =
  | 'cloudflare'
  | 'trusted_xff_rightmost'
  | 'x_real_ip'
  | 'loopback_dev'
  | 'unverified';

export interface VerifiedClientIpResult {
  ip: string | null;
  trusted: boolean;
  provenance: ClientIpProvenance;
}

function parseIpv4Int(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const octet = Number(part);
    if (!Number.isInteger(octet) || octet < 0 || octet > 255) return null;
    value = (value * 256) + octet;
  }
  return value >>> 0;
}

/**
 * Validates and normalizes candidate client IPs (strict IPv4/IPv6 syntax only).
 * Unwraps IPv4-mapped IPv6 (`::ffff:a.b.c.d`) and strips optional `:port`.
 * Rejects hostnames, control characters, and malformed header values.
 */
export function normalizeValidatedIp(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 64 || /[\s\r\n\0]/.test(trimmed)) return null;

  let candidate = trimmed;
  // Bracketed [IPv6]:port
  if (candidate.startsWith('[')) {
    const closeIdx = candidate.indexOf(']');
    if (closeIdx > 1) {
      const remainder = candidate.slice(closeIdx + 1);
      if (remainder === '' || (remainder.startsWith(':') && /^\d{1,5}$/.test(remainder.slice(1)))) {
        candidate = candidate.slice(1, closeIdx);
      }
    }
  } else {
    // Unbracketed IPv4:port (single colon)
    const firstColon = candidate.indexOf(':');
    const lastColon = candidate.lastIndexOf(':');
    if (firstColon > 0 && firstColon === lastColon) {
      const portPart = candidate.slice(lastColon + 1);
      const hostPart = candidate.slice(0, lastColon);
      if (/^\d{1,5}$/.test(portPart) && parseIpv4Int(hostPart) !== null) {
        candidate = hostPart;
      }
    }
  }

  const version = isIP(candidate);
  if (version === 4) {
    return parseIpv4Int(candidate) === null ? null : candidate;
  }
  if (version === 6) {
    const lower = candidate.toLowerCase();
    if (lower.startsWith('::ffff:')) {
      const v4Suffix = lower.slice(7);
      if (parseIpv4Int(v4Suffix) !== null) {
        return v4Suffix;
      }
    }
    return lower;
  }
  return null;
}

export function isInternalOrPrivateIp(ip: string): boolean {
  const version = isIP(ip);
  if (version === 4) {
    const n = parseIpv4Int(ip);
    if (n === null) return true;
    const o1 = (n >>> 24) & 0xff;
    const o2 = (n >>> 16) & 0xff;
    if (o1 === 10) return true; // 10.0.0.0/8
    if (o1 === 127) return true; // 127.0.0.0/8
    if (o1 === 0) return true; // 0.0.0.0/8
    if (o1 === 169 && o2 === 254) return true; // 169.254.0.0/16
    if (o1 === 172 && o2 >= 16 && o2 <= 31) return true; // 172.16.0.0/12
    if (o1 === 192 && o2 === 168) return true; // 192.168.0.0/16
    if (o1 === 100 && o2 >= 64 && o2 <= 127) return true; // 100.64.0.0/10 CGNAT
    return false;
  }
  if (version === 6) {
    const lower = ip.toLowerCase();
    if (lower === '::1' || lower === '::') return true;
    if (lower.startsWith('fc') || lower.startsWith('fd')) return true; // ULA fc00::/7
    if (lower.startsWith('fe8') || lower.startsWith('fe9') || lower.startsWith('fea') || lower.startsWith('feb')) {
      return true; // Link-local fe80::/10
    }
    return false;
  }
  return true;
}

function ipMatchesCidr(ip: string, cidrEntry: string): boolean {
  const cleanEntry = cidrEntry.trim();
  if (!cleanEntry) return false;
  if (!cleanEntry.includes('/')) {
    const norm = normalizeValidatedIp(cleanEntry);
    return norm !== null && norm === ip;
  }
  const [netRaw, prefixRaw] = cleanEntry.split('/');
  const netNorm = normalizeValidatedIp(netRaw);
  const prefix = Number(prefixRaw);
  if (!netNorm || !Number.isInteger(prefix)) return false;

  if (isIP(ip) === 4 && isIP(netNorm) === 4 && prefix >= 0 && prefix <= 32) {
    const ipInt = parseIpv4Int(ip);
    const netInt = parseIpv4Int(netNorm);
    if (ipInt === null || netInt === null) return false;
    const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
    return ((ipInt & mask) >>> 0) === ((netInt & mask) >>> 0);
  }
  return false;
}

function parseTrustedProxyHops(env: Readonly<Record<string, string | undefined>>): number {
  const raw = env.RATE_LIMIT_TRUSTED_PROXY_HOPS?.trim();
  if (!raw) return 1;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 6) return 1;
  return parsed;
}

function parseTrustedProxyCidrs(env: Readonly<Record<string, string | undefined>>): string[] {
  const raw = env.RATE_LIMIT_TRUSTED_PROXY_CIDRS?.trim();
  if (!raw) return [];
  return raw
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0)
    .slice(0, 32);
}

/**
 * Resolves the verified client IP from Render + Cloudflare proxy chains.
 *
 * Security invariants:
 * - Never trusts leftmost `X-Forwarded-For[0]` values controllable by callers.
 * - Walks `X-Forwarded-For` right-to-left, stripping internal/trusted-proxy hops.
 * - Only accepts Cloudflare headers when CF provenance is active (`cf-ray` + Render/opt-in).
 * - Rejects malformed / unverified chains (`ip: null, provenance: 'unverified'`) so callers
 *   share a fail-safe `unverified` bucket instead of forging unbounded rate-limit buckets.
 */
export function resolveVerifiedClientIp(
  req: Request,
  env: Readonly<Record<string, string | undefined>> = process.env,
): VerifiedClientIpResult {
  const headers = req.headers;
  const isProd = env.NODE_ENV === 'production';

  const trustCfEnv = env.RATE_LIMIT_TRUST_CLOUDFLARE_HEADERS?.trim().toLowerCase();
  const isRenderRuntime = env.RENDER === 'true' || Boolean(env.RENDER_SERVICE_ID?.trim());
  const trustCloudflare =
    trustCfEnv === 'true' || (trustCfEnv !== 'false' && isRenderRuntime);

  if (trustCloudflare) {
    const cfRay = headers.get('cf-ray')?.trim();
    const cfIp = normalizeValidatedIp(headers.get('cf-connecting-ip') || headers.get('true-client-ip'));
    if (cfRay && cfIp && !isInternalOrPrivateIp(cfIp)) {
      return { ip: cfIp, trusted: true, provenance: 'cloudflare' };
    }
  }

  const forwardedHeader = headers.get('x-forwarded-for');
  if (forwardedHeader && forwardedHeader.trim().length > 0) {
    const rawHops = forwardedHeader
      .split(',')
      .map((part) => part.trim())
      .filter((part) => part.length > 0);

    if (rawHops.length > 0 && rawHops.length <= 16) {
      const trustedHopsCount = parseTrustedProxyHops(env);
      const trustedCidrs = parseTrustedProxyCidrs(env);
      let remainingExternalProxyHops = Math.max(0, trustedHopsCount - 1);
      let lastValidInternalIp: string | null = null;

      for (let i = rawHops.length - 1; i >= 0; i -= 1) {
        const hopIp = normalizeValidatedIp(rawHops.at(i));
        if (!hopIp) {
          // Proxy-appended or rightmost chain segment is malformed: fail provenance cleanly.
          return { ip: null, trusted: false, provenance: 'unverified' };
        }

        const isTrustedHop =
          isInternalOrPrivateIp(hopIp) ||
          trustedCidrs.some((cidr) => ipMatchesCidr(hopIp, cidr));

        if (isTrustedHop) {
          lastValidInternalIp = lastValidInternalIp ?? hopIp;
          continue;
        }

        if (remainingExternalProxyHops > 0 && i > 0) {
          // Only step past explicit trusted upstream edge hops when a left hop remains.
          remainingExternalProxyHops -= 1;
          continue;
        }

        return { ip: hopIp, trusted: true, provenance: 'trusted_xff_rightmost' };
      }

      if (lastValidInternalIp && !isProd) {
        return { ip: lastValidInternalIp, trusted: true, provenance: 'loopback_dev' };
      }
      return { ip: null, trusted: false, provenance: 'unverified' };
    }

    return { ip: null, trusted: false, provenance: 'unverified' };
  }

  if (env.RATE_LIMIT_TRUST_X_REAL_IP === 'true') {
    const realIp = normalizeValidatedIp(headers.get('x-real-ip'));
    if (realIp && (!isInternalOrPrivateIp(realIp) || !isProd)) {
      return { ip: realIp, trusted: true, provenance: 'x_real_ip' };
    }
  }

  return { ip: null, trusted: false, provenance: 'unverified' };
}

/**
 * Returns a non-PII SHA-256 prefix hint for audit records where storing raw IPs
 * is undesirable or provenance was unverified.
 */
export function buildPseudonymizedIpHint(req: Request): string {
  const resolved = resolveVerifiedClientIp(req);
  if (!resolved.ip) return 'unverified';
  const digest = createHash('sha256')
    .update(`wayones:ip_hint:v1:${resolved.ip}`)
    .digest('hex')
    .slice(0, 16);
  return `sha256:${digest}`;
}
