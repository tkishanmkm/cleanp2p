import { NextRequest, NextResponse } from 'next/server';
import { verifyWorkerAuth } from '@/lib/security/worker-auth';

export const dynamic = 'force-dynamic';

function verifyCronAuth(req: NextRequest): boolean {
  return verifyWorkerAuth(req, {
    allowedSecrets: [process.env.LEDGER_RECONCILIATION_SECRET],
  }).authorized;
}

/**
 * Financial safety interlock: disable automatic reconciliation/freezing until
 * the authoritative wallet model and transaction accounting formula are proven.
 * The previous implementation compared user_wallets against a partial event sum
 * and automatically froze wallets when it found a discrepancy. The schema audit
 * identified overlapping wallet models, so that action could freeze valid users.
 */
function unavailable() {
  return NextResponse.json({
    success: false,
    error: 'Automated ledger reconciliation is temporarily disabled pending authoritative balance-model verification.',
    code: 'LEDGER_RECONCILIATION_UNAVAILABLE',
  }, { status: 503 });
}

export async function POST(req: NextRequest) {
  if (!verifyCronAuth(req)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  return unavailable();
}

// GET must never trigger financial side effects. Keep compatibility with cron
// providers, but apply the same authorization and fail-closed response.
export async function GET(req: NextRequest) {
  if (!verifyCronAuth(req)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  return unavailable();
}
