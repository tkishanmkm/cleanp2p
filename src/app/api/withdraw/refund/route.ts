import { NextResponse } from 'next/server';
import { verifyWorkerAuth } from '@/lib/security/worker-auth';

export const dynamic = 'force-dynamic';

/**
 * The legacy manual-refund endpoint is disabled. Refunds must flow through
 * the dispatch-lease or confirmation-lease settlement RPCs, or the dedicated
 * admin review transaction. This endpoint must never invoke the internal
 * process_failed_withdrawal primitive directly.
 */
export async function POST(req: Request) {
  const auth = verifyWorkerAuth(req, {
    allowedSecrets: [
      process.env.WITHDRAWAL_WORKER_SECRET,
      process.env.WORKER_SECRET,
    ],
    customHeaderNames: ['x-worker-secret', 'x-withdrawal-worker-secret'],
  });

  if (!auth.authorized) {
    return NextResponse.json({ error: 'Unauthorized worker' }, { status: 401 });
  }

  return NextResponse.json({
    error: 'Legacy manual withdrawal refund is disabled. Use the canonical lease-fenced worker or admin review workflow.',
    code: 'LEGACY_WITHDRAWAL_REFUND_DISABLED',
    reconciliationRequired: false,
  }, { status: 410 });
}
