import { NextResponse } from 'next/server';
import {
  isRuntimeConfigurationReady,
  isWalletDepositXpubConfigurationReady,
} from '@/lib/health/readiness';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * Configuration-only readiness for privileged Supabase server operations
 * and production public-xpub wallet provisioning. This does not perform DB
 * writes or certify the xpub root/derivation ceremony. Keep /api/health for liveness.
 */
export async function GET() {
  const ready = isRuntimeConfigurationReady()
    && isWalletDepositXpubConfigurationReady();
  return NextResponse.json(
    { status: ready ? 'ready' : 'not_ready' },
    {
      status: ready ? 200 : 503,
      headers: { 'Cache-Control': 'no-store' },
    }
  );
}