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

    const parseOptionalUuid = (value: unknown, field: string): string | null => {
      if (value === undefined || value === null) return null;
      if (typeof value !== 'string' || !UUID_RE.test(value.trim())) {
        throw new Error('INVALID_REFERENCE:' + field);
      }
      return value.trim();
    };

    let restrictionId: string | null;
    let eventId: string | null;
    let tradeId: string | null;
    try {
      restrictionId = parseOptionalUuid(body.restrictionId, 'restrictionId');
      eventId = parseOptionalUuid(body.eventId, 'eventId');
      tradeId = parseOptionalUuid(body.tradeId, 'tradeId');
    } catch {
      return NextResponse.json(
        { error: 'Restriction, event, and trade references must be valid identifiers.', code: 'INVALID_APPEAL_REFERENCE' },
        { status: 400 },
      );
    }

    if (!restrictionId && !eventId && !tradeId) {
      return NextResponse.json(
        { error: 'An appeal must reference a restriction, responsibility event, or trade.', code: 'APPEAL_REFERENCE_REQUIRED' },
        { status: 400 },
      );
    }

    const rawEvidenceRefs = body.evidenceRefs ?? [];
    if (!Array.isArray(rawEvidenceRefs) || rawEvidenceRefs.length > 20 ||
        rawEvidenceRefs.some((value) =>
          typeof value !== 'string' || value.trim().length === 0 || value.trim().length > 2048
        )) {
      return NextResponse.json(
        { error: 'Evidence references must be an array of at most 20 non-empty strings (maximum 2048 characters each).', code: 'INVALID_APPEAL_EVIDENCE' },
        { status: 400 },
      );
    }
    const evidenceRefs = rawEvidenceRefs.map((value: string) => value.trim());

    // The authenticated RPC derives user_id from auth.uid() and atomically checks
    // ownership/linkage for every supplied reference. Do not use the service-role
    // client to insert this row: that would bypass the database ownership boundary.
    const { data: submitted, error } = await supabase.rpc('submit_p2p_appeal', {
      p_restriction_id: restrictionId,
      p_event_id: eventId,
      p_trade_id: tradeId,
      p_reason: reason,
      p_evidence_refs: evidenceRefs,
    });

    if (error || !submitted || submitted.success !== true || !submitted.appeal_id) {
      const code = String(error?.code || '');
      console.error('[POST /api/p2p/appeals] submission RPC failed:', code || 'INVALID_RESPONSE');
      const status = code === '42501' ? 403 : code === '22023' ? 400 : code === '23505' ? 409 : 503;
      return NextResponse.json(
        { error: 'Unable to submit your appeal with the supplied references.', code: 'APPEAL_SUBMISSION_REJECTED' },
        { status },
      );
    }

    return NextResponse.json(
      {
        success: true,
        appeal: { id: submitted.appeal_id, status: submitted.status || 'pending' },
        message: 'Your appeal has been logged for moderator review. Submitting an appeal never penalizes your reputation score.',
      },
      { status: 201 },
    );
  } catch (err: any) {
    console.error('[POST /api/p2p/appeals] error:', { name: err?.name || 'Error' });
    return NextResponse.json({ error: 'Unable to submit your appeal right now.' }, { status: 500 });
  }
}
