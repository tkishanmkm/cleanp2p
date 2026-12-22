import { readBoundedJsonObject } from '@/lib/security/bounded-json';
import { NextResponse, type NextRequest } from 'next/server';
import { createClient, getSupabaseAdminClient } from '@/lib/supabase/server';
import { parseStrictDecimalAmount } from '@/lib/financial-amount-validation';
import { enforceApiRateLimit } from '@/lib/security/api-rate-limit';
import { verifyUserTotpForSensitiveAction } from '@/lib/2fa';
import { enforceSupabaseMfaAal2 } from '@/lib/security/supabase-mfa';
import {
  getWithdrawalAmountDecimals,
  isSupportedWithdrawalPair,
  normalizeWithdrawalNetwork,
  validateWithdrawalDestination,
} from '@/lib/withdrawal-validation';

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
      scope: 'user:banned_final_withdrawal',
      userId,
      maxRequests: 3,
      windowSeconds: 300,
    });
    if (rateLimited) return rateLimited;

    const { data: profile, error: profileError } = await supabaseAdmin
      .from('profiles')
      .select('id, is_banned, status, account_status, is_2fa_enabled, is_mfa_enabled, two_factor_enabled, totp_secret, two_factor_secret')
      .eq('id', userId)
      .maybeSingle();
    if (profileError || !profile) {
      return NextResponse.json({ error: 'Account security status could not be verified.' }, { status: 503 });
    }

    const profileStatus = String(profile.status || '').toUpperCase();
    const accountStatus = String(profile.account_status || '').toUpperCase();
    const isTerminalAccount = accountStatus === 'DELETION_PENDING' || accountStatus === 'DELETED';
    const isBanned = profile.is_banned === true || profileStatus === 'BANNED' || accountStatus === 'BANNED';
    if (isTerminalAccount || !isBanned) {
      return NextResponse.json({ error: 'Only active banned accounts can request a final-withdrawal review.' }, { status: 403 });
    }

    const boundedJsonBody = await readBoundedJsonObject(req, 16 * 1024);
    if (!boundedJsonBody.ok) {
      return NextResponse.json({ error: boundedJsonBody.error }, { status: boundedJsonBody.status });
    }
    const body = boundedJsonBody.data;
    const allowedKeys = new Set(['currency', 'address', 'network', 'totpCode']);
    if (Object.keys(body).some((key) => !allowedKeys.has(key))) {
      return NextResponse.json({ error: 'Unsupported request fields.' }, { status: 400 });
    }

    const asset = typeof body.currency === 'string' ? body.currency.toUpperCase().trim() : '';
    const rawAddress = typeof body.address === 'string' ? body.address.trim() : '';
    const rawNetwork = typeof body.network === 'string' ? body.network.trim() : '';
    const totpCode = typeof body.totpCode === 'string' ? body.totpCode : undefined;
    if (!asset || !rawAddress || rawAddress.length > 180 || !rawNetwork || rawNetwork.length > 24) {
      return NextResponse.json({ error: 'A supported asset, network and destination address are required.' }, { status: 400 });
    }

    const network = normalizeWithdrawalNetwork(rawNetwork);
    if (!isSupportedWithdrawalPair(asset, network)) {
      return NextResponse.json({ error: 'The selected asset and network combination is not supported.' }, { status: 400 });
    }
    const destination = validateWithdrawalDestination(rawAddress, network);
    if (!destination.valid) {
      return NextResponse.json({ error: destination.error || 'Invalid destination address.' }, { status: 400 });
    }

    const decimals = getWithdrawalAmountDecimals(asset, network);
    if (decimals === null) {
      return NextResponse.json({ error: 'The selected asset precision is not supported.' }, { status: 400 });
    }
    const { data: assetRow, error: balanceError } = await supabaseAdmin
      .from('wallet_assets')
      .select('balance')
      .eq('user_id', userId)
      .eq('asset_symbol', asset)
      .maybeSingle();
    if (balanceError) {
      return NextResponse.json({ error: 'Spendable balance could not be verified.' }, { status: 503 });
    }
    const rawBalance = typeof assetRow?.balance === 'string' ? assetRow.balance : '';
    const exactBalance = parseStrictDecimalAmount(rawBalance, {
      maxDecimals: decimals,
      maxIntegerDigits: 18,
    });
    if (!exactBalance) {
      return NextResponse.json({ error: 'No valid spendable balance is available for the selected asset.' }, { status: 400 });
    }

    const mfaGate = await enforceSupabaseMfaAal2(supabase as any, {
      allowWhenNoVerifiedFactors: process.env.REQUIRE_SUPABASE_MFA_AAL2 !== 'true',
      actionLabel: 'submit a final-withdrawal review request',
      bearerToken: req.headers.get('authorization')?.replace(/^Bearer\s+/i, '').trim() || null,
    });
    if (!mfaGate.ok) {
      return NextResponse.json({ error: mfaGate.error, code: mfaGate.code }, { status: mfaGate.httpStatus });
    }

    const is2faActive = Boolean(profile.is_2fa_enabled || profile.is_mfa_enabled || profile.two_factor_enabled);
    if (is2faActive) {
      if (typeof totpCode !== 'string' || !totpCode.trim() || totpCode.length > 128) {
        return NextResponse.json({ error: 'A 6-digit authenticator code is required.', code: 'TWO_FACTOR_REQUIRED' }, { status: 403 });
      }
      const verification = await verifyUserTotpForSensitiveAction(
        supabaseAdmin, userId, profile.totp_secret || profile.two_factor_secret, totpCode, 'withdrawal'
      );
      if (!verification.ok) {
        return NextResponse.json({ error: verification.error, code: verification.status === 429 ? 'TWO_FACTOR_RATE_LIMITED' : 'INVALID_2FA' }, { status: verification.status });
      }
    }

    const duplicatePattern = '%FINAL_WITHDRAWAL_REVIEW_REQUEST%Asset: ' + asset + '%Network: ' + network + '%';
    const { data: existingTicket, error: duplicateError } = await supabaseAdmin
      .from('support_tickets')
      .select('id')
      .eq('user_id', userId)
      .eq('status', 'Open')
      .ilike('message', duplicatePattern)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (duplicateError) {
      return NextResponse.json({ error: 'Support review availability could not be verified.' }, { status: 503 });
    }

    if (existingTicket?.id) {
      return NextResponse.json({
        success: true,
        alreadySubmitted: true,
        status: 'PENDING_REVIEW',
        ticketId: String(existingTicket.id),
        amount: exactBalance.decimal,
        currency: asset,
        message: 'Review request ' + String(existingTicket.id) + ' is already open for this asset and network. No funds have been moved; a superadmin/compliance reviewer must assess it.',
      });
    }

    const ticketMessage = [
      'FINAL_WITHDRAWAL_REVIEW_REQUEST',
      'Request type: one-time full wallet balance withdrawal review',
      'Asset: ' + asset,
      'Network: ' + network,
      'Requested wallet balance snapshot: ' + exactBalance.decimal,
      'Any approved payout remains subject to network fees, reserved funds, legal holds and compliance review.',
      'Destination address: ' + destination.formatted,
      'No funds have been moved, reserved, broadcast or queued by this request.',
      'Approval authority: superadmin/compliance only. Support admins cannot approve or execute withdrawals.',
    ].join('\n');
    const { data: ticket, error: ticketError } = await supabaseAdmin
      .from('support_tickets')
      .insert([{
        user_id: userId,
        email: user.email || '',
        message: ticketMessage,
        status: 'Open',
        created_at: new Date().toISOString(),
      }])
      .select('id')
      .single();

    if (ticketError || !ticket) {
      console.error('Final-withdrawal review ticket creation failed:', ticketError?.code || 'unknown_ticket_error');
      return NextResponse.json({ error: 'Your review request could not be recorded. Please contact support.' }, { status: 503 });
    }

    return NextResponse.json({
      success: true,
      alreadySubmitted: false,
      status: 'PENDING_REVIEW',
      ticketId: String(ticket.id),
      amount: exactBalance.decimal,
      currency: asset,
      message: 'Review request ' + String(ticket.id) + ' has been recorded. No funds have been moved. A superadmin/compliance reviewer must approve any future withdrawal; support admins cannot approve or execute it.',
    }, { status: 201 });
  } catch (error) {
    console.error('Final-withdrawal review request failed:', (error as { code?: string; name?: string })?.code || (error as { name?: string })?.name || 'unknown_error');
    return NextResponse.json({ error: 'The final-withdrawal review request could not be processed.' }, { status: 500 });
  }
}
