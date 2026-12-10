import { NextRequest, NextResponse } from 'next/server';
import { runDepositSweeper } from '@/jobs/sweeperWorker';
import { runMarketPriceUpdate, type PriceUpdateResult } from '@/jobs/priceUpdaterWorker';
import { verifyWorkerAuth } from '@/lib/security/worker-auth';
import { resolveWorkerFeatureFlags } from '@/jobs/worker-config';

export const dynamic = 'force-dynamic';

function isAuthorized(req: NextRequest): boolean {
  const result = verifyWorkerAuth(req, {
    allowedSecrets: [
      // Dedicated credential for this endpoint; generic fallbacks are retained
      // only for backwards compatibility with pre-existing deployments.
      process.env.DEPOSIT_SWEEPER_CRON_SECRET,
      process.env.CRON_SECRET_KEY,
      process.env.CRON_SECRET,
      process.env.WORKER_SECRET,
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

    console.log('[Cron Worker] Refreshing market prices before deposit sweeps...');
    let priceUpdate: PriceUpdateResult | null = null;
    try {
      priceUpdate = await runMarketPriceUpdate();
    } catch {
      // Sweeping independently fetches a fresh live price and fails closed if unavailable.
      console.error('[Cron Worker] Market-price refresh failed; sweep threshold checks will use live fallback.');
    }

    console.log('[Cron Worker] Executing deposit sweeper job...');
    const result = await runDepositSweeper();
    return NextResponse.json({ success: true, timestamp: new Date().toISOString(), priceUpdate, result });
  } catch {
    console.error('[Cron Sweeper Error] job failed');
    return NextResponse.json({ error: 'Cron sweeper job failed.' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  return GET(req);
}
