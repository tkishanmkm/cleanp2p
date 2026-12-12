import { NextRequest, NextResponse } from 'next/server';
import { createClient, getSupabaseAdminClient } from '@/lib/supabase/server';
import { verifyServerAdmin } from '@/lib/server-admin-auth';

export const dynamic = 'force-dynamic';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * Read the profile's stored KYC state only.
 * This endpoint deliberately makes no provider requests and never changes KYC state.
 */
async function readStoredKycStatus(req: NextRequest) {
  try {
    const sessionClient = await createClient();
    const { data: { user }, error: authError } = await sessionClient.auth.getUser();
    if (authError || !user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: { 'Cache-Control': 'no-store' } });
    }

    const requestedUserId = new URL(req.url).searchParams.get('userId')
      || new URL(req.url).searchParams.get('id');
    const targetUserId = requestedUserId || user.id;
    if (!UUID_RE.test(targetUserId)) {
      return NextResponse.json({ error: 'Invalid user ID' }, { status: 400, headers: { 'Cache-Control': 'no-store' } });
    }

    if (targetUserId !== user.id) {
      const adminAuth = await verifyServerAdmin(req);
      if (!adminAuth.authorized || !adminAuth.adminId || adminAuth.supportAdmin === true) {
        return NextResponse.json({ error: 'Forbidden' }, { status: 403, headers: { 'Cache-Control': 'no-store' } });
      }
    }

    const admin = getSupabaseAdminClient();
    const { data: profile, error } = await admin
      .from('profiles')
      .select('id, kyc_status, is_verified, id_verified, is_kyc_locked, kyc_retry_count, kyc_attempts, kyc_submitted_at, kyc_last_attempt_at')
      .eq('id', targetUserId)
      .maybeSingle();

    if (error || !profile) {
      return NextResponse.json({ error: 'Profile not found' }, { status: 404, headers: { 'Cache-Control': 'no-store' } });
    }

    return NextResponse.json(
      {
        success: true,
        status: profile.kyc_status || 'not_started',
        kyc_status: profile.kyc_status,
        is_verified: profile.is_verified === true,
        id_verified: profile.id_verified === true,
        is_kyc_locked: profile.is_kyc_locked === true,
        kyc_retry_count: profile.kyc_retry_count,
        kyc_attempts: profile.kyc_attempts,
        kyc_submitted_at: profile.kyc_submitted_at,
        kyc_last_attempt_at: profile.kyc_last_attempt_at,
        provider_check: 'disabled',
        provider_disabled: true,
        state_source: 'stored_profile_only',
      },
      { status: 200, headers: { 'Cache-Control': 'no-store' } },
    );
  } catch {
    return NextResponse.json({ error: 'KYC status is temporarily unavailable' }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
  }
}

export async function GET(req: NextRequest) {
  return readStoredKycStatus(req);
}

export async function POST(req: NextRequest) {
  return readStoredKycStatus(req);
}
