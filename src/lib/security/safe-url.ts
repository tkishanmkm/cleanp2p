const LOCAL_OR_PRIVATE_SUFFIXES = [
  '.local',
  '.internal',
  '.localhost',
  '.home.arpa',
  '.lan',
];

function parseIpv4Octets(hostname: string): number[] | null {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(hostname);
  if (!match) return null;
  const octets = match.slice(1).map((part) => Number(part));
  if (octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return octets;
}

export function isPrivateOrInternalHostname(rawHostname: string): boolean {
  const hostname = rawHostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!hostname) return true;

  if (
    hostname === 'localhost' ||
    hostname === 'ip6-localhost' ||
    hostname === 'ip6-loopback' ||
    LOCAL_OR_PRIVATE_SUFFIXES.some((suffix) => hostname.endsWith(suffix))
  ) {
    return true;
  }

  const ipv4 = parseIpv4Octets(hostname);
  if (ipv4) {
    const [a, b] = ipv4;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
    return false;
  }

  // IPv6 loopback, unspecified, ULA (fc00::/7), link-local (fe80::/10), IPv4-mapped
  if (hostname.includes(':')) {
    const compact = hostname.replace(/^0+/, '');
    if (
      hostname === '::' ||
      hostname === '::1' ||
      /^0*:0*:0*:0*:0*:0*:0*:[01]$/i.test(hostname) ||
      compact.startsWith('fc') ||
      compact.startsWith('fd') ||
      /^fe[89ab][0-9a-f]/i.test(hostname) ||
      hostname.startsWith('::ffff:')
    ) {
      return true;
    }
  }

  // Reject single-label hostnames in public HTTPS URLs
  if (!hostname.includes('.')) {
    return true;
  }

  return false;
}

export function validatePublicHttpsUrl(
  rawUrl: string,
  options: { allowRelativeAssetPath?: boolean; maxLength?: number } = {},
): { ok: true; value: string } | { ok: false; error: string } {
  const maxLength = options.maxLength ?? 2048;
  if (typeof rawUrl !== 'string') {
    return { ok: false, error: 'URL must be a string.' };
  }
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > maxLength || /[\u0000-\u001f\u007f\\]/.test(trimmed)) {
    return { ok: false, error: 'Invalid URL.' };
  }

  if (options.allowRelativeAssetPath && trimmed.startsWith('/') && !trimmed.startsWith('//')) {
    return { ok: true, value: trimmed };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'Invalid URL format.' };
  }

  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
    return { ok: false, error: 'URLs must use HTTPS without embedded credentials.' };
  }

  if (parsed.port && parsed.port !== '443') {
    return { ok: false, error: 'URLs must use standard HTTPS port 443.' };
  }

  if (isPrivateOrInternalHostname(parsed.hostname)) {
    return { ok: false, error: 'Private, loopback, or internal network URLs are not permitted.' };
  }

  return { ok: true, value: parsed.toString() };
}

/**
 * Escapes SQL LIKE/ILIKE wildcard metacharacters (`\`, `%`, `_`) so exact
 * case-insensitive lookups cannot match arbitrary characters via `_` or `%`.
 */
export function escapePostgresLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, '\\$&');
}

export function normalizeMarketplaceTradeType(tradeType: unknown): 'BUY' | 'SELL' | null {
  if (typeof tradeType !== 'string') return null;
  const normalized = tradeType.toUpperCase().trim();
  return normalized === 'BUY' || normalized === 'SELL' ? normalized : null;
}

/**
 * Neutralizes spreadsheet CSV formula injection by prefixing cells that begin
 * with formula trigger characters (`=`, `+`, `-`, `@`, tab, CR) with `'`.
 */
export function sanitizeCsvCell(value: unknown): string {
  const raw = value === null || value === undefined
    ? ''
    : typeof value === 'string'
      ? value
      : JSON.stringify(value);
  const withoutNulls = raw.replace(/\u0000/g, '').replace(/\r\n?/g, ' ').replace(/\n/g, ' ');
  const neutralized = /^[=+\-@\t\r]/.test(withoutNulls.trimStart())
    ? `'${withoutNulls}`
    : withoutNulls;
  return `"${neutralized.replace(/"/g, '""')}"`;
}
