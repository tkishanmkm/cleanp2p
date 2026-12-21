import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { hasCompletedFirstLoginSetup } from '@/lib/legal-versions';
import { getURL } from '@/lib/utils';
import { safeErrorLabel } from '@/lib/security/safe-log';
import { safeInternalRedirectTarget } from '@/lib/security/safe-internal-redirect';

export const dynamic = 'force-dynamic';

function getSafeNextPath(value: string | null): string {
  return safeInternalRedirectTarget(value, '/dashboard');
}

export async function GET(request: NextRequest) {
  try {
    const requestUrl = new URL(request.url);
    const configuredUrl = new URL(getURL());
    const isLocalDevelopment =
      process.env.NODE_ENV === 'development' &&
      (configuredUrl.hostname === 'localhost' || configuredUrl.hostname === '127.0.0.1');
    if (
      (configuredUrl.protocol !== 'https:' && !isLocalDevelopment) ||
      configuredUrl.username ||
      configuredUrl.password
    ) {
      return new Response('Authentication configuration is unavailable.', {
        status: 503,
        headers: { 'Cache-Control': 'no-store', 'Content-Type': 'text/plain; charset=utf-8' },
      });
    }
    const code = requestUrl.searchParams.get('code');
    const next = getSafeNextPath(requestUrl.searchParams.get('next'));
    const origin = configuredUrl.origin;

    const providerError = requestUrl.searchParams.get('error');
    if (providerError) {
      // Never reflect provider-controlled error descriptions into a page URL.
      if (next.startsWith('/reset-password')) {
        const resetRedirect = new URL(`${origin}/reset-password`);
        resetRedirect.searchParams.set('error', 'verification_failed');
        return NextResponse.redirect(resetRedirect.toString());
      }
      const errorRedirect = new URL(`${origin}/auth/auth-code-error`);
      errorRedirect.searchParams.set('error', 'oauth_callback_failed');
      return NextResponse.redirect(errorRedirect.toString());
    }

    if (code) {
      const supabase = await createClient();
      const { data, error } = await supabase.auth.exchangeCodeForSession(code);

      if (!error && data?.user) {
        const user = data.user;
        let isOnboardingComplete = false;

        // The canonical Auth trigger must create the profile and wallet index.
        // First-time users remain limited to onboarding until legal and identity setup is accepted.
        try {
          const { data: profile, error: profileError } = await supabase
            .from('profiles')
            .select('id, username_changed, username_changes_remaining, username_changed_count, onboarding_completed, dob, date_of_birth, security_question, terms_accepted_at, terms_accepted_version, privacy_policy_accepted_at, privacy_policy_accepted_version')
            .eq('id', user.id)
            .maybeSingle();

          if (profileError || !profile) {
            console.error('[Auth Callback] Canonical signup profile could not be verified.', {
              errorCode: profileError ? safeErrorLabel(profileError) : 'PROFILE_MISSING',
            });
            return NextResponse.redirect(origin + '/auth/auth-code-error');
          }

          isOnboardingComplete = hasCompletedFirstLoginSetup(profile);
          if (profile.username_changed === null || profile.username_changed === undefined || profile.username_changes_remaining === null || profile.username_changes_remaining === undefined) {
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
          console.error('[Auth Callback] Signup profile verification failed safely.', { errorCode: safeErrorLabel(profileErr) });
          return NextResponse.redirect(origin + '/auth/auth-code-error');
        }

        const postAuthNext = isOnboardingComplete ? next : '/onboarding';

        // Provision addresses with the user token only after first-login completion.
        // A server-side fetch does not inherit the browser's Supabase cookies.
        if (isOnboardingComplete) {
          try {
            const accessToken = data.session?.access_token;
          if (!accessToken) {
            throw new Error('OAuth session access token is unavailable for authenticated wallet provisioning.');
          }

          const provisionResponse = await fetch(`${origin}/api/auth/provision-wallets`, {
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
            console.error('[Auth Callback] Wallet provisioning was rejected.', {
              status: provisionResponse.status,
              errorCode: provisionCode,
            });
          }
          } catch (err) {
            console.error('[Auth Callback] Wallet provisioning failed safely.', { errorCode: safeErrorLabel(err) });
          }
        }

        // Check if user has 2FA enabled; if so, redirect to 2FA challenge before protected routes
        try {
          const { data: user2FAProfile } = await supabase
            .from('profiles')
            .select('is_2fa_enabled, is_mfa_enabled, two_factor_enabled')
            .eq('id', user.id)
            .maybeSingle();

          const is2FAActive = Boolean(
            user2FAProfile?.is_2fa_enabled ||
            user2FAProfile?.is_mfa_enabled ||
            user2FAProfile?.two_factor_enabled
          );

          if (is2FAActive) {
            const challengeUrl = new URL(`${origin}/auth/2fa`);
            challengeUrl.searchParams.set('next', postAuthNext);
            return NextResponse.redirect(challengeUrl.toString());
          }
        } catch (err2fa) {
          console.error('[Auth Callback] 2FA state check failed safely.', { errorCode: safeErrorLabel(err2fa) });
        }

        const destination = origin + postAuthNext;
        return NextResponse.redirect(destination);
      }

      console.error('[Auth Callback] Session exchange failed safely.', { errorCode: safeErrorLabel(error) });
    }

    return NextResponse.redirect(`${origin}/auth/auth-code-error`);
  } catch (err) {
    console.error('[Auth Callback] Unexpected error during code exchange.', { errorCode: safeErrorLabel(err) });
    return new Response('Authentication callback failed. Return to the application and try again.', {
      status: 503,
      headers: { 'Cache-Control': 'no-store', 'Content-Type': 'text/plain; charset=utf-8' },
    });
  }
}
