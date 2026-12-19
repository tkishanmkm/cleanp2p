import { NextRequest, NextResponse } from 'next/server';
import { runDepositSweeper } from '@/jobs/sweeperWorker';
import { verifyWorkerAuth } from '@/lib/security/worker-auth';
import { resolveWorkerFeatureFlags } from '@/jobs/worker-config';

export const dynamic = 'force-dynamic';

function isAuthorized(req: NextRequest): boolean {
  const result = verifyWorkerAuth(req, {
    allowedSecrets: [process.env.DEPOSIT_SWEEPER_CRON_SECRET],
    customHeaderNames: ['x-service-key', 'x-worker-secret'],
  });

  return result.authorized;
}

export async function GET(req: NextRequest) {
  try {
    if (!isAuthorized(req)) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    // The route can be invoked with a shared cron/worker credential. Keep the
    // two independent financial approvals mandatory even for direct HTTP calls.
    if (!resolveWorkerFeatureFlags(process.env).depositSweeper) {
      return NextResponse.json({
        success: false,
        code: 'DEPOSIT_SWEEPER_NOT_APPROVED',
        error: 'Deposit sweeping is disabled until both worker enablement and broadcast approval are explicitly enabled.',
        timestamp: new Date().toISOString(),
      }, { status: 423 });
    }

    // Market-price refresh has its own credential and route. A deposit-sweep
    // credential must not be able to modify price inputs used by the marketplace.
    // The sweeper independently obtains a fresh price before any threshold/broadcast.
    console.log('[Cron Worker] Executing deposit sweeper job...');
    const result = await runDepositSweeper();
    return NextResponse.json({ success: true, timestamp: new Date().toISOString(), result });
  } catch {
    console.error('[Cron Sweeper Error] job failed');
    return NextResponse.json({ error: 'Cron sweeper job failed.' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  return GET(req);
}
