import { NextRequest, NextResponse } from 'next/server';
import { createClient, getSupabaseAdminClient } from '@/utils/supabase/server';
import { enforceApiRateLimit } from '@/lib/security/api-rate-limit';
import { readBoundedJsonObject } from '@/lib/security/bounded-json';
import { safeErrorLabel } from '@/lib/security/safe-log';

export const dynamic = 'force-dynamic';
export const REGULATORY_DECLARATION_VERSION = 'wayones-kyc-regulatory-2026-12-v1';

async function getAuthenticatedUser() {
  const supabase = await createClient();
  const { data: { user }, error } = await supabase.auth.getUser();
  return { user, error };
}

export async function GET(request: NextRequest) {
  try {
    const { user, error } = await getAuthenticatedUser();
    if (error || !user) {
      return NextResponse.json({ error: 'Authentication required.' }, { status: 401 });
    }

    const rateLimited = await enforceApiRateLimit(request, {
      scope: 'kyc:regulatory_declaration_status',
      userId: user.id,
      maxRequests: 30,
      windowSeconds: 300,
    });
    if (rateLimited) return rateLimited;

    const admin = getSupabaseAdminClient();
    const { data, error: lookupError } = await admin
      .from('kyc_regulatory_declarations')
      .select('id, declaration_version, declared_at')
      .eq('user_id', user.id)
      .eq('declaration_version', REGULATORY_DECLARATION_VERSION)
      .order('declared_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (lookupError) {
      console.error('[KYC DECLARATION] Status lookup failed.', { code: safeErrorLabel(lookupError) });
      return NextResponse.json({ error: 'Unable to verify regulatory declarations.' }, { status: 503 });
    }

    return NextResponse.json({
      recorded: Boolean(data),
      declarationVersion: data?.declaration_version || null,
      declaredAt: data?.declared_at || null,
    }, { headers: { 'Cache-Control': 'no-store, max-age=0' } });
  } catch (error) {
    console.error('[KYC DECLARATION] Status request failed.', { code: safeErrorLabel(error) });
    return NextResponse.json({ error: 'Unable to verify regulatory declarations.' }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const { user, error } = await getAuthenticatedUser();
    if (error || !user) {
      return NextResponse.json({ error: 'Authentication required.' }, { status: 401 });
    }

    const rateLimited = await enforceApiRateLimit(request, {
      scope: 'kyc:regulatory_declaration_submit',
      userId: user.id,
      maxRequests: 5,
      windowSeconds: 3600,
    });
    if (rateLimited) return rateLimited;

    const body = await readBoundedJsonObject(request, 2048);
    if (!body.ok) {
      return NextResponse.json({ error: body.error }, { status: body.status });
    }

    if (
      body.data.nonUsResident !== true ||
      body.data.notPoliticallyExposedPerson !== true ||
      Object.keys(body.data).some((key) => !['nonUsResident', 'notPoliticallyExposedPerson'].includes(key))
    ) {
      return NextResponse.json({
        error: 'Both regulatory declarations must be affirmatively confirmed before identity verification.',
        code: 'REGULATORY_DECLARATIONS_REQUIRED',
      }, { status: 400 });
    }

    const admin = getSupabaseAdminClient();
    const { data: existing, error: lookupError } = await admin
      .from('kyc_regulatory_declarations')
      .select('id, declared_at')
      .eq('user_id', user.id)
      .eq('declaration_version', REGULATORY_DECLARATION_VERSION)
      .order('declared_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (lookupError) {
      console.error('[KYC DECLARATION] Existing declaration lookup failed.', { code: safeErrorLabel(lookupError) });
      return NextResponse.json({ error: 'Unable to save your declarations. Please retry.' }, { status: 503 });
    }

    if (existing) {
      return NextResponse.json({
        success: true,
        alreadyRecorded: true,
        declarationVersion: REGULATORY_DECLARATION_VERSION,
        declaredAt: existing.declared_at,
      }, { headers: { 'Cache-Control': 'no-store, max-age=0' } });
    }

    const { data: inserted, error: insertError } = await admin
      .from('kyc_regulatory_declarations')
      .insert({
        user_id: user.id,
        declaration_version: REGULATORY_DECLARATION_VERSION,
        non_us_resident: true,
        not_politically_exposed_person: true,
      })
      .select('id, declared_at')
      .single();

    if (insertError?.code === '23505') {
      // Concurrent submissions for the same signed-in user and version are
      // idempotent; the unique index is the final arbiter of the race.
      const { data: concurrentExisting, error: concurrentLookupError } = await admin
        .from('kyc_regulatory_declarations')
        .select('id, declared_at')
        .eq('user_id', user.id)
        .eq('declaration_version', REGULATORY_DECLARATION_VERSION)
        .limit(1)
        .maybeSingle();
      if (!concurrentLookupError && concurrentExisting) {
        return NextResponse.json({
          success: true,
          alreadyRecorded: true,
          declarationVersion: REGULATORY_DECLARATION_VERSION,
          declaredAt: concurrentExisting.declared_at,
        }, { headers: { 'Cache-Control': 'no-store, max-age=0' } });
      }
    }

    if (insertError || !inserted) {
      console.error('[KYC DECLARATION] Insert failed.', { code: safeErrorLabel(insertError) });
      return NextResponse.json({ error: 'Unable to save your declarations. Please retry.' }, { status: 503 });
    }

    return NextResponse.json({
      success: true,
      alreadyRecorded: false,
      declarationVersion: REGULATORY_DECLARATION_VERSION,
      declaredAt: inserted.declared_at,
    }, { headers: { 'Cache-Control': 'no-store, max-age=0' } });
  } catch (error) {
    console.error('[KYC DECLARATION] Submission failed.', { code: safeErrorLabel(error) });
    return NextResponse.json({ error: 'Unable to save your declarations.' }, { status: 500 });
  }
}
