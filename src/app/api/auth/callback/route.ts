import { createClient } from '@/lib/supabase/server';
import { randomBytes } from 'node:crypto';
import { getURL } from '@/lib/utils';
import { safeErrorLabel } from '@/lib/security/safe-log';

export const dynamic = 'force-dynamic';

function getCanonicalCallbackOrigin(): string {
  const configuredUrl = new URL(getURL());
  const isLocalDevelopment =
    process.env.NODE_ENV === 'development' &&
    (configuredUrl.hostname === 'localhost' || configuredUrl.hostname === '127.0.0.1');
  if (configuredUrl.protocol !== 'https:' && !isLocalDevelopment) {
    throw new Error('OAuth callback origin must use HTTPS.');
  }
  if (configuredUrl.username || configuredUrl.password) {
    throw new Error('OAuth callback origin must not contain credentials.');
  }
  return configuredUrl.origin;
}

export async function GET(request: Request) {
  const requestUrl = new URL(request.url);
  let canonicalOrigin: string;
  try {
    canonicalOrigin = getCanonicalCallbackOrigin();
  } catch {
    return new Response('Authentication configuration is unavailable.', {
      status: 503,
      headers: { 'Cache-Control': 'no-store', 'Content-Type': 'text/plain; charset=utf-8' },
    });
  }
  const code = requestUrl.searchParams.get('code');
  const providerError = requestUrl.searchParams.get('error');

  if (providerError) {
    const providerCode = /^[A-Za-z0-9_-]{1,80}$/.test(providerError)
      ? providerError
      : 'PROVIDER_AUTH_ERROR';
    console.warn('[OAuth Callback] Provider returned an authentication error.', {
      errorCode: providerCode,
    });
  }

  let requires2FA = false;
  let authSucceeded = false;

  if (code) {
    try {
      const supabase = await createClient();
      const { data, error: exchangeErr } = await supabase.auth.exchangeCodeForSession(code);
      if (!exchangeErr && data?.user) {
        authSucceeded = true;
        const user = data.user;

        try {
          const { data: user2FAProfile, error: user2FAProfileError } = await supabase
            .from('profiles')
            .select('is_2fa_enabled, is_mfa_enabled, two_factor_enabled')
            .eq('id', user.id)
            .maybeSingle();

          if (user2FAProfileError || !user2FAProfile) {
            authSucceeded = false;
            await supabase.auth.signOut();
            throw new Error('OAuth account 2FA state could not be verified.');
          }

          requires2FA = Boolean(
            user2FAProfile.is_2fa_enabled ||
            user2FAProfile.is_mfa_enabled ||
            user2FAProfile.two_factor_enabled
          );
        } catch (securityErr) {
          authSucceeded = false;
          await supabase.auth.signOut().catch(() => undefined);
          throw securityErr;
        }

        try {
          const { data: profile } = await supabase
            .from('profiles')
            .select('id, username_changed, username_changes_remaining, username_changed_count')
            .eq('id', user.id)
            .maybeSingle();

          if (!profile) {
            // Auth signup trigger owns profile creation and the sequence-backed
            // wallet_index. Never synthesize an unindexed profile in an OAuth callback.
            console.error('[OAuth Callback] Signup profile is missing; database allocator/trigger reconciliation is required.');
          } else if (profile.username_changed === null || profile.username_changed === undefined || profile.username_changes_remaining === null || profile.username_changes_remaining === undefined) {
            // Profile created by database trigger without explicit flags: grant 1-time username change
            await supabase
              .from('profiles')
              .update({
                username_changed: false,
                username_changes_remaining: 1,
                username_changed_count: 0,
              })
              .eq('id', user.id);
          }
        } catch (profileErr) {
          console.error('[OAuth Callback] OAuth profile check failed safely.', { errorCode: safeErrorLabel(profileErr) });
        }

        try {
          const accessToken = data.session?.access_token;
          if (!accessToken) {
            throw new Error('OAuth session access token is unavailable for authenticated wallet provisioning.');
          }

          const provisionResponse = await fetch(`${canonicalOrigin}/api/auth/provision-wallets`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${accessToken}`,
            },
            body: JSON.stringify({ userId: data.user.id }),
            cache: 'no-store',
          });

          if (!provisionResponse.ok) {
            const provisionResult = await provisionResponse.json().catch(() => null);
            const provisionCode = typeof provisionResult?.code === 'string' &&
              /^[A-Z0-9_]{1,64}$/.test(provisionResult.code)
              ? provisionResult.code
              : 'PROVISIONING_REJECTED';
            console.error('[OAuth Callback] Wallet provisioning was rejected.', {
              status: provisionResponse.status,
              errorCode: provisionCode,
            });
          }
        } catch (provErr) {
          console.error('[OAuth Callback] Auto-provisioning failed safely.', { errorCode: safeErrorLabel(provErr) });
        }
      }
    } catch (exchangeErr) {
      console.error('OAuth session exchange failed safely.', { errorCode: safeErrorLabel(exchangeErr) });
    }
  }

  // Never report a successful callback when the authorization code could not be exchanged.
  if (!authSucceeded) {
    const failureUrl = new URL('/login', canonicalOrigin);
    failureUrl.searchParams.set('error', 'oauth_callback_failed');
    return Response.redirect(failureUrl, 303);
  }

  const trustedOrigin = JSON.stringify(canonicalOrigin);
  const scriptNonce = randomBytes(18).toString('base64');
  const html = `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <title>Authenticating...</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; display: flex; align-items: center; justify-content: center; height: 100vh; margin: 0; background: #0f1423; color: #fff; }
    .spinner { width: 32px; height: 32px; border: 3px solid rgba(255,255,255,0.2); border-top-color: #3b82f6; border-radius: 50%; animation: spin 1s linear infinite; margin: 0 auto 16px; }
    @keyframes spin { to { transform: rotate(360deg); } }
    .box { text-align: center; }
  </style>
</head>
<body>
  <div class="box">
    <div class="spinner"></div>
    <div>Authentication complete. Redirecting...</div>
  </div>
  <script nonce="${scriptNonce}">
    try {
      var req2FA = ${requires2FA ? 'true' : 'false'};
      if (window.opener) {
        window.opener.postMessage({ type: req2FA ? 'OAUTH_2FA_REQUIRED' : 'OAUTH_AUTH_SUCCESS' }, ${trustedOrigin});
        if (req2FA) {
          window.location.href = '/auth/2fa';
        } else {
          setTimeout(function() { window.close(); }, 600);
        }
      } else {
        window.location.href = req2FA ? '/auth/2fa' : '/buy';
      }
    } catch (e) {
      window.location.href = (typeof req2FA !== 'undefined' && req2FA) ? '/auth/2fa' : '/buy';
    }
  </script>
</body>
</html>`;

  return new Response(html, {
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store, max-age=0',
      'Pragma': 'no-cache',
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': `default-src 'none'; script-src 'nonce-${scriptNonce}'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
    },
  });
}
