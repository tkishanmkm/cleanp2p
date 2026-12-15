import { safeErrorLabel } from '@/lib/security/safe-log';
import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdminClient } from '@/lib/supabase/server';
import { verifyWorkerAuth } from '@/lib/security/worker-auth';
import { resolveWorkerFeatureFlags } from '@/jobs/worker-config';

export const dynamic = 'force-dynamic';

function isAuthorized(req: NextRequest): boolean {
  const result = verifyWorkerAuth(req, {
    allowedSecrets: [
      process.env.CRON_SECRET_KEY,
      process.env.CRON_SECRET,
      process.env.WAYONES_P2P_EXPIRY_WORKER_SECRET,
    ],
    customHeaderNames: ['x-service-key', 'x-worker-secret'],
  });

  return result.authorized;
}

export async function GET(req: NextRequest) {
  try {
    if (!isAuthorized(req)) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    if (!resolveWorkerFeatureFlags(process.env).p2pExpiry) {
      return NextResponse.json(
        {
          success: false,
          code: 'P2P_EXPIRY_NOT_APPROVED',
          error: 'P2P expiry and escrow return are disabled until production custody and screening release requirements are met.',
        },
        { status: 423, headers: { 'Cache-Control': 'no-store' } },
      );
    }

    const supabaseAdmin = getSupabaseAdminClient();
    const { data, error } = await supabaseAdmin.rpc('cancel_expired_p2p_trades');

    if (error) {
      console.error('[Expire Trades Error].', { errorCode: safeErrorLabel(error) });
      return NextResponse.json({ error: 'Trade expiry task failed.' }, { status: 500 });
    }

    return NextResponse.json({
      success: true,
      timestamp: new Date().toISOString(),
      result: data,
    });
  } catch (err: any) {
    console.error('[Expire Trades Route Error].', { errorCode: safeErrorLabel(err) });
    return NextResponse.json({ error: 'Trade expiry task failed.' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  return GET(req);
}
