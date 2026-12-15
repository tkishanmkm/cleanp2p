import { safeErrorLabel } from '@/lib/security/safe-log';
import { NextResponse } from 'next/server';
import { processPendingWithdrawals } from '@/jobs/withdrawalWorker';
import { verifyWorkerAuth } from '@/lib/security/worker-auth';
import { resolveWorkerFeatureFlags } from '@/jobs/worker-config';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  try {
    const auth = verifyWorkerAuth(req, {
      allowedSecrets: [
        process.env.WORKER_SECRET,
        process.env.CRON_SECRET,
        process.env.CRON_SECRET_KEY,
        process.env.WITHDRAWAL_WORKER_SECRET,
      ],
      customHeaderNames: ['x-cron-secret', 'x-worker-secret'],
    });

    if (!auth.authorized) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    if (!resolveWorkerFeatureFlags(process.env).withdrawal) {
      return NextResponse.json(
        {
          success: false,
          code: 'WITHDRAWAL_WORKER_NOT_APPROVED',
          error: 'Withdrawal dispatch and settlement remain disabled until the production custody and screening release gates are satisfied.',
        },
        { status: 423, headers: { 'Cache-Control': 'no-store' } },
      );
    }

    console.log('[Cron Worker] Executing withdrawal dispatcher job...');
    const result = await processPendingWithdrawals();

    if (result.error) {
      return NextResponse.json({
        success: false,
        code: "WITHDRAWAL_DISPATCH_BLOCKED",
        error: "The withdrawal dispatcher could not safely claim or process the queue.",
        timestamp: new Date().toISOString(),
        result,
      }, { status: 503 });
    }

    return NextResponse.json({ success: true, timestamp: new Date().toISOString(), result });
  } catch (err: any) {
    console.error('[Cron Dispatcher Error].', { errorCode: safeErrorLabel(err) });
    return NextResponse.json({ error: 'Withdrawal dispatcher failed; inspect the operation state before retrying.' }, { status: 500 });
  }
}
