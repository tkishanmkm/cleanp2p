import { readBoundedJsonObject } from '@/lib/security/bounded-json';
import { NextRequest, NextResponse } from 'next/server';
import { runConfirmationsWorker } from '@/jobs/confirmationsWorker';
import { supabaseService } from '@/lib/supabase/service-role';
import { safeErrorLabel } from '@/lib/security/safe-log';
import { resolveWorkerFeatureFlags } from '@/jobs/worker-config';

export const dynamic = 'force-dynamic';

const TIMESTAMP_HEADER = 'x-wayones-deposit-confirmation-timestamp';
const REQUEST_ID_HEADER = 'x-wayones-deposit-confirmation-request-id';
const SIGNATURE_HEADER = 'x-wayones-deposit-confirmation-signature';

async function isAuthorized(req: NextRequest): Promise<boolean> {
  const timestamp = req.headers.get(TIMESTAMP_HEADER);
  const requestId = req.headers.get(REQUEST_ID_HEADER);
  const signature = req.headers.get(SIGNATURE_HEADER);

  if (
    !timestamp || !/^[0-9]{10}$/.test(timestamp) ||
    !requestId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(requestId) ||
    !signature || !/^[a-fA-F0-9]{64}$/.test(signature)
  ) {
    return false;
  }

  const boundedJsonBody = await readBoundedJsonObject(req, 16 * 1024);
    if (!boundedJsonBody.ok) {
      return false;
    }
    const body = boundedJsonBody.data;
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return false;
  }

  const payload = body as Record<string, unknown>;
  if (
    payload.task !== 'deposit_confirmation' ||
    payload.request_id !== requestId ||
    Object.keys(payload).sort().join(',') !== 'request_id,task'
  ) {
    return false;
  }

  try {
    const { data, error } = await supabaseService.rpc(
      'verify_deposit_confirmation_worker_signature',
      {
        p_timestamp: timestamp,
        p_request_id: requestId,
        p_task: 'deposit_confirmation',
        p_signature: signature,
      },
    );
    return !error && data === true;
  } catch {
    // Missing DB configuration, missing migration, and RPC failures all fail closed.
    return false;
  }
}

export async function GET() {
  return NextResponse.json(
    { error: 'Method not allowed. Use the signed POST worker dispatch.' },
    { status: 405, headers: { Allow: 'POST', 'Cache-Control': 'no-store' } },
  );
}

export async function POST(req: NextRequest) {
  if (!(await isAuthorized(req))) {
    return NextResponse.json(
      { error: 'Unauthorized worker invocation' },
      { status: 401, headers: { 'Cache-Control': 'no-store' } },
    );
  }

  if (!resolveWorkerFeatureFlags(process.env).depositConfirmations) {
    return NextResponse.json(
      { success: false, code: 'DEPOSIT_CONFIRMATIONS_DISABLED', error: 'Deposit credit is disabled until an on-chain screening adapter is released and the worker is explicitly approved.' },
      { status: 423, headers: { 'Cache-Control': 'no-store' } },
    );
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
      { status: success ? 200 : 503, headers: { 'Cache-Control': 'no-store' } },
    );
  } catch (error) {
    console.error('[Confirmations Worker] Dispatch failed.', {
      errorCode: safeErrorLabel(error),
    });
    return NextResponse.json(
      { success: false, error: 'Deposit confirmation worker failed.' },
      { status: 500, headers: { 'Cache-Control': 'no-store' } },
    );
  }
}
