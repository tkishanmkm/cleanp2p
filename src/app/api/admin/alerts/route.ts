import { NextRequest, NextResponse } from 'next/server';
import { verifyServerAdmin } from '@/lib/server-admin-auth';
import { supabaseAdmin } from '@/lib/supabaseAdmin';

export const dynamic = 'force-dynamic';

// GET: Fetch active (unresolved) system alerts
export async function GET(req: NextRequest) {
  try {
    const auth = await verifyServerAdmin(req, { allowSupportReadOnly: true });
    if (!auth.authorized) return auth.response!;
    if (auth.supportAdmin === true || auth.supportReadOnly === true) {
      return NextResponse.json(
        { success: false, error: 'Full administrator access is required to view platform security alerts.' },
        { status: 403 }
      );
    }

    const { data: alerts, error } = await supabaseAdmin
      .from('system_alerts')
      .select('*')
      .eq('is_resolved', false)
      .order('created_at', { ascending: false });

    if (error) {
      // A failed read is not equivalent to an empty alert queue. Returning an
      // empty list here can hide active security incidents from administrators.
      console.error('[Admin Alerts] Fetch failed:', error.code || 'unknown');
      return NextResponse.json(
        { success: false, error: 'System alerts are temporarily unavailable.' },
        { status: 503 }
      );
    }

    return NextResponse.json({ success: true, alerts: alerts || [] });
  } catch (err: any) {
    console.error('[Admin Alerts] GET failed:', err instanceof Error ? err.name : 'UnknownError');
    return NextResponse.json({ success: false, error: 'System alerts are temporarily unavailable.' }, { status: 500 });
  }
}

// POST: Resolve / Dismiss an alert
export async function POST(req: NextRequest) {
  try {
    const auth = await verifyServerAdmin(req);
    if (!auth.authorized || !auth.adminId || auth.supportAdmin === true || auth.supportReadOnly === true) {
      return (
        auth.response ||
        NextResponse.json({ error: 'Full administrator access is required to resolve security alerts.' }, { status: 403 })
      );
    }

    const adminUserId = auth.adminId;

    const contentLength = Number(req.headers.get('content-length') || 0);
    if (Number.isFinite(contentLength) && contentLength > 4 * 1024) {
      return NextResponse.json({ success: false, error: 'Alert request is too large.' }, { status: 413 });
    }
    const rawBody = await req.text();
    if (new TextEncoder().encode(rawBody).byteLength > 4 * 1024) {
      return NextResponse.json({ success: false, error: 'Alert request is too large.' }, { status: 413 });
    }
    let body: unknown;
    try {
      body = JSON.parse(rawBody);
    } catch {
      return NextResponse.json({ success: false, error: 'Malformed alert request.' }, { status: 400 });
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return NextResponse.json({ success: false, error: 'Invalid alert request.' }, { status: 400 });
    }
    const alertId = (body as Record<string, unknown>).alertId;
    if (typeof alertId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(alertId)) {
      return NextResponse.json({ success: false, error: 'A valid alert ID is required.' }, { status: 400 });
    }

    // The canonical RPC validates the administrator actor and writes the
    // immutable audit row in the same transaction as the alert state change.
    // Never fall back to a direct service-role UPDATE without audit evidence.
    const { error: rpcError } = await supabaseAdmin.rpc('resolve_system_alert', {
      p_alert_id: alertId,
      p_admin_id: adminUserId,
    });

    if (rpcError) {
      console.error('[Admin Alerts] Atomic audited resolution failed:', rpcError.code || 'unknown');
      return NextResponse.json(
        { success: false, error: 'The alert could not be resolved and audited.' },
        { status: 503 }
      );
    }

    return NextResponse.json({ success: true, message: 'Alert resolved and audited' });
  } catch (err: any) {
    console.error('[Admin Alerts] POST failed:', err instanceof Error ? err.name : 'UnknownError');
    return NextResponse.json({ success: false, error: 'The alert could not be resolved.' }, { status: 500 });
  }
}
