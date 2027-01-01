import { createClient } from '@/lib/supabase/server';
import { normalizePrimaryWalletAssetBalance } from '@/lib/wallet-balance-normalization';
import { safeErrorLabel } from '@/lib/security/safe-log';
import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const supabase = await createClient();

    // 1. Authenticate Request
    const { data: { user }, error: authErr } = await supabase.auth.getUser();
    if (authErr || !user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    // 2. Fetch only the canonical spendable wallet balance. Legacy tables
    // are not fallback sources because an old positive balance must never
    // resurrect funds when the canonical wallet_assets row is absent.
    const { data: assetRow, error: assetError } = await supabase
      .from('wallet_assets')
      .select('asset_symbol,balance,updated_at')
      .eq('user_id', user.id)
      .eq('asset_symbol', 'USDT')
      .maybeSingle();

    if (assetError) {
      return NextResponse.json(
        { error: 'Canonical wallet balance is temporarily unavailable.' },
        { status: 503 }
      );
    }

    const normalized = assetRow
      ? normalizePrimaryWalletAssetBalance(assetRow)
      : { available: 0 };
    const availableBalance = normalized.available;
    const assetSymbol = assetRow?.asset_symbol || 'USDT';
    const lastUpdated = assetRow?.updated_at || null;

    // 3. Return Sanitized Available Balance to Frontend
    return NextResponse.json({
      userId: user.id,
      asset_symbol: assetSymbol,
      currency: assetSymbol,
      balance: Math.max(0, availableBalance),
      availableBalance: Math.max(0, availableBalance).toFixed(8),
      lastUpdated,
    });
  } catch (error: unknown) {
    console.error('GET /api/wallet failed safely.', { errorCode: safeErrorLabel(error) });
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
  }
}
