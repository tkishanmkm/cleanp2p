import { NextRequest, NextResponse } from 'next/server';
import { createClient, getSupabaseAdminClient } from '@/utils/supabase/server';
import { enforceApiRateLimit } from '@/lib/security/api-rate-limit';
import {
  getActiveP2PRestrictions,
  getUserActiveTradeCapacity,
  MIN_ADVERTISER_COMPLETION_RATE_PCT,
  MIN_ADVERTISER_SAMPLE_ORDERS,
} from '@/lib/p2p-safety/p2p-policy';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  try {
    const supabase = await createClient();
    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();

    if (authError || !user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const rateLimited = await enforceApiRateLimit(req, {
      scope: 'p2p:safety_status',
      userId: user.id,
      maxRequests: 60,
      windowSeconds: 300,
      failClosedInProduction: false,
    });
    if (rateLimited) return rateLimited;

    const admin = getSupabaseAdminClient();
    const capacity = await getUserActiveTradeCapacity(admin, user.id);
    const restrictions = await getActiveP2PRestrictions(admin, user.id).catch(() => []);

    // Load paused ads metadata for transparency
    const { data: pausedAds } = await admin
      .from('p2p_ads')
      .select('id, public_ad_id, ad_type, asset_symbol, fiat_symbol, status, pause_reason, paused_by_system, paused_at, auto_restore_eligible')
      .eq('user_id', user.id)
      .neq('status', 'DELETED')
      .limit(20);

    // Load 30-day reputation metrics if RPC installed
    let reputation: Record<string, unknown> | null = null;
    try {
      const { data: rep, error: repErr } = await admin.rpc('compute_user_p2p_30d_reputation', {
        p_user_id: user.id,
      });
      if (!repErr && rep) {
        reputation = rep as Record<string, unknown>;
      }
    } catch {
      reputation = null;
    }

    if (!reputation) {
      reputation = {
        user_id: user.id,
        window_days: 30,
        completed_orders: 0,
        valid_orders: 0,
        completion_rate: 100,
        min_sample_orders: MIN_ADVERTISER_SAMPLE_ORDERS,
        min_completion_rate_pct: MIN_ADVERTISER_COMPLETION_RATE_PCT,
        meets_advertiser_floor: true,
      };
    }

    // Load user's own appeals
    const { data: appeals } = await admin
      .from('p2p_appeals')
      .select('id, restriction_id, event_id, trade_id, reason, status, review_note, reviewed_at, created_at')
      .eq('user_id', user.id)
      .order('created_at', { ascending: false })
      .limit(20)
      .then((res: any) => res, () => ({ data: [] }));

    return NextResponse.json(
      {
        success: true,
        capacity,
        restrictions,
        pausedAds: (pausedAds || []).filter(
          (row: any) => row.pause_reason || String(row.status || '').toUpperCase() !== 'ACTIVE',
        ),
        reputation,
        appeals: appeals || [],
      },
      { headers: { 'Cache-Control': 'no-store, max-age=0' } },
    );
  } catch (err: any) {
    console.error('[GET /api/p2p/safety-status] error:', { name: err?.name || 'Error' });
    return NextResponse.json({ error: 'Unable to load P2P safety status.' }, { status: 500 });
  }
}
