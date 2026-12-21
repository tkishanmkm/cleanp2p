import { readBoundedJsonObject } from '@/lib/security/bounded-json';
import { NextResponse, type NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { getSupabaseAdminClient } from '@/lib/supabase/server';
import { executeCanonicalWithdrawal } from '@/lib/services/withdrawalService';
import { parseStrictDecimalAmount } from '@/lib/financial-amount-validation';
import { enforceApiRateLimit } from '@/lib/security/api-rate-limit';
import { safeErrorLabel } from '@/lib/security/safe-log';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  try {
    const supabase = await createClient();
    const supabaseAdmin = getSupabaseAdminClient();
    const { data: { user }, error: authError } = await supabase.auth.getUser();

    if (authError || !user) {
      return NextResponse.json({ error: 'Unauthorized: Session required.' }, { status: 401 });
    }

    const userId = user.id;
    const rateLimited = await enforceApiRateLimit(req, {
      scope: 'account:banned_final_withdrawal',
      userId,
      maxRequests: 3,
      windowSeconds: 3600,
    });
    if (rateLimited) return rateLimited;

    // Verify profile before granting the restricted final-withdrawal route.
    const { data: profile, error: profileError } = await supabaseAdmin
      .from('profiles')
      .select('id, is_banned, status, account_status')
      .eq('id', userId)
      .maybeSingle();

    if (profileError) {
      console.error('[BANNED WITHDRAWAL] Account status lookup failed.', { code: safeErrorLabel(profileError) });
      return NextResponse.json({ error: 'Unable to verify account status. Please retry.' }, { status: 503 });
    }

    const accountStatus = String(profile?.account_status || '').toLowerCase();
    const profileStatus = String(profile?.status || '').toLowerCase();
    if (!profile || (!profile.is_banned && profileStatus !== 'banned' && accountStatus !== 'banned')) {
      return NextResponse.json({ error: 'Only banned accounts can use final withdrawal.' }, { status: 403 });
    }

    const boundedJsonBody = await readBoundedJsonObject(req, 16 * 1024);
    if (!boundedJsonBody.ok) {
      return NextResponse.json({ error: boundedJsonBody.error }, { status: boundedJsonBody.status });
    }
    const body = boundedJsonBody.data;
    const currency = typeof body.currency === 'string' ? body.currency : '';
    const address = typeof body.address === 'string' ? body.address : '';
    const network = typeof body.network === 'string' ? body.network : '';
    const totpCode = typeof body.totpCode === 'string' ? body.totpCode : undefined;

    if (!currency || !address || typeof address !== 'string' || address.trim().length < 8) {
      return NextResponse.json({ error: 'Valid cryptocurrency and destination wallet address are required.' }, { status: 400 });
    }

    const assetSymbol = String(currency).toUpperCase().trim();

    // Fetch authoritative spendable balance from public.wallet_assets
    const { data: assetRow, error: assetLookupError } = await supabaseAdmin
      .from('wallet_assets')
      .select('balance')
      .eq('user_id', userId)
      .eq('asset_symbol', assetSymbol)
      .maybeSingle();

    if (assetLookupError) {
      console.error('[BANNED WITHDRAWAL] Canonical balance lookup failed.', { code: safeErrorLabel(assetLookupError) });
      return NextResponse.json({ error: 'Unable to verify the canonical balance. Please retry.' }, { status: 503 });
    }

    const networkCode = String(network || (assetSymbol === 'USDT' ? 'TRC20' : assetSymbol)).toUpperCase().trim();
    const allowedDecimals =
      assetSymbol === 'BTC' || assetSymbol === 'LTC'
        ? 8
        : assetSymbol === 'ETH' || (assetSymbol === 'USDT' && networkCode === 'BEP20')
          ? 18
          : 6;
    // PostgREST returns PostgreSQL NUMERIC as exact decimal text. Refuse
    // a numeric JSON projection because it may already have lost precision.
    const rawBalance = typeof assetRow?.balance === 'string'
      ? assetRow.balance
      : '';
    const exactBalance = parseStrictDecimalAmount(rawBalance, {
      maxDecimals: allowedDecimals,
      maxIntegerDigits: 18,
    });
    if (!exactBalance) {
      return NextResponse.json({
        error: `No valid spendable balance for ${assetSymbol} is available at the precision required by ${networkCode}.`,
      }, { status: 400 });
    }
    const currentBalance = exactBalance.value;

    // Delegate through canonical withdrawal pipeline. Keep the exact database
    // decimal text so the service does not receive a rounded JS number.
    const authHeader = req.headers.get('authorization');
    const result = await executeCanonicalWithdrawal({
      asset: assetSymbol,
      amount: exactBalance.decimal,
      network: networkCode,
      destinationAddress: address.trim(),
      totpCode,
      authHeader,
    });

    if (!result.success) {
      return NextResponse.json({ error: result.error || result.message }, { status: result.statusCode || 400 });
    }

    return NextResponse.json({
      success: true,
      status: 'Queued',
      amount: exactBalance.decimal,
      currency: assetSymbol,
      withdrawalId: result.withdrawalId,
      message: `Final withdrawal of full ${assetSymbol} balance queued to ${address.trim()}.`,
    });
  } catch (err: unknown) {
    console.error('[BANNED WITHDRAWAL] Request failed safely.', { code: safeErrorLabel(err) });
    return NextResponse.json({ error: 'Withdrawal processing failed.' }, { status: 500 });
  }
}
