import { safeErrorLabel } from '@/lib/security/safe-log';
import { NextResponse } from 'next/server';
import { processAllPendingWithdrawals } from '@/jobs/withdrawalWorker';
import { verifyWorkerAuth } from '@/lib/security/worker-auth';
import { resolveWorkerFeatureFlags } from '@/jobs/worker-config';

export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  try {
    const auth = verifyWorkerAuth(req, {
      allowedSecrets: [
        process.env.WITHDRAWAL_WORKER_SECRET,
        process.env.WORKER_SECRET,
      ],
      customHeaderNames: ['x-withdrawal-worker-secret', 'x-worker-secret'],
    });

    if (!auth.authorized) {
      return NextResponse.json({ error: 'Unauthorized worker invocation' }, { status: 401 });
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

    // Never dispatch directly: even one-item runs must pass through the singleton guard.
    const result = await processAllPendingWithdrawals(1);

    if (result.error) {
      return NextResponse.json({
        success: false,
        code: "WITHDRAWAL_DISPATCH_BLOCKED",
        error: "The withdrawal worker could not safely claim or process the queue.",
        result,
      }, { status: 503 });
    }

    return NextResponse.json({
      success: true,
      result,
    });
  } catch (error: any) {
    console.error('[Withdrawal Worker] Fatal route error.', { errorCode: safeErrorLabel(error) });
    return NextResponse.json({ error: 'Withdrawal worker failed; inspect the operation state before retrying.' }, { status: 500 });
  }
}

export async function GET(req: Request) {
  return POST(req);
}
