const INTERNAL_REDIRECT_BASE = new URL('https://wayones-internal.invalid');
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;

/**
 * Resolve an application-local navigation target without accepting external,
 * protocol-relative, backslash, encoded-separator or auth-loop destinations.
 * Only the parsed path/query/hash is returned; the validation origin is never
 * included in the result.
 */
export function safeInternalRedirectTarget(
  value: unknown,
  fallback = '/dashboard',
): string {
  if (typeof value !== 'string') return fallback;

  const candidate = value.trim();
  if (
    !candidate ||
    !candidate.startsWith('/') ||
    candidate.startsWith('//') ||
    candidate.includes('\\') ||
    CONTROL_CHARACTERS.test(candidate)
  ) {
    return fallback;
  }

  // Repeatedly decode only the pathname. Encoded slash/backslash separators
  // (including double encoding) are rejected, even when they do not create a
  // protocol-relative URL. Query values remain opaque application data.
  const rawPath = candidate.split(/[?#]/, 1)[0] || candidate;
  let decodedPath = rawPath;
  const slashCount = (value: string) => value.split('/').length - 1;
  for (let depth = 0; depth < 4; depth += 1) {
    try {
      const next = decodeURIComponent(decodedPath);
      if (
        next.includes('\\') ||
        CONTROL_CHARACTERS.test(next) ||
        slashCount(next) !== slashCount(rawPath)
      ) {
        return fallback;
      }
      if (next === decodedPath) break;
      decodedPath = next;
    } catch {
      return fallback;
    }
  }

  if (
    decodedPath === '/login' ||
    decodedPath.startsWith('/login/') ||
    decodedPath === '/auth' ||
    decodedPath.startsWith('/auth/')
  ) {
    return fallback;
  }

  let parsed: URL;
  try {
    parsed = new URL(candidate, INTERNAL_REDIRECT_BASE);
  } catch {
    return fallback;
  }

  if (
    parsed.origin !== INTERNAL_REDIRECT_BASE.origin ||
    parsed.username ||
    parsed.password ||
    !parsed.pathname.startsWith('/') ||
    parsed.pathname.startsWith('//')
  ) {
    return fallback;
  }

  const pathname = parsed.pathname;
  if (
    pathname === '/login' ||
    pathname.startsWith('/login/') ||
    pathname === '/auth' ||
    pathname.startsWith('/auth/')
  ) {
    return fallback;
  }

  return `${pathname}${parsed.search}${parsed.hash}`;
}
