import { NextRequest, NextResponse } from 'next/server';
import { runConfirmationsWorker } from '@/jobs/confirmationsWorker';
import { supabaseService } from '@/lib/supabase/service-role';
import { safeErrorLabel } from '@/lib/security/safe-log';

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

    // Health is aggregate-only: never return user IDs, deposit IDs, addresses or hashes.
    let monitoring: { available: boolean; metrics?: unknown } = { available: false };
    try {
      const { data, error } = await supabaseService.rpc(
        'get_deposit_confirmation_worker_health',
      );
      if (error) {
        console.error('[Confirmations Worker] Health snapshot unavailable.', {
          errorCode: safeErrorLabel(error),
        });
      } else if (data && typeof data === 'object' && !Array.isArray(data)) {
        monitoring = { available: true, metrics: data };
      }
    } catch (error) {
      console.error('[Confirmations Worker] Health snapshot failed.', {
        errorCode: safeErrorLabel(error),
      });
    }

    // Do not return transaction hashes or deposit IDs to the Cron HTTP response
    // store. Bounded counters plus aggregate lease/backlog metrics are sufficient.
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
        monitoring,
      },
      { status: success ? 200 : 503 },
    );
  } catch (error) {
    console.error('[Confirmations Worker] Dispatch failed.', {
      errorCode: safeErrorLabel(error),
    });
    return NextResponse.json(
      { success: false, error: 'Deposit confirmation worker failed.' },
      { status: 500 },
    );
  }
}
