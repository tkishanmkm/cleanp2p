import { safeErrorLabel } from '@/lib/security/safe-log';
import { createClient } from '@/utils/supabase/server';
import { getSupabaseAdminClient } from '@/lib/supabase/server';
import { NextResponse } from 'next/server';
import type { CryptoCurrency } from '@/lib/types';
import { normalizePrimaryWalletAssetBalance } from '@/lib/wallet-balance-normalization';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const paramUserId = searchParams.get('userId') || searchParams.get('user_id');

    const supabase = await createClient();

    // 1. Authenticate User Session
    let effectiveUserId: string | null = null;
    try {
      const {
        data: { user },
      } = await supabase.auth.getUser();
      if (user?.id) {
        effectiveUserId = user.id;
      }
    } catch {
      // Session fetch failed or not present
    }

    // Never trust a client-supplied user ID for balance reads. The authenticated
    // session is the sole source of identity; mismatched IDs are rejected.
    if (effectiveUserId && paramUserId && paramUserId !== effectiveUserId) {
      return NextResponse.json(
        { success: false, error: 'Forbidden: cannot read another user wallet' },
        { status: 403 }
      );
    }

    if (!effectiveUserId) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized: User not found' },
        { status: 401 }
      );
    }

    const supabaseAdmin = getSupabaseAdminClient();

    const balanceMap: Record<CryptoCurrency, { available: number; inEscrow: number; inWithdrawal: number; total: number }> = {
      BTC: { available: 0, inEscrow: 0, inWithdrawal: 0, total: 0 },
      ETH: { available: 0, inEscrow: 0, inWithdrawal: 0, total: 0 },
      LTC: { available: 0, inEscrow: 0, inWithdrawal: 0, total: 0 },
      USDT: { available: 0, inEscrow: 0, inWithdrawal: 0, total: 0 },
      BNB: { available: 0, inEscrow: 0, inWithdrawal: 0, total: 0 },
      TRX: { available: 0, inEscrow: 0, inWithdrawal: 0, total: 0 },
    };

    const coins: CryptoCurrency[] = ['BTC', 'ETH', 'LTC', 'USDT', 'BNB', 'TRX'];

    // wallet_assets is the single authoritative source for spendable balance
    // and liability buckets. Do not synthesize financial values from legacy trade
    // tables: stale/duplicate trade rows can overstate escrow and total value.
    const { data: assetsByUserId, error: walletAssetsError } = await supabaseAdmin
      .from('wallet_assets')
      .select('user_id, asset_symbol, balance, in_escrow, in_withdrawal')
      .eq('user_id', effectiveUserId);

    if (walletAssetsError) {
      console.error('[wallet balance] Authoritative wallet_assets read failed.', {
        code: walletAssetsError.code || 'UNKNOWN',
      });
      return NextResponse.json(
        { success: false, error: 'Live wallet balances are temporarily unavailable. Please retry shortly.' },
        { status: 503 },
      );
    }

    if (assetsByUserId && assetsByUserId.length > 0) {
      for (const row of assetsByUserId) {
        const rawSymbol = String(row.asset_symbol || '').toUpperCase();
        const symbol = (coins.includes(rawSymbol as CryptoCurrency) ? rawSymbol : null) as CryptoCurrency | null;
        if (!symbol) continue;
        balanceMap[symbol] = normalizePrimaryWalletAssetBalance(row);
      }
    }

    const formattedList = coins.map((coin) => ({
      asset_symbol: coin,
      available: balanceMap[coin].available,
      balance: balanceMap[coin].available,
      locked: balanceMap[coin].inEscrow,
      locked_balance: balanceMap[coin].inEscrow,
      locked_escrow: balanceMap[coin].inEscrow,
      locked_withdrawal: balanceMap[coin].inWithdrawal,
      total_balance: balanceMap[coin].total,
      total: balanceMap[coin].total,
    }));

    return NextResponse.json({
      success: true,
      balances: balanceMap,
      wallets: formattedList,
    });
  } catch (err: any) {
    console.error('Unhandled balance fetch error.', { errorCode: safeErrorLabel(err) });
    return NextResponse.json(
      { success: false, error: 'Internal server error' },
      { status: 500 }
    );
  }
}
