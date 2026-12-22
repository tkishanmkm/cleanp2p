import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdminClient } from '@/utils/supabase/server';
import { verifyServerAdmin } from '@/lib/server-admin-auth';
import { enforceApiRateLimit } from '@/lib/security/api-rate-limit';
import { readBoundedJsonObject } from '@/lib/security/bounded-json';
import { getActiveP2PRestrictions, getUserActiveTradeCapacity } from '@/lib/p2p-safety/p2p-policy';

export const dynamic = 'force-dynamic';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const ALLOWED_ACTIONS = new Set([
  'pause_ads',
  'reinstate_ads',
  'suspend_p2p',
  'restrict_buy',
  'restrict_sell',
  'record_warning',
  'resolve_responsibility',
  'extend_or_reduce_restriction',
  'release_restriction',
  'review_appeal',
  'escalate_money_mule',
]);

export async function GET(req: NextRequest) {
  try {
    const auth = await verifyServerAdmin(req, { allowSupportReadOnly: true });
    if (!auth.authorized || !auth.adminId) {
      return auth.response || NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const rateLimited = await enforceApiRateLimit(req, {
      scope: 'admin:p2p_risk_read',
      userId: auth.adminId,
      maxRequests: 60,
      windowSeconds: 300,
    });
    if (rateLimited) return rateLimited;

    const targetUserId = (req.nextUrl.searchParams.get('userId') || '').trim();
    const admin = getSupabaseAdminClient();

    if (targetUserId && !UUID_RE.test(targetUserId)) {
      return NextResponse.json({ error: 'Invalid userId query parameter.' }, { status: 400 });
    }

    if (targetUserId) {
      const [capacity, restrictions, repRes, adsRes, appealsRes, eventsRes, claimsRes] = await Promise.all([
        getUserActiveTradeCapacity(admin, targetUserId),
        getActiveP2PRestrictions(admin, targetUserId).catch(() => []),
        admin.rpc('compute_user_p2p_30d_reputation', { p_user_id: targetUserId }).then((r: any) => r.data || null, () => null),
        admin.from('p2p_ads').select('id, public_ad_id, asset_symbol, fiat_symbol, status, active, pause_reason').eq('user_id', targetUserId).neq('status', 'DELETED'),
        admin.from('p2p_appeals').select('*').eq('user_id', targetUserId).order('created_at', { ascending: false }).limit(20),
        admin.from('p2p_responsibility_events').select('*').eq('subject_user_id', targetUserId).order('created_at', { ascending: false }).limit(30),
        admin.from('p2p_payment_reference_claims').select('id, trade_id, payer_name_match_status, duplicate_reference_detected, duplicate_receipt_detected, escalate_money_mule, created_at').eq('submitter_id', targetUserId).order('created_at', { ascending: false }).limit(20),
      ]);

      return NextResponse.json({
        success: true,
        targetUserId,
        capacity,
        restrictions,
        reputation: repRes,
        ads: adsRes.data || [],
        activeAdsCount: (adsRes.data || []).filter((a: any) => a.active === true).length,
        appeals: appealsRes.data || [],
        responsibilityEvents: eventsRes.data || [],
        paymentProofAlerts: claimsRes.data || [],
      });
    }

    const [restrictionsRes, appealsRes, alertsRes] = await Promise.all([
      admin.from('p2p_user_restrictions').select('*').order('created_at', { ascending: false }).limit(30),
      admin.from('p2p_appeals').select('*').order('created_at', { ascending: false }).limit(30),
      admin.from('p2p_payment_reference_claims').select('id, trade_id, submitter_id, payer_name_match_status, duplicate_reference_detected, duplicate_receipt_detected, escalate_money_mule, created_at').eq('escalate_money_mule', true).order('created_at', { ascending: false }).limit(30),
    ]);

    return NextResponse.json({
      success: true,
      recentRestrictions: restrictionsRes.data || [],
      pendingAppeals: appealsRes.data || [],
      moneyMuleAndProofAlerts: alertsRes.data || [],
    });
  } catch (err: any) {
    console.error('[GET /api/admin/p2p/risk] error:', { name: err?.name || 'Error' });
    return NextResponse.json({ error: 'Unable to load P2P risk telemetry.' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const auth = await verifyServerAdmin(req);
    if (!auth.authorized || !auth.adminId) {
      return auth.response || NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    // Strict separation of duties: support admins never exercise full enforcement or custody powers.
    if (auth.supportAdmin === true || auth.supportReadOnly === true) {
      return NextResponse.json(
        { success: false, code: 'FULL_ADMIN_REQUIRED', error: 'Full administrator authorization is required for P2P enforcement actions.' },
        { status: 403 },
      );
    }

    const rateLimited = await enforceApiRateLimit(req, {
      scope: 'admin:p2p_risk_mutate',
      userId: auth.adminId,
      maxRequests: 30,
      windowSeconds: 300,
    });
    if (rateLimited) return rateLimited;

    const bounded = await readBoundedJsonObject(req, 16 * 1024);
    if (!bounded.ok) {
      return NextResponse.json({ error: bounded.error }, { status: bounded.status });
    }
    const body = bounded.data;

    const action = typeof body.action === 'string' ? body.action.trim() : '';
    const targetUserId = typeof body.targetUserId === 'string' ? body.targetUserId.trim() : '';
    const reason = typeof body.reason === 'string' ? body.reason.trim() : '';

    if (!ALLOWED_ACTIONS.has(action)) {
      return NextResponse.json({ error: 'Unsupported P2P risk action.' }, { status: 400 });
    }
    if (!UUID_RE.test(targetUserId)) {
      return NextResponse.json({ error: 'Valid targetUserId UUID is required.' }, { status: 400 });
    }
    if (reason.length < 10 || reason.length > 2000) {
      return NextResponse.json({ error: 'A mandatory administrator reason (10-2000 chars) is required.' }, { status: 400 });
    }

    const admin = getSupabaseAdminClient();
    // Enforce server-verified active admin identity (not JWT metadata) before mutating P2P risk state.
    const { data: isActiveAdmin, error: adminCheckErr } = await admin.rpc('is_active_admin_identity', {
      p_user_id: auth.adminId,
    });
    if (adminCheckErr || isActiveAdmin !== true) {
      return NextResponse.json({ error: 'Active administrator verification failed.' }, { status: adminCheckErr ? 503 : 403 });
    }

    const beforeRestrictions = await getActiveP2PRestrictions(admin, targetUserId).catch(() => []);
    const nowIso = new Date().toISOString();
    let afterState: Record<string, unknown> = { action, targetUserId };

    if (action === 'pause_ads') {
      await admin.from('ads').update({ active: false, is_active: false, status: 'paused', pause_reason: 'admin_paused', paused_by_system: false, paused_at: nowIso, auto_restore_eligible: false, updated_at: nowIso }).eq('user_id', targetUserId).neq('status', 'DELETED');
      await admin.from('p2p_ads').update({ active: false, is_active: false, status: 'PAUSED', pause_reason: 'admin_paused', paused_by_system: false, paused_at: nowIso, auto_restore_eligible: false }).eq('user_id', targetUserId).neq('status', 'DELETED');
    } else if (action === 'reinstate_ads') {
      await admin.from('ads').update({ active: true, is_active: true, status: 'active', pause_reason: null, paused_by_system: false, paused_at: null, auto_restore_eligible: false, updated_at: nowIso }).eq('user_id', targetUserId).in('pause_reason', ['admin_paused', 'non_response_cooldown', 'active_trade_cap']).neq('status', 'DELETED');
      await admin.from('p2p_ads').update({ active: true, is_active: true, status: 'ACTIVE', pause_reason: null, paused_by_system: false, paused_at: null, auto_restore_eligible: false }).eq('user_id', targetUserId).in('pause_reason', ['admin_paused', 'non_response_cooldown', 'active_trade_cap']).neq('status', 'DELETED');
    } else if (action === 'suspend_p2p' || action === 'restrict_buy' || action === 'restrict_sell') {
      const hours = Math.min(720, Math.max(1, Number(body.hours || 24)));
      const expiresAt = new Date(Date.now() + hours * 3600_000).toISOString();
      const scope = action === 'suspend_p2p' ? 'all_p2p' : action === 'restrict_buy' ? 'buy_only' : 'sell_only';
      const { data: row, error } = await admin
        .from('p2p_user_restrictions')
        .insert({
          restriction_dedupe_key: `admin:${action}:${targetUserId}:${Date.now()}`,
          user_id: targetUserId,
          scope,
          reason_code: `ADMIN_${action.toUpperCase()}`,
          reason_detail: reason,
          starts_at: nowIso,
          expires_at: expiresAt,
          requires_admin_review: action === 'suspend_p2p',
          status: 'active',
        })
        .select('id, scope, expires_at')
        .single();
      if (error) return NextResponse.json({ error: 'Unable to apply restriction.' }, { status: 503 });
      afterState = row;
    } else if (action === 'release_restriction' || action === 'extend_or_reduce_restriction') {
      const restrictionId = typeof body.restrictionId === 'string' && UUID_RE.test(body.restrictionId) ? body.restrictionId : '';
      if (!restrictionId) return NextResponse.json({ error: 'restrictionId is required.' }, { status: 400 });
      if (action === 'release_restriction') {
        const { error } = await admin
          .from('p2p_user_restrictions')
          .update({ status: 'lifted', lifted_by: auth.adminId, lifted_reason: reason, lifted_at: nowIso })
          .eq('id', restrictionId)
          .eq('user_id', targetUserId);
        if (error) return NextResponse.json({ error: 'Unable to lift restriction.' }, { status: 503 });
      } else {
        const hours = Math.min(720, Math.max(1, Number(body.hours || 24)));
        const newExpiry = new Date(Date.now() + hours * 3600_000).toISOString();
        const { error } = await admin
          .from('p2p_user_restrictions')
          .update({ expires_at: newExpiry })
          .eq('id', restrictionId)
          .eq('user_id', targetUserId);
        if (error) return NextResponse.json({ error: 'Unable to update restriction expiry.' }, { status: 503 });
        afterState = { restrictionId, expires_at: newExpiry };
      }
    } else if (action === 'review_appeal') {
      const appealId = typeof body.appealId === 'string' && UUID_RE.test(body.appealId) ? body.appealId : '';
      const decision = body.decision === 'upheld_reversed' ? 'upheld_reversed' : 'denied';
      if (!appealId) return NextResponse.json({ error: 'appealId is required.' }, { status: 400 });
      const { data: appeal } = await admin.from('p2p_appeals').update({
        status: decision,
        reviewed_by: auth.adminId,
        review_note: reason,
        reviewed_at: nowIso,
      }).eq('id', appealId).eq('user_id', targetUserId).select('restriction_id').maybeSingle();
      if (decision === 'upheld_reversed' && appeal?.restriction_id) {
        await admin.from('p2p_user_restrictions').update({
          status: 'appealed_reversed',
          lifted_by: auth.adminId,
          lifted_reason: reason,
          lifted_at: nowIso,
        }).eq('id', appeal.restriction_id);
      }
      afterState = { appealId, decision };
    } else if (action === 'escalate_money_mule' || action === 'record_warning') {
      const tradeId = typeof body.tradeId === 'string' && UUID_RE.test(body.tradeId) ? body.tradeId : null;
      await admin.rpc('record_p2p_responsibility_event', {
        p_event_dedupe_key: `admin:${action}:${targetUserId}:${Date.now()}`,
        p_subject_user_id: targetUserId,
        p_trade_id: tradeId,
        p_event_kind: action === 'escalate_money_mule' ? 'money_mule_flag' : 'fraud_signal',
        p_fault_actor: action === 'escalate_money_mule' ? 'buyer' : 'none',
        p_counts_as_strike: action === 'escalate_money_mule',
        p_notification_delivered_at: nowIso,
        p_response_deadline_at: nowIso,
        p_evidence: { reason, recorded_by: auth.adminId },
        p_verified_by_actor: auth.adminId,
      });
    } else if (action === 'resolve_responsibility') {
      const tradeId = typeof body.tradeId === 'string' && UUID_RE.test(body.tradeId) ? body.tradeId : null;
      const eventKind = typeof body.eventKind === 'string' ? body.eventKind : 'no_fault_cancel';
      const faultActor = typeof body.faultActor === 'string' ? body.faultActor : 'none';
      const countsAsStrike = body.countsAsStrike === true;
      await admin.rpc('record_p2p_responsibility_event', {
        p_event_dedupe_key: `admin_resp:${targetUserId}:${tradeId || 'none'}:${Date.now()}`,
        p_subject_user_id: targetUserId,
        p_trade_id: tradeId,
        p_event_kind: eventKind,
        p_fault_actor: faultActor,
        p_counts_as_strike: countsAsStrike,
        p_notification_delivered_at: nowIso,
        p_response_deadline_at: nowIso,
        p_evidence: { reason, resolved_by: auth.adminId },
        p_verified_by_actor: auth.adminId,
      });
    }

    // Immutable enforcement audit log + admin_audit_logs
    await admin.from('p2p_enforcement_audit_logs').insert({
      target_user_id: targetUserId,
      actor_id: auth.adminId,
      action,
      reason,
      before_state: { restrictions: beforeRestrictions },
      after_state: afterState,
    });
    await admin.from('admin_audit_logs').insert({
      admin_id: auth.adminId,
      admin_email: auth.adminEmail || auth.user?.email || null,
      action: `p2p_risk:${action}`,
      target_id: targetUserId,
      target_user_id: targetUserId,
      details: { reason, before_restrictions: beforeRestrictions, after_state: afterState },
    });

    return NextResponse.json({ success: true, action, targetUserId, afterState });
  } catch (err: any) {
    console.error('[POST /api/admin/p2p/risk] error:', { name: err?.name || 'Error' });
    return NextResponse.json({ error: 'Unable to execute P2P risk enforcement action.' }, { status: 500 });
  }
}
