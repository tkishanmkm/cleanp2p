import { NextRequest, NextResponse } from 'next/server';
import { createClient, getSupabaseAdminClient } from '@/utils/supabase/server';
import { enforceApiRateLimit } from '@/lib/security/api-rate-limit';
import { readBoundedJsonObject } from '@/lib/security/bounded-json';

export const dynamic = 'force-dynamic';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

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
      scope: 'p2p:appeals_read',
      userId: user.id,
      maxRequests: 40,
      windowSeconds: 300,
    });
    if (rateLimited) return rateLimited;

    const admin = getSupabaseAdminClient();
    const { data, error } = await admin
      .from('p2p_appeals')
      .select('id, restriction_id, event_id, trade_id, reason, status, review_note, reviewed_at, created_at')
      .eq('user_id', user.id)
      .order('created_at', { ascending: false })
      .limit(30);

    if (error) {
      if (String(error.code || '') === '42P01' || String(error.code || '') === 'PGRST205') {
        return NextResponse.json({ success: true, appeals: [] });
      }
      return NextResponse.json({ error: 'Unable to load appeals right now.' }, { status: 503 });
    }

    return NextResponse.json({ success: true, appeals: data || [] });
  } catch {
    return NextResponse.json({ error: 'Unable to load appeals right now.' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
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
      scope: 'p2p:appeals_submit',
      userId: user.id,
      maxRequests: 10,
      windowSeconds: 300,
    });
    if (rateLimited) return rateLimited;

    const bounded = await readBoundedJsonObject(req, 16 * 1024);
    if (!bounded.ok) {
      return NextResponse.json({ error: bounded.error }, { status: bounded.status });
    }

    const body = bounded.data;
    const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
    if (reason.length < 10 || reason.length > 4000) {
      return NextResponse.json(
        { error: 'Please explain your appeal clearly (10 to 4000 characters).', code: 'INVALID_APPEAL_REASON' },
        { status: 400 },
      );
    }

    const restrictionId = typeof body.restrictionId === 'string' && UUID_RE.test(body.restrictionId.trim())
      ? body.restrictionId.trim()
      : null;
    const eventId = typeof body.eventId === 'string' && UUID_RE.test(body.eventId.trim())
      ? body.eventId.trim()
      : null;
    const tradeId = typeof body.tradeId === 'string' && UUID_RE.test(body.tradeId.trim())
      ? body.tradeId.trim()
      : null;
    const evidenceRefs = Array.isArray(body.evidenceRefs)
      ? body.evidenceRefs.filter((v): v is string => typeof v === 'string' && v.trim().length > 0).slice(0, 10)
      : [];

    const admin = getSupabaseAdminClient();
    if (restrictionId) {
      const { data: restriction } = await admin
        .from('p2p_user_restrictions')
        .select('id, user_id')
        .eq('id', restrictionId)
        .maybeSingle();
      if (!restriction || restriction.user_id !== user.id) {
        return NextResponse.json({ error: 'You can only appeal restrictions assigned to your own account.' }, { status: 403 });
      }
    }

    // Users are never penalized for filing a legitimate appeal.
    const { data: inserted, error } = await admin
      .from('p2p_appeals')
      .insert({
        user_id: user.id,
        restriction_id: restrictionId,
        event_id: eventId,
        trade_id: tradeId,
        reason,
        evidence_refs: evidenceRefs,
        status: 'pending',
      })
      .select('id, status, created_at')
      .single();

    if (error || !inserted) {
      console.error('[POST /api/p2p/appeals] insert error:', error?.code || 'UNKNOWN');
      return NextResponse.json({ error: 'Unable to submit your appeal right now.' }, { status: 503 });
    }

    return NextResponse.json(
      {
        success: true,
        appeal: inserted,
        message: 'Your appeal has been logged for moderator review. Submitting an appeal never penalizes your reputation score.',
      },
      { status: 201 },
    );
  } catch (err: any) {
    console.error('[POST /api/p2p/appeals] error:', { name: err?.name || 'Error' });
    return NextResponse.json({ error: 'Unable to submit your appeal right now.' }, { status: 500 });
  }
}
