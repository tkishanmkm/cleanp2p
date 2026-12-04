import { NextRequest, NextResponse } from 'next/server';
import { runConfirmationsWorker } from '@/jobs/confirmationsWorker';
import { supabaseService } from '@/lib/supabase/service-role';

export const dynamic = 'force-dynamic';

const CONFIRMATION_TOKEN_HEADER = 'x-wayones-deposit-confirmation-token';

async function isAuthorized(req: NextRequest): Promise<boolean> {
  const token = req.headers.get(CONFIRMATION_TOKEN_HEADER);

  // The companion Supabase migration generates a 256-bit hexadecimal token
  // in Vault and stores only its SHA-256 digest in the private internal schema.
  if (!token || !/^[a-fA-F0-9]{64}$/.test(token)) {
    return false;
  }

  try {
    const { data, error } = await supabaseService.rpc(
      'validate_deposit_confirmation_worker_token',
      { p_token: token },
    );
    return !error && data === true;
  } catch {
    // Missing DB configuration, missing migration, and RPC failures all fail closed.
    return false;
  }
}

export async function GET() {
  return NextResponse.json(
    { error: 'Method not allowed. Use the authorized POST worker dispatch.' },
    { status: 405, headers: { Allow: 'POST' } },
  );
}

export async function POST(req: NextRequest) {
  if (!(await isAuthorized(req))) {
    return NextResponse.json({ error: 'Unauthorized worker invocation' }, { status: 401 });
  }

  try {
    const result = await runConfirmationsWorker();
    const success = result.failedCount === 0;

    // Do not return transaction hashes or deposit IDs to the Cron HTTP response
    // store. The bounded counters are sufficient for dispatch health monitoring.
    return NextResponse.json(
      {
        success,
        timestamp: new Date().toISOString(),
        result: {
          totalScanned: result.totalScanned,
          confirmedCount: result.confirmedCount,
          pendingCount: result.pendingCount,
          failedCount: result.failedCount,
        },
      },
      { status: success ? 200 : 503 },
    );
  } catch {
    return NextResponse.json(
      { success: false, error: 'Deposit confirmation worker failed.' },
      { status: 500 },
    );
  }
}
