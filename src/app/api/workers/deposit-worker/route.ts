import { NextResponse } from 'next/server';
import { runDepositIngestion } from '@/jobs/depositIngestion';
import { verifyWorkerAuth } from '@/lib/security/worker-auth';
import { resolveWorkerFeatureFlags } from '@/jobs/worker-config';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  try {
    const auth = verifyWorkerAuth(request, {
      allowedSecrets: [process.env.DEPOSIT_WORKER_SECRET],
      customHeaderNames: ['x-worker-secret', 'x-deposit-worker-secret'],
    });

    if (!auth.authorized) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized' },
        { status: 401, headers: { 'Cache-Control': 'no-store, max-age=0' } },
      );
    }

    if (!resolveWorkerFeatureFlags(process.env).depositIngestion) {
      return NextResponse.json(
        {
          success: false,
          code: 'DEPOSIT_INGESTION_DISABLED',
          error: 'Deposit candidate ingestion is disabled until the ingestion worker is explicitly enabled.',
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
        results: result.results,
        pendingRecheck: result.pendingRecheck,
        message: 'Deposit scan registered pending candidates only. The separate confirmation worker alone can credit verified deposits.',
      },
      { headers: { 'Cache-Control': 'no-store, max-age=0' } },
    );
  } catch (error: unknown) {
    console.error('Deposit worker error:', error instanceof Error ? error.name : 'UnknownError');
    return NextResponse.json(
      { success: false, error: 'Deposit candidate ingestion failed.' },
      { status: 503, headers: { 'Cache-Control': 'no-store, max-age=0' } },
    );
  }
}
