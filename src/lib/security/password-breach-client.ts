/**
 * Same-origin application-level password screening.
 * The server performs the HIBP k-anonymity request; callers never transmit
 * passwords or password hashes directly to the third-party provider.
 */
export async function assertPasswordNotCompromised(password: string): Promise<void> {
  const response = await fetch('/api/auth/check-password', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password }),
    cache: 'no-store',
    credentials: 'same-origin',
  });

  const body = await response.json().catch(() => null) as {
    error?: string;
    code?: string;
  } | null;

  if (response.status === 422 || body?.code === 'PASSWORD_COMPROMISED') {
    throw new Error(body?.error || 'This password has appeared in known data breaches. Choose a different password.');
  }

  if (!response.ok || body?.code !== 'PASSWORD_SCREENING_PASSED') {
    throw new Error(body?.error || 'Password security screening is temporarily unavailable. Please try again.');
  }
}
