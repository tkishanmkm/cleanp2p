import { NextRequest, NextResponse } from 'next/server';
import { verifyServerAdmin } from '@/lib/server-admin-auth';
import { verifyWorkerAuth } from '@/lib/security/worker-auth';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

function isCronAuthorized(req: NextRequest): boolean {
  const result = verifyWorkerAuth(req, {
    allowedSecrets: [
      process.env.CRON_SECRET,
      process.env.CRON_SECRET_KEY,
      process.env.WORKER_SECRET,
    ],
    customHeaderNames: ['x-cron-secret'],
  });
  return result.authorized;
}

/**
 * The legacy per-wallet reconciliation still targets retired wallet_id /
 * asset_code / available columns. Keep the endpoint authenticated, but fail
 * closed until a schema-matched, read-only canonical reconciliation is
 * implemented and validated. This endpoint must never adjust balances.
 */
function unavailable() {
  return NextResponse.json({
    success: false,
    error: 'Financial reconciliation is temporarily unavailable pending canonical wallet and ledger verification.',
    code: 'LEDGER_RECONCILIATION_UNAVAILABLE',
  }, { status: 503 });
}

export async function POST(req: NextRequest) {
  if (!isCronAuthorized(req)) {
    const adminAuth = await verifyServerAdmin(req);
    if (!adminAuth.authorized) {
      return adminAuth.response || NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
  }
  return unavailable();
}
