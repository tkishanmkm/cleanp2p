import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { hasCompletedFirstLoginSetup } from '@/lib/legal-versions';

export const dynamic = 'force-dynamic';

function getSafeNextPath(value: string | null): string {
  const candidate = value?.trim() || '/dashboard';
  if (
    !candidate.startsWith('/') ||
    candidate.startsWith('//') ||
    candidate.includes('\\') ||
    /[\u0000-\u001f\u007f]/.test(candidate)
  ) {
    return '/dashboard';
  }

  try {
    const resolved = new URL(candidate, 'https://wayones.invalid');
    if (resolved.origin !== 'https://wayones.invalid') return '/dashboard';
    return `${resolved.pathname}${resolved.search}${resolved.hash}`;
  } catch {
    return '/dashboard';
  }
}

export async function GET(request: NextRequest) {
  try {
    const requestUrl = new URL(request.url);
    const code = requestUrl.searchParams.get('code');
    const next = getSafeNextPath(requestUrl.searchParams.get('next'));
    const origin = requestUrl.origin;

    const errorCode = requestUrl.searchParams.get('error');
    const errorDescription = requestUrl.searchParams.get('error_description');

    if (errorCode || errorDescription) {
      if (next.startsWith('/reset-password')) {
        const resetRedirect = new URL(`${origin}/reset-password`);
        resetRedirect.searchParams.set('error', errorDescription || errorCode || 'Verification failed');
        return NextResponse.redirect(resetRedirect.toString());
      }
      const errorRedirect = new URL(`${origin}/auth/auth-code-error`);
      if (errorCode) errorRedirect.searchParams.set('error', errorCode);
      if (errorDescription) errorRedirect.searchParams.set('error_description', errorDescription);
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
            console.error('[Auth Callback] Canonical signup profile could not be verified:', profileError?.code || 'profile_missing');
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
          console.error('[Auth Callback] Error verifying signup profile:', profileErr);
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
            console.error('[Auth Callback] Wallet provisioning was rejected:', {
              status: provisionResponse.status,
              code: provisionResult?.code || null,
              error: provisionResult?.error || 'No error details returned',
              userId: data.user.id,
            });
          }
          } catch (err) {
            console.error('[Auth Callback] Wallet provisioning failed:', err instanceof Error ? err.message : 'unknown error');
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
          console.error('[Auth Callback] Error checking 2FA state:', err2fa);
        }

        const destination = origin + postAuthNext;
        return NextResponse.redirect(destination);
      }

      console.error('[Auth Callback] exchangeCodeForSession error:', error?.message);
    }

    return NextResponse.redirect(`${origin}/auth/auth-code-error`);
  } catch (err) {
    console.error('[Auth Callback] Unexpected error during code exchange:', err);
    const fallbackOrigin = new URL(request.url).origin;
    return NextResponse.redirect(`${fallbackOrigin}/auth/auth-code-error`);
  }
}
