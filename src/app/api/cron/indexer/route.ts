import { NextRequest, NextResponse } from 'next/server';
import { runDepositIngestion } from '@/jobs/depositIngestion';
import { verifyWorkerAuth } from '@/lib/security/worker-auth';
import { resolveWorkerFeatureFlags } from '@/jobs/worker-config';

export const dynamic = 'force-dynamic';
export const maxDuration = 30;

function isAuthorized(req: NextRequest): boolean {
  const result = verifyWorkerAuth(req, {
    allowedSecrets: [
      process.env.CRON_SECRET_KEY,
      process.env.CRON_SECRET,
      process.env.DEPOSIT_WORKER_SECRET,
    ],
    customHeaderNames: ['x-service-key', 'x-worker-secret'],
  });

  return result.authorized;
}

export async function GET(request: NextRequest) {
  try {
    if (!isAuthorized(request)) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized request' },
        { status: 401, headers: { 'Cache-Control': 'no-store, max-age=0' } },
      );
    }

    if (!resolveWorkerFeatureFlags(process.env).depositIngestion) {
      return NextResponse.json(
        {
          success: false,
          code: 'DEPOSIT_INGESTION_DISABLED',
          error: 'Deposit candidate ingestion is disabled until explicitly enabled.',
        },
        { status: 423, headers: { 'Cache-Control': 'no-store, max-age=0' } },
      );
    }

    const result = await runDepositIngestion();
    const pendingCandidatesRegistered = result.results.reduce(
      (total, item) => total + Number(item.depositsDetected || 0),
      0,
    );

    return NextResponse.json(
      {
        success: true,
        pendingCandidatesRegistered,
        creditedCount: 0,
        credited: false,
        timestamp: new Date().toISOString(),
        details: result.results.map((item) => ({
          network: item.network,
          detected: item.depositsDetected,
        })),
        pendingRecheck: result.pendingRecheck,
        message: 'Multi-chain scan registered pending candidates only. No wallet balances were credited.',
      },
      { status: 200, headers: { 'Cache-Control': 'no-store, max-age=0' } },
    );
  } catch (error: unknown) {
    console.error('[CRON INDEXER] Candidate ingestion failed:', error instanceof Error ? error.name : 'UnknownError');
    return NextResponse.json(
      { success: false, error: 'Multi-chain candidate ingestion failed.' },
      { status: 503, headers: { 'Cache-Control': 'no-store, max-age=0' } },
    );
  }
}

export async function POST(request: NextRequest) {
  return GET(request);
}
