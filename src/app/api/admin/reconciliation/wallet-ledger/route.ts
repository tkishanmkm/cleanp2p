import { NextRequest, NextResponse } from 'next/server';
import { verifyServerAdmin } from '@/lib/server-admin-auth';
import { runWalletLedgerReconciliation } from '@/jobs/walletLedgerReconciliation';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  try {
    const auth = await verifyServerAdmin(req);
    if (!auth.authorized) return auth.response!;
    if (auth.supportAdmin === true || auth.supportReadOnly === true) {
      return NextResponse.json(
        { success: false, error: 'Full administrator access is required for wallet ledger reconciliation.' },
        { status: 403 },
      );
    }

    const asset = req.nextUrl.searchParams.get('asset');
    const report = await runWalletLedgerReconciliation(asset);
    return NextResponse.json({
      success: true,
      data: report,
      status: report.status,
    });
  } catch (error) {
    console.error('[Admin Wallet Ledger Reconciliation] Report failed:', error);
    return NextResponse.json(
      {
        success: false,
        error: error instanceof Error ? error.message : 'Wallet ledger reconciliation failed.',
        code: 'WALLET_LEDGER_RECONCILIATION_FAILED',
      },
      { status: 503 },
    );
  }
}
