import { NextRequest, NextResponse } from 'next/server';
import { runDepositIngestion } from '@/jobs/depositIngestion';
import { processAllPendingWithdrawals, checkSubmittedWithdrawals } from '@/jobs/withdrawalWorker';
import { verifyWorkerAuth } from '@/lib/security/worker-auth';
import { resolveWorkerFeatureFlags } from '@/jobs/worker-config';

export const dynamic = 'force-dynamic';
export const maxDuration = 60; // 60 seconds maximum execution duration

function verifyCronAuthorization(req: NextRequest): boolean {
  // Shared worker auth fails closed when no valid secret is configured and uses
  // constant-time comparisons; this route triggers deposit and withdrawal work.
  return verifyWorkerAuth(req, {
    allowedSecrets: [process.env.CRON_SECRET, process.env.WORKER_SECRET],
    customHeaderNames: ['x-cron-secret', 'x-worker-secret'],
  }).authorized;
}

async function handleSync(req: NextRequest) {
  const startTime = Date.now();

  // 1. Authenticate secret
  if (!verifyCronAuthorization(req)) {
    return NextResponse.json(
      { error: 'Unauthorized: Invalid or missing CRON_SECRET header' },
      { status: 401 }
    );
  }

  const features = resolveWorkerFeatureFlags(process.env);
  if (!features.depositIngestion || !features.withdrawal) {
    return NextResponse.json(
      {
        success: false,
        code: 'BLOCKCHAIN_SYNC_NOT_APPROVED',
        error: 'Combined blockchain sync is disabled until both deposit-ingestion and withdrawal worker approvals are explicitly released.',
      },
      { status: 423, headers: { 'Cache-Control': 'no-store' } },
    );
  }

  try {
    // 2. Execute Inbound Deposit Ingestion Engine
    const depositSync = await runDepositIngestion();

    // 3. Execute Outbound Withdrawal Dispatch Worker
    const withdrawalSync = await processAllPendingWithdrawals(10);

    // 4. Verify Confirmations for Submitted Payouts
    const confirmationSync = await checkSubmittedWithdrawals();

    const executionDurationMs = Date.now() - startTime;

    return NextResponse.json(
      {
        success: !withdrawalSync.error,
        ...(withdrawalSync.error ? {
          code: 'WITHDRAWAL_DISPATCH_BLOCKED',
          error: 'Deposit synchronization completed, but withdrawal dispatch could not safely claim or process the queue.',
        } : {}),
        timestamp: new Date().toISOString(),
        durationMs: executionDurationMs,
        depositIngestion: {
          scannedChains: depositSync.results.map((r) => ({
            network: r.network,
            detected: r.depositsDetected,
            credited: r.depositsCredited,
            errorsCount: r.errors.length,
          })),
          pendingRecheck: depositSync.pendingRecheck,
        },
        withdrawals: {
          processedCount: withdrawalSync.totalProcessed,
          results: withdrawalSync.results,
        },
        confirmations: {
          submittedChecked: confirmationSync.checked,
          newlyConfirmed: confirmationSync.confirmed,
        },
      },
      { status: withdrawalSync.error ? 503 : 200 }
    );
  } catch (err: any) {
    console.error('[Blockchain Sync Cron] Unhandled error during sync cycle:', err instanceof Error ? err.name : 'UnknownError');
    return NextResponse.json(
      {
        success: false,
        error: 'Internal error during blockchain synchronization',
        durationMs: Date.now() - startTime,
      },
      { status: 500 }
    );
  }
}

export async function GET(req: NextRequest) {
  return handleSync(req);
}

export async function POST(req: NextRequest) {
  return handleSync(req);
}
