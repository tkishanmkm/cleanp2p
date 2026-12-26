# Application Password Breach Screening

**Status:** Implemented in the production-hardening candidate branch; not yet deployed to the live Render service.

## Behavior

New passwords entered through the WayOnes email/password signup path, shared signup helper, recovery reset, account-settings password change, and reusable change-password form are checked against the Have I Been Pwned (HIBP) Pwned Passwords range API.

The check is performed by the server:

1. The server computes a SHA-1 digest locally for the HIBP range protocol.
2. Only the first five hexadecimal characters of that digest are sent to `api.pwnedpasswords.com/range/`.
3. The request uses `Add-Padding: true`; the returned suffixes are compared locally. Synthetic padding entries with count zero are ignored.
4. The raw password and full digest are never sent to HIBP, persisted, or logged.

The check is deliberately fail-closed:
- A password with a non-zero breach count is rejected with HTTP 422.
- An HIBP timeout, non-success response, oversized/malformed response, or network failure returns HTTP 503; password creation or change does not proceed.
- The public same-origin check endpoint has a bounded request body, distributed IP rate limits, and no-store responses.
- Recovery performs the breach check again on the server after validating the recovery session and before recording the withdrawal hold or changing the Auth password.

No HIBP API key, paid dependency, paid provider plan, or subscription is required. The implementation adds no new package dependency.

## Important limitation

This is **application-level screening**, not Supabase Auth's server-side leaked-password protection. A caller who bypasses the WayOnes UI and directly invokes the Supabase Auth signup/update API can bypass the application pre-check. Supabase documents hosted leaked-password protection as a Pro-and-above feature; it is not available on the current Free project. The Supabase `auth_leaked_password_protection` advisor therefore remains an outstanding production risk and must not be marked resolved by this implementation.

For commercial custody, this mitigation is useful defense-in-depth, but it is not an equivalent replacement for hosted Auth enforcement. Do not activate customer funds or claim complete password-compromise prevention until an authoritative server-side Auth control is available and independently tested.

## References

- HIBP Pwned Passwords API: https://haveibeenpwned.com/API/v3#PwnedPasswords
- HIBP Pwned Passwords overview: https://haveibeenpwned.com/Passwords
- Supabase password security: https://supabase.com/docs/guides/auth/password-security#password-strength-and-leaked-password-protection
