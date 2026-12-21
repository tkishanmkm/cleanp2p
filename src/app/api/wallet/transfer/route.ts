import { NextRequest, NextResponse } from 'next/server';
import { createClient, getSupabaseAdminClient } from '@/lib/supabase/server';
import { verifyUserTotpForSensitiveAction } from '@/lib/2fa';
import { assertPlatformControlAllowed } from '@/lib/platform-guard';
import { hasPendingWithdrawalApproval } from '@/lib/withdrawal-security';
import { isTier2User } from '@/lib/kyc';
import { isTransferAccountBlocked } from '@/lib/transfer-account-status';
import { isValidTransferRpcResponse } from '@/lib/transfer-rpc-validation';
import { getPlatformFeeSettings } from '@/lib/platform-fees';
import { resolveDepositAddressOwner } from '@/lib/wallet/deposit-address-owner.server';
import { DepositAddressOwnershipConflictError } from '@/lib/wallet/deposit-address-owner';
import { parseStrictDecimalAmount } from '@/lib/financial-amount-validation';
import { isProductionFundsMovementReleased } from '@/lib/security/production-funds-readiness';
import { readBoundedJsonObject } from '@/lib/security/bounded-json';
import { enforceApiRateLimit } from '@/lib/security/api-rate-limit';
import { enforceSupabaseMfaAal2 } from '@/lib/security/supabase-mfa';
import { safeErrorLabel } from '@/lib/security/safe-log';

const SAFE_TRANSFER_REJECTION_MESSAGES: Readonly<Record<string, string>> = Object.freeze({
  TRANSFER_PARTICIPANT_REQUIRED: 'A sender and recipient are required.',
  UNSUPPORTED_TRANSFER_ASSET: 'This asset is not supported for internal transfers.',
  TRANSFER_ASSET_DISABLED: 'This asset is disabled or unavailable for internal transfers.',
  RECIPIENT_NOT_FOUND: 'Recipient profile could not be resolved.',
  SELF_TRANSFER_BLOCKED: 'You cannot transfer funds to yourself.',
  SENDER_PROFILE_NOT_FOUND: 'Sender profile could not be verified.',
  RECIPIENT_PROFILE_NOT_FOUND: 'Recipient profile could not be verified.',
  USER_BLOCKED_TRANSFER: 'This transfer is unavailable because one account has blocked the other.',
  SENDER_ACCOUNT_RESTRICTED: 'Sender account is not eligible to transfer funds.',
  RECIPIENT_ACCOUNT_RESTRICTED: 'Recipient account is not eligible to receive transfers.',
  SENDER_ID_REQUIRED: 'A valid sender account is required.',
  UNAUTHORIZED: 'The transfer request could not be authorised.',
  IDEMPOTENCY_KEY_REQUIRED: 'A transfer request identifier is required.',
  IDEMPOTENCY_REQUEST_INCOMPLETE: 'The transfer request is incomplete. Submit the transfer details again.',
  IDEMPOTENCY_KEY_REUSE_CONFLICT: 'This transfer request identifier was already used with different details.',
  PLATFORM_CONTROL_STATE_UNAVAILABLE: 'Transfers are temporarily unavailable while platform controls are verified.',
  PLATFORM_EMERGENCY_MODE: 'Transfers are temporarily suspended.',
  TRANSFERS_DISABLED: 'Internal transfers are currently disabled.',
  WITHDRAWAL_APPROVAL_PENDING: 'Transfers are unavailable while a previous withdrawal awaits review.',
  USER_EMERGENCY_FROZEN: 'This account is not eligible for internal transfers.',
  KYC_REQUIRED: 'Identity verification is required before transferring funds.',
  INSUFFICIENT_BALANCE: 'There is not enough available balance to complete this transfer.',
});

