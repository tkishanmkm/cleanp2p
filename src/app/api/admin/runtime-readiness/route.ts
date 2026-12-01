import { NextRequest, NextResponse } from 'next/server';
import { verifyServerAdmin } from '@/lib/server-admin-auth';
import {
  inspectRuntimeConfiguration,
  inspectWalletDepositXpubConfiguration,
} from '@/lib/health/readiness';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const noStore = { 'Cache-Control': 'no-store, max-age=0' };

/**
 * Authenticated configuration diagnostics. Returns only variable names and
 * boolean readiness states, never secret values, xpub material, or raw errors.
 * This does not prove database connectivity, worker scheduling, xpub root
 * ownership, chain-provider health, or financial lifecycle readiness.
 */
export async function GET(req: NextRequest) {
  const auth = await verifyServerAdmin(req);
  if (!auth.authorized || !auth.adminId || auth.supportAdmin === true || auth.supportReadOnly === true) {
    return auth.response || NextResponse.json(
      { success: false, error: 'A verified full administrator session is required.' },
      { status: 403, headers: noStore },
    );
  }

  const runtime = inspectRuntimeConfiguration();
  const walletXpubs = inspectWalletDepositXpubConfiguration();
  const configuredSupabaseUrl = (
    process.env.NEXT_PUBLIC_SUPABASE_URL
    || process.env.SUPABASE_URL
    || ''
  ).trim();
  let configuredProjectMatchesTarget = false;
  try {
    const configuredHost = new URL(configuredSupabaseUrl).hostname.toLowerCase();
    configuredProjectMatchesTarget = configuredHost === 'eaiwgfxoiwxepinvcykg.supabase.co';
  } catch {
    configuredProjectMatchesTarget = false;
  }
  const ready = runtime.ready && walletXpubs.ready && configuredProjectMatchesTarget;

  return NextResponse.json({
    success: true,
    checkedAt: new Date().toISOString(),
    status: ready ? 'ready' : 'not_ready',
    scope: 'configuration_only',
    checks: {
      privilegedSupabaseRuntime: runtime,
      productionWalletPublicXpubs: walletXpubs,
      supabaseProjectTarget: {
        expectedProjectRef: 'eaiwgfxoiwxepinvcykg',
        configuredProjectMatchesTarget,
      },
    },
    limitations: [
      'This check does not test Supabase connectivity or database permissions.',
      'This check does not verify cron schedules, worker health, or provider connectivity.',
      'Public xpub format/depth validation does not prove root ownership or derivation ceremony approval.',
      'Passing this check does not authorize deposits, withdrawals, broadcasts, or escrow settlement.',
    ],
  }, { headers: noStore });
}
