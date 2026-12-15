import { NextRequest, NextResponse } from 'next/server';
import { processAllPendingWithdrawals } from '@/jobs/withdrawalWorker';
import { verifyWorkerAuth } from '@/lib/security/worker-auth';
import { resolveWorkerFeatureFlags } from '@/jobs/worker-config';

export const dynamic = 'force-dynamic';

function isAuthorized(req: NextRequest): boolean {
  const result = verifyWorkerAuth(req, {
    allowedSecrets: [
      process.env.WITHDRAWAL_WORKER_SECRET,
      process.env.WORKER_SECRET,
      process.env.CRON_SECRET_KEY,
      process.env.CRON_SECRET,
    ],
    customHeaderNames: ['x-service-key', 'x-worker-secret', 'x-withdrawal-worker-secret'],
  });

  return result.authorized;
}

export async function GET(req: NextRequest) {
  if (!isAuthorized(req)) {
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

  const batch = req.nextUrl.searchParams.get('batch');
  if (batch === 'true' || batch === '1') {
    const limit = parseInt(req.nextUrl.searchParams.get('limit') || '10', 10);
    const result = await processAllPendingWithdrawals(limit);
    if (result.error) {
      return NextResponse.json({
        success: false,
        code: 'WITHDRAWAL_DISPATCH_BLOCKED',
        error: 'The withdrawal worker could not safely claim or process the queue.',
        timestamp: new Date().toISOString(),
        type: 'batch',
        result,
      }, { status: 503 });
    }
    return NextResponse.json({
      success: true,
      timestamp: new Date().toISOString(),
      type: 'batch',
      result,
    });
  }

  // Single-item runs must use the same singleton guard as batch dispatch.
  const result = await processAllPendingWithdrawals(1);
  if (result.error) {
    return NextResponse.json({
      success: false,
      code: 'WITHDRAWAL_DISPATCH_BLOCKED',
      error: 'The withdrawal worker could not safely claim or process the queue.',
      timestamp: new Date().toISOString(),
      result,
    }, { status: 503 });
  }
  return NextResponse.json({
    success: true,
    timestamp: new Date().toISOString(),
    result,
  });
}

export async function POST(req: NextRequest) {
  return GET(req);
}