function parseTransferAmount(value: unknown): { decimal: string; numeric: number } | null {
  const parsed = parseStrictDecimalAmount(value, {
    maxDecimals: 8,
    maxIntegerDigits: 18,
  });
  return parsed ? { decimal: parsed.decimal, numeric: parsed.value } : null;
}

export async function POST(req: NextRequest) {
  try {
    const supabase = await createClient();
    const { data: { user }, error: authError } = await supabase.auth.getUser();

    if (authError || !user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const rateLimited = await enforceApiRateLimit(req, {
      scope: 'wallet:transfer',
      userId: user.id,
      maxRequests: 20,
      windowSeconds: 300,
    });
    if (rateLimited) return rateLimited;

    // Pending Withdrawal Approval Lockout Check
    const isWithdrawalPending = await hasPendingWithdrawalApproval(user.id);
    if (isWithdrawalPending) {
      return NextResponse.json({
        error: 'Your previous withdrawal is awaiting administrator approval. You cannot initiate transfers until it is approved or rejected.',
        code: 'WITHDRAWAL_APPROVAL_PENDING',
      }, { status: 403 });
    }

    if (!isProductionFundsMovementReleased()) {
      return NextResponse.json(
        {
          error: 'Internal transfers are disabled until production custody and on-chain screening are independently released.',
          code: 'PRODUCTION_INTERNAL_TRANSFER_DISABLED',
        },
        { status: 423, headers: { 'Cache-Control': 'no-store, max-age=0' } },
      );
    }

    // Platform Guard Check
    try {
      await assertPlatformControlAllowed('transfer', { userId: user.id });
    } catch (guardErr: any) {
      return NextResponse.json(
        { error: guardErr.message || 'Internal transfers are temporarily disabled.', code: guardErr.code || 'PLATFORM_TRANSFERS_DISABLED' },
        { status: guardErr.statusCode || 403 }
      );
    }

    const parsedBody = await readBoundedJsonObject(req, 8 * 1024);
    if (!parsedBody.ok) {
      return NextResponse.json({ error: parsedBody.error }, { status: parsedBody.status });
    }
    const body = parsedBody.data;
    const admin = getSupabaseAdminClient();

    const {
      recipientInput,
      recipientUsername,
      asset,
      crypto,
      amount,
      totpCode,
      idempotencyKey: bodyIdempotencyKey,
      idempotency_key,
      requestId,
    } = body;

    const rawTarget = typeof recipientInput === 'string'
      ? recipientInput
      : typeof recipientUsername === 'string'
        ? recipientUsername
        : '';
    const targetIdentifier = rawTarget.trim();
    const rawAsset = typeof asset === 'string'
      ? asset
      : typeof crypto === 'string'
        ? crypto
        : 'USDT';
    const coinSymbol = rawAsset.toUpperCase().trim();
    const parsedAmount = parseTransferAmount(amount);
    const numericAmount = parsedAmount?.numeric ?? Number.NaN;

    // Extract a bounded, predictable client idempotency key.
    const headerIdempotencyKey = req.headers.get('x-idempotency-key') || req.headers.get('idempotency-key');
    const rawKeyValue = [bodyIdempotencyKey, idempotency_key, requestId, headerIdempotencyKey]
      .find((value) => typeof value === 'string' && value.trim().length > 0);
    const rawKey = typeof rawKeyValue === 'string' ? rawKeyValue.trim() : '';
    const idempotencyKey = /^[A-Za-z0-9._:-]{8,128}$/.test(rawKey) ? rawKey : null;

    if (!idempotencyKey) {
      return NextResponse.json({
        error: 'Idempotency key is required for transfer execution (must be between 8 and 128 characters).',
        code: 'IDEMPOTENCY_KEY_REQUIRED'
      }, { status: 400 });
    }

    if (!['USDT', 'BTC', 'ETH', 'LTC'].includes(coinSymbol)) {
      return NextResponse.json(
        { error: 'Only USDT, BTC, ETH, and LTC are supported for internal transfers.', code: 'UNSUPPORTED_TRANSFER_ASSET' },
        { status: 400 },
      );
    }

    if (!targetIdentifier || targetIdentifier.length > 128 || !coinSymbol || !parsedAmount) {
      return NextResponse.json({
        error: 'Invalid transfer payload. Recipient and a positive amount with at most 8 decimal places are required.',
        code: 'INVALID_TRANSFER_AMOUNT',
      }, { status: 400 });
    }

    // 1. Fetch sender profile & check banned / restricted / emergency frozen status
    const { data: senderProfile, error: senderProfileError } = await admin
      .from('profiles')
      .select('id, username, is_banned, is_restricted, is_suspended, is_minor_restricted, is_emergency_frozen, is_on_hold, blocked_users, account_status, status, is_2fa_enabled, is_mfa_enabled, two_factor_enabled, totp_secret, two_factor_secret, is_verified, id_verified, kyc_status, verification_tier')
      .eq('id', user.id)
      .maybeSingle();

    if (senderProfileError) {
      return NextResponse.json({ error: 'Sender security state could not be verified safely.' }, { status: 503 });
    }
    if (!senderProfile) {
      return NextResponse.json({ error: 'Sender profile not found.' }, { status: 404 });
    }

    // Block sender if banned, restricted, or emergency frozen
    if (isTransferAccountBlocked(senderProfile)) {
      return NextResponse.json({
        error: senderProfile.is_emergency_frozen
          ? 'USER_EMERGENCY_FROZEN: Your account is under an individual emergency freeze. Transfers are disabled.'
          : 'Your account is restricted or banned. You cannot send or receive transfers.',
        code: senderProfile.is_emergency_frozen ? 'USER_EMERGENCY_FROZEN' : 'ACCOUNT_RESTRICTED'
      }, { status: 403 });
    }

    // 1b. Enforce Tier 2 KYC for Transfer OUT (Tier 1 is blocked)
    const isSenderTier2 = isTier2User(senderProfile);

    if (!isSenderTier2) {
      return NextResponse.json({
        error: 'KYC verification is required to transfer funds out.',
        code: 'KYC_REQUIRED',
        requires_kyc: true,
      }, { status: 403 });
    }

    // 2. Conditional 2FA & Supabase AAL2 check
    const supabaseMfaGate = await enforceSupabaseMfaAal2(supabase as any, {
      allowWhenNoVerifiedFactors: process.env.REQUIRE_SUPABASE_MFA_AAL2 !== 'true',
      actionLabel: 'transfer wallet funds',
    });
    if (!supabaseMfaGate.ok) {
      return supabaseMfaGate.response;
    }

    const is2faActive = Boolean(senderProfile?.is_2fa_enabled || senderProfile?.is_mfa_enabled || senderProfile?.two_factor_enabled);
    const secret = senderProfile?.totp_secret || senderProfile?.two_factor_secret;

    if (is2faActive) {
      if (!totpCode) {
        return NextResponse.json({ error: '6-digit Authenticator TOTP code is required' }, { status: 403 });
      }

      const verification = await verifyUserTotpForSensitiveAction(
        admin, user.id, secret, totpCode, 'transfer'
      );
      if (!verification.ok) {
        return NextResponse.json(
          { error: verification.error },
          {
            status: verification.status,
            headers: verification.retryAfterSeconds
              ? { 'Retry-After': String(verification.retryAfterSeconds) }
              : undefined,
          }
        );
      }
    }

    // 3. Resolve recipient: Can be username, profile ID, user's email, or user's deposit address
    let recipientProfile: {
      id: string;
      username: string;
      is_banned?: boolean | null;
      is_restricted?: boolean | null;
      is_suspended?: boolean | null;
      is_minor_restricted?: boolean | null;
      is_emergency_frozen?: boolean | null;
      is_on_hold?: boolean | null;
      blocked_users?: string[] | null;
      account_status?: string | null;
      status?: string | null;
    } | null = null;
    const cleanTarget = targetIdentifier.replace(/^@/, '').trim();
    // Treat user input literally in LIKE-based lookups; '%' and '_' otherwise act as wildcards.
    const escapedTargetPattern = cleanTarget.replace(/[\\%_]/g, '\\$&');
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(cleanTarget);

    // 3a. Check by exact / case-insensitive username in profiles
    const { data: profByUsername, error: usernameLookupError } = await admin
      .from('profiles')
      .select('id, username, is_banned, is_restricted, is_suspended, is_minor_restricted, is_emergency_frozen, is_on_hold, blocked_users, account_status, status')
      .ilike('username', escapedTargetPattern)
      .maybeSingle();

    if (usernameLookupError) {
      return NextResponse.json({ error: 'Recipient could not be verified safely.' }, { status: 503 });
    }
    if (profByUsername) {
      recipientProfile = profByUsername;
    }

    // 3b. Check if cleanTarget is a valid UUID and matches id
    if (!recipientProfile && isUuid) {
      const { data: profById, error: idLookupError } = await admin
        .from('profiles')
        .select('id, username, is_banned, is_restricted, is_suspended, is_minor_restricted, is_emergency_frozen, is_on_hold, blocked_users, account_status, status')
        .eq('id', cleanTarget)
        .maybeSingle();
      if (idLookupError) {
        return NextResponse.json({ error: 'Recipient could not be verified safely.' }, { status: 503 });
      }
      if (profById) {
        recipientProfile = profById;
      }
    }

    // 3c. Resolve exact deposit-address ownership across both private registries.
    // Email and full-name lookups are intentionally unsupported: recipient
    // discovery is through a public username, UUID, or exact owned wallet address.
    // The helper fails closed if the two registries disagree about the owner.
    if (!recipientProfile) {
      let depositAddressOwner: string | null;
      try {
        depositAddressOwner = await resolveDepositAddressOwner(admin, cleanTarget);
      } catch (lookupError) {
        if (lookupError instanceof DepositAddressOwnershipConflictError) {
          return NextResponse.json(
            { error: 'This deposit address has conflicting ownership records. Contact support before sending funds.', code: lookupError.code },
            { status: 409 }
          );
        }
        throw lookupError;
      }

      if (depositAddressOwner) {
        const { data: profByAddr, error: profileLookupError } = await admin
          .from('profiles')
          .select('id, username, is_banned, is_restricted, is_suspended, is_minor_restricted, is_emergency_frozen, is_on_hold, blocked_users, account_status, status')
          .eq('id', depositAddressOwner)
          .maybeSingle();

        if (profileLookupError) {
          throw new Error('Recipient profile could not be verified for this deposit address.');
        }
        if (profByAddr) recipientProfile = profByAddr;
      }
    }

    // 3e. Do not enumerate Auth users or create profiles during a transfer.
    // Recipient profiles must be provisioned by the normal signup/profile workflow.
    // This avoids partial account creation, email-prefix misrouting, and dependence
    // on the first page of the Auth admin user listing.

    if (!recipientProfile) {
      return NextResponse.json({ error: `Recipient "${targetIdentifier}" not found on Wayones.` }, { status: 404 });
    }

    if (recipientProfile.id === user.id) {
      return NextResponse.json({ error: 'You cannot transfer funds to yourself.' }, { status: 400 });
    }

    const senderBlocksRecipient = Array.isArray(senderProfile.blocked_users)
      && senderProfile.blocked_users.some((id: string) => id.toLowerCase() === recipientProfile!.id.toLowerCase());
    const recipientBlocksSender = Array.isArray(recipientProfile.blocked_users)
      && recipientProfile.blocked_users.some((id: string) => id.toLowerCase() === user.id.toLowerCase());

    // Check the normalized relationship table as well as the legacy profile
    // mirror. A partial legacy migration or stale mirror must not bypass blocks.
    const [senderBlockResult, recipientBlockResult] = await Promise.all([
      admin.from('user_blocks')
        .select('id')
        .eq('blocker_id', user.id)
        .eq('blocked_id', recipientProfile.id)
        .maybeSingle(),
      admin.from('user_blocks')
        .select('id')
        .eq('blocker_id', recipientProfile.id)
        .eq('blocked_id', user.id)
        .maybeSingle(),
    ]);
    if (senderBlockResult.error || recipientBlockResult.error) {
      return NextResponse.json({ error: 'Block status could not be verified safely.', code: 'BLOCK_STATUS_UNAVAILABLE' }, { status: 503 });
    }
    const normalizedBlockExists = Boolean(senderBlockResult.data || recipientBlockResult.data);
    if (senderBlocksRecipient || recipientBlocksSender || normalizedBlockExists) {
      return NextResponse.json({
        error: 'This transfer is unavailable because one account has blocked the other.',
        code: 'USER_BLOCKED_TRANSFER',
      }, { status: 403 });
    }

    // Block recipient if banned, restricted, on hold, or emergency frozen
    if (isTransferAccountBlocked(recipientProfile)) {
      return NextResponse.json({
        error: `Cannot transfer: Recipient @${recipientProfile.username} is restricted or frozen on the platform.`,
      }, { status: 403 });
    }

    const senderName = senderProfile?.username || 'Trader';
    const recipientName = recipientProfile.username || targetIdentifier.replace(/^@/, '');

    let transferFeeRate: number;
    try {
      const feeSettings = await getPlatformFeeSettings();
      transferFeeRate = feeSettings.platformFeePercent / 100;
    } catch (feeError) {
      console.error('[Internal Transfer] Fee settings could not be verified.', { errorCode: safeErrorLabel(feeError) });
      return NextResponse.json({
        error: 'Transfer fee settings are temporarily unavailable. Please retry.',
        code: 'TRANSFER_FEE_CONFIG_UNAVAILABLE',
      }, { status: 503 });
    }

    // 4. Delegate atomic transfer, balance updates, ledgering, and transfer recording to canonical database RPC
    const { data: rpcResult, error: rpcError } = await admin.rpc('execute_internal_transfer', {
      p_sender_id: user.id,
      p_recipient_username: recipientProfile.username,
      p_asset: coinSymbol,
      p_gross_amount: parsedAmount.decimal,
      p_idempotency_key: idempotencyKey,
    });

    if (rpcError) {
      console.error('[Internal Transfer] RPC execute_internal_transfer failed.', { errorCode: safeErrorLabel(rpcError) });
      return NextResponse.json({
        error: 'Failed to execute internal transfer. Verify the transfer status before retrying.',
        code: 'TRANSFER_RPC_ERROR',
      }, { status: 409 });
    }

    // Fail closed: Ensure RPC response is valid and explicitly reports success
    interface TransferRpcResponse {
      success?: boolean;
      transfer_id?: string;
      public_id?: string;
      sender_id?: string;
      recipient_id?: string;
      asset?: string;
      gross_amount?: number | string;
      net_amount?: number | string;
      fee_amount?: number | string;
      fee_rate?: number | string | null;
      fee?: number | string;
      total_deduction?: number | string;
      sender_balance_after?: number | string;
      recipient_balance_after?: number | string;
      status?: string;
      idempotent_replay?: boolean;
      code?: string;
      error?: string;
    }

    const transferData = rpcResult as TransferRpcResponse | null;

    if (!transferData || transferData.success !== true) {
      const candidateCode = typeof transferData?.code === 'string' ? transferData.code : '';
      const safeCode = Object.prototype.hasOwnProperty.call(SAFE_TRANSFER_REJECTION_MESSAGES, candidateCode)
        ? candidateCode
        : 'TRANSFER_REJECTED';
      return NextResponse.json({
        error: SAFE_TRANSFER_REJECTION_MESSAGES[safeCode] || 'The internal transfer was rejected.',
        code: safeCode,
      }, { status: 400 });
    }

    // Verify identity, asset, amount, and all financial fields before reporting success.
    // The database RPC has already committed atomically; this guard prevents a malformed
    // or mismatched result from being presented to the caller as a valid receipt.
    if (!isValidTransferRpcResponse(transferData, {
      senderId: user.id,
      recipientId: recipientProfile.id,
      asset: coinSymbol,
      amount: numericAmount,
    })) {
      console.error('[Internal Transfer] RPC response failed financial integrity validation.');
      return NextResponse.json({
        error: 'Transfer result could not be safely verified. Contact support before retrying.',
        code: 'INVALID_RPC_RESPONSE',
      }, { status: 500 });
    }

    const isIdempotentReplay = Boolean(transferData.idempotent_replay);
    const reportedFeeRate = transferData.fee_rate != null ? Number(transferData.fee_rate) : null;
    const appliedTransferFeeRate = reportedFeeRate !== null && Number.isFinite(reportedFeeRate)
      ? reportedFeeRate
      : transferFeeRate;
    const transferId = String(transferData.public_id || transferData.transfer_id);
    const dbTransferId = String(transferData.transfer_id);
    const grossAmount = Number(transferData.gross_amount);
    const netAmount = Number(transferData.net_amount);
    const feeAmount = Number(transferData.fee_amount);
    const totalDeduction = Number(transferData.total_deduction);
    const senderBalanceAfter = transferData.sender_balance_after != null ? Number(transferData.sender_balance_after) : undefined;
    const recipientBalanceAfter = transferData.recipient_balance_after != null ? Number(transferData.recipient_balance_after) : undefined;
    const transferStatus = String(transferData.status || 'confirmed').toLowerCase();

    // 5. Dispatch confirmation notification for sender only on new transfer (not replay)
    if (!isIdempotentReplay) {
      try {
        await admin.from('notifications').insert({
          user_id: user.id,
          title: 'Transfer Sent',
          message: `Successfully transferred ${grossAmount} ${coinSymbol} to @${recipientName} (${(appliedTransferFeeRate * 100).toFixed(2)}% Fee: ${feeAmount} ${coinSymbol}, Total Deducted: ${totalDeduction} ${coinSymbol}).`,
          type: 'transfer',
          is_read: false,
          metadata: { link: '/wallet' },
          created_at: new Date().toISOString(),
        });
      } catch (notifErr) {
        console.warn('Sender transfer notification insert failed safely.', { errorCode: safeErrorLabel(notifErr) });
      }
    }

    const message = isIdempotentReplay
      ? `Transfer was already completed previously (ID: ${transferId}).`
      : `Successfully transferred ${grossAmount} ${coinSymbol} to @${recipientName} (${(appliedTransferFeeRate * 100).toFixed(2)}% Fee: ${feeAmount} ${coinSymbol}, Total Deducted: ${totalDeduction} ${coinSymbol}).`;

    return NextResponse.json({
      success: true,
      idempotentReplay: isIdempotentReplay,
      idempotent_replay: isIdempotentReplay,
      transferId,
      publicId: transferData.public_id || transferId,
      dbTransferId,
      amount: grossAmount,
      grossAmount,
      netAmount,
      fee: feeAmount,
      feeAmount,
      totalDeduction,
      total_deduction: totalDeduction,
      crypto: coinSymbol,
      asset: coinSymbol,
      senderUsername: senderName,
      recipientUsername: recipientName,
      senderBalanceAfter,
      recipientBalanceAfter,
      status: transferStatus,
      message,
    }, { status: 200 });

  } catch (err: unknown) {
    console.error('Transfer API route failed safely.', { errorCode: safeErrorLabel(err) });
    return NextResponse.json({ error: 'Internal server error during transfer.' }, { status: 500 });
  }
}

