/**
 * Build headers for a read-only TRON block lookup.
 * A provider's API key must never be forwarded to a different origin.
 */
export function buildTronIntegrityRequestHeaders(
  providerUrl: string,
  primaryUrl: string,
  primaryApiKey?: string
): Record<string, string> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };

  if (!primaryApiKey) return headers;

  try {
    const provider = new URL(providerUrl);
    const primary = new URL(primaryUrl);
    const isTronGridMainnet = primary.hostname.toLowerCase() === 'api.trongrid.io';
    const sameSecureOrigin = isTronGridMainnet
      && provider.protocol === 'https:'
      && primary.protocol === 'https:'
      && !provider.username
      && !provider.password
      && !primary.username
      && !primary.password
      && provider.origin === primary.origin;

    if (sameSecureOrigin) {
      headers['TRON-PRO-API-KEY'] = primaryApiKey;
    }
  } catch {
    // Invalid provider URLs must never receive credentials.
  }

  return headers;
}
