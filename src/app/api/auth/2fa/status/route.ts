import { NextResponse } from 'next/server';
import { createClient, getSupabaseAdminClient } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';

const privateNoStoreHeaders = {
  'Cache-Control': 'private, no-store, max-age=0, must-revalidate',
  Pragma: 'no-cache',
  Vary: 'Cookie, Authorization',
};

export async function GET() {
  try {
    const supabase = await createClient();
    const { data: { user }, error: authError } = await supabase.auth.getUser();

    if (authError || !user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: privateNoStoreHeaders });
    }

    const adminClient = getSupabaseAdminClient();
    const { data: profile, error: profileError } = await adminClient
      .from('profiles')
      .select('is_2fa_enabled, is_mfa_enabled, two_factor_enabled')
      .eq('id', user.id)
      .maybeSingle();

    // A failed or missing authoritative profile read must never be represented
    // as "2FA disabled"; callers must not mistake an infrastructure failure for
    // permission to bypass an authentication challenge.
    if (profileError || !profile) {
      console.error('[2FA status] Authoritative profile lookup failed:', profileError?.code || 'profile_not_found');
      return NextResponse.json(
        { success: false, error: 'Account security state could not be verified.' },
        { status: 503, headers: privateNoStoreHeaders },
      );
    }

    const is2FAEnabled = Boolean(
      profile.is_2fa_enabled || profile.is_mfa_enabled || profile.two_factor_enabled
    );

    return NextResponse.json({
      success: true,
      is_2fa_enabled: is2FAEnabled,
    }, { headers: privateNoStoreHeaders });
  } catch (err) {
    console.error('[2FA status] Unexpected failure:', err instanceof Error ? err.name : 'UnknownError');
    return NextResponse.json(
      { success: false, error: 'Two-factor status is temporarily unavailable.' },
      { status: 503, headers: privateNoStoreHeaders },
    );
  }
}
