import { NextRequest, NextResponse } from 'next/server';
import { createHash } from 'node:crypto';
import { readBoundedJsonObject } from '@/lib/security/bounded-json';
import { getURL } from '@/lib/utils';
import { enforceApiRateLimit } from '@/lib/security/api-rate-limit';
import { createAdminClient } from '@/lib/supabase/admin';

export const dynamic = 'force-dynamic';

const MAX_BODY_BYTES = 8 * 1024;

export async function POST(request: NextRequest) {
  try {
    const rateLimited = await enforceApiRateLimit(request, {
      scope: 'auth:authorize_oauth',
      maxRequests: 15,
      windowSeconds: 300,
    });
    if (rateLimited) return rateLimited;

    const parsedBody = await readBoundedJsonObject(request, MAX_BODY_BYTES);
    if (!parsedBody.ok) {
      return NextResponse.json({ error: parsedBody.error }, { status: parsedBody.status });
    }

    const record = parsedBody.data;
    const email = typeof record.email === 'string' ? record.email.trim().toLowerCase() : '';
    const captchaToken = typeof record.captchaToken === 'string' ? record.captchaToken.trim() : '';
    if (
      email.length < 6 ||
      email.length > 254 ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
      captchaToken.length < 10 ||
      captchaToken.length > 4096
    ) {
      return NextResponse.json({ error: 'Enter the Google account email and complete the hCaptcha challenge.' }, { status: 400 });
    }

    const secret = process.env.HCAPTCHA_SECRET_KEY?.trim();
    const sitekey = process.env.NEXT_PUBLIC_HCAPTCHA_SITE_KEY?.trim();
    if (!secret || !sitekey) {
      console.error('[OAUTH AUTHORIZATION] CAPTCHA configuration is missing.');
      return NextResponse.json({ error: 'OAuth security verification is not configured on the application server.' }, { status: 503 });
    }

    const verificationBody = new URLSearchParams({
      secret,
      response: captchaToken,
      sitekey,
    });

    let verification: { success?: boolean; hostname?: string; 'error-codes'?: string[] };
    try {
      const response = await fetch('https://api.hcaptcha.com/siteverify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: verificationBody,
        cache: 'no-store',
        signal: AbortSignal.timeout(5_000),
      });
      if (!response.ok) {
        console.error('[OAUTH AUTHORIZATION] hCaptcha provider returned an unavailable response:', response.status);
        return NextResponse.json({ error: 'Security verification is temporarily unavailable. Please retry.' }, { status: 503 });
      }
      verification = await response.json();
    } catch (error) {
      console.error('[OAUTH AUTHORIZATION] hCaptcha verification failed:', error instanceof Error ? error.name : 'UnknownError');
      return NextResponse.json({ error: 'Security verification is temporarily unavailable. Please retry.' }, { status: 503 });
    }

    let requestHostname: string;
    try {
      const configuredOrigin = new URL(getURL());
      const isLocalDevelopment =
        process.env.NODE_ENV === 'development' &&
        (configuredOrigin.hostname === 'localhost' || configuredOrigin.hostname === '127.0.0.1');
      if (
        (configuredOrigin.protocol !== 'https:' && !isLocalDevelopment) ||
        configuredOrigin.username ||
        configuredOrigin.password
      ) {
        throw new Error('Invalid canonical application origin.');
      }
      requestHostname = configuredOrigin.hostname.toLowerCase();
    } catch {
      return NextResponse.json({ error: 'OAuth security verification is not configured on the application server.' }, { status: 503 });
    }

    const verifiedHostname = typeof verification.hostname === 'string'
      ? verification.hostname.toLowerCase()
      : '';
    if (verification.success !== true || verifiedHostname !== requestHostname) {
      return NextResponse.json({ error: 'Security CAPTCHA validation failed or expired. Please solve the challenge again.' }, { status: 403 });
    }

    const admin = createAdminClient();
    const { data: existingProfiles, error: profileLookupError } = await admin
      .from('profiles')
      .select('id')
      .eq('email', email)
      .limit(2);

    if (profileLookupError) {
      console.error('[OAUTH AUTHORIZATION] Existing account lookup failed:', profileLookupError.code);
      return NextResponse.json({ error: 'Account authorization is temporarily unavailable. Please retry.' }, { status: 503 });
    }

    if (!existingProfiles?.length) {
      const emailHash = createHash('sha256').update(email, 'utf8').digest('hex');
      const { data: permitIssued, error: permitError } = await admin.rpc(
        'issue_oauth_registration_permit',
        { p_email_hash: emailHash }
      );

      if (permitError || permitIssued !== true) {
        const isRateLimited = permitError?.details?.includes('OAUTH_REGISTRATION_RATE_LIMITED');
        if (isRateLimited) {
          return NextResponse.json({ error: 'Too many registration attempts. Please try again later.' }, { status: 429 });
        }
        console.error('[OAUTH AUTHORIZATION] Registration permit issuance failed:', permitError?.code || 'invalid_rpc_response');
        return NextResponse.json({ error: 'New account authorization is temporarily unavailable. Please retry.' }, { status: 503 });
      }
    }

    return NextResponse.json(
      { success: true },
      { headers: { 'Cache-Control': 'no-store, max-age=0' } }
    );
  } catch (error) {
    console.error('[OAUTH AUTHORIZATION] Request failed:', error instanceof Error ? error.name : 'UnknownError');
    return NextResponse.json({ error: 'Could not verify this OAuth request. Please retry.' }, { status: 500 });
  }
}
