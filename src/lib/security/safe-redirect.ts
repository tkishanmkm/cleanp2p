export const DEFAULT_POST_LOGIN_REDIRECT = '/dashboard';

/**
 * Normalizes a post-authentication redirect path to a relative same-origin path.
 * Rejects protocol-relative URLs (`//evil.com`), backslashes (`/\evil.com`),
 * explicit schemes (`https://`, `javascript:`), userinfo prefixes, and control characters.
 */
export function sanitizePostLoginRedirect(
  candidate: string | null | undefined,
  fallback: string = DEFAULT_POST_LOGIN_REDIRECT,
): string {
  const safeFallback =
    typeof fallback === 'string' && fallback.startsWith('/') && !fallback.startsWith('//')
      ? fallback
      : DEFAULT_POST_LOGIN_REDIRECT;

  if (!candidate || typeof candidate !== 'string') {
    return safeFallback;
  }

  if (/[\u0000-\u001f\u007f\\]/.test(candidate)) {
    return safeFallback;
  }

  const trimmed = candidate.trim();
  if (
    !trimmed ||
    !trimmed.startsWith('/') ||
    trimmed.startsWith('//') ||
    /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)
  ) {
    return safeFallback;
  }

  // Reject encoded leading slashes/backslashes that some proxies or routers might decode
  if (/^\/%(?:2f|5c)/i.test(trimmed)) {
    return safeFallback;
  }

  try {
    const parsed = new URL(trimmed, 'https://wayones.invalid');
    if (
      parsed.origin !== 'https://wayones.invalid' ||
      !parsed.pathname.startsWith('/') ||
      parsed.pathname.startsWith('//') ||
      parsed.username !== '' ||
      parsed.password !== ''
    ) {
      return safeFallback;
    }

    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return safeFallback;
  }
}
