/**
 * Allow plain HTTP only for loopback Supabase development URLs.
 * Production and arbitrary network hosts must use HTTPS.
 */
export function isLocalDevelopmentHttpUrl(
  value: string,
  nodeEnvironment: string | undefined
): boolean {
  if (nodeEnvironment === 'production' || value.length === 0 || value.length > 256) return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:'
      && (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')
      && parsed.username === ''
      && parsed.password === ''
      && (parsed.pathname === '' || parsed.pathname === '/')
      && parsed.search === ''
      && parsed.hash === '';
  } catch {
    return false;
  }
}
