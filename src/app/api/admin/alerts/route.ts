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
      // If table doesn't exist yet or is empty
      console.warn('[Admin Alerts] Fetch warning:', error.message);
      return NextResponse.json({ success: true, alerts: [] });
    }

    return NextResponse.json({ success: true, alerts: alerts || [] });
  } catch (err: any) {
    return NextResponse.json({ error: err.message }, { status: 500 });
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

    const body = await req.json().catch(() => ({}));
    const alertId = body.alertId;
    if (!alertId) {
      return NextResponse.json({ error: 'Alert ID required' }, { status: 400 });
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
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
