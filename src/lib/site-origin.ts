const DEFAULT_SITE_ORIGIN = 'https://wayones.onrender.com';

/**
 * Resolve a trusted, configured public site origin.
 * Never derive redirects or customer links from the incoming Host header.
 * Production origins must be HTTPS and contain no path, credentials or query.
 */
export function resolveSiteOrigin(
  configured: string | undefined,
  nodeEnvironment: string | undefined
): string {
  const raw = configured?.trim();
  if (!raw) return DEFAULT_SITE_ORIGIN;

  let parsed: URL;
  try {
    parsed = new URL(raw.includes('://') ? raw : `https://${raw}`);
  } catch {
    throw new Error('The configured public site origin is not a valid URL.');
  }

  const isLocalDevelopment = nodeEnvironment !== 'production' &&
    (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1' || parsed.hostname === '[::1]');
  if (parsed.protocol !== 'https:' && !(isLocalDevelopment && parsed.protocol === 'http:')) {
    throw new Error('The configured public site origin must use HTTPS.');
  }
  if (
    !parsed.hostname ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash ||
    parsed.pathname !== '/' ||
    (parsed.port && parsed.port !== '443' && !isLocalDevelopment)
  ) {
    throw new Error('The configured public site value must be an origin without credentials, path, query or fragment.');
  }

  return parsed.origin;
}

/**
 * Public canonical origin used by redirects, metadata, sitemap and emails.
 * NEXT_PUBLIC_* references are intentionally static so Next.js can inline
 * the value into browser bundles at build time.
 */
export function getSiteOrigin(): string {
  return resolveSiteOrigin(
    process.env.NEXT_PUBLIC_SITE_URL || process.env.NEXT_PUBLIC_APP_URL,
    process.env.NODE_ENV
  );
}
