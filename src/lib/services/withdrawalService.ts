import { createClient, getSupabaseAdminClient } from '@/lib/supabase/server';
import { verifyUserTotpForSensitiveAction } from '@/lib/2fa';
import { assertPlatformControlAllowed } from '@/lib/platform-guard';
import { parseExactPositiveDecimalString, parseStrictDecimalAmount } from '@/lib/financial-amount-validation';
import { checkPasswordChangeHold } from '@/lib/withdrawal-security';
import { isProductionFundsMovementReleased } from '@/lib/security/production-funds-readiness';
import { enforceAccountApiRateLimit } from '@/lib/security/api-rate-limit';
import { enforceSupabaseMfaAal2 } from '@/lib/security/supabase-mfa';
import { screenOnchainOperation } from '@/lib/compliance/onchain-kyt-screening';
import {
  resolveAuthoritativeWithdrawalFee,
  calculateWithdrawalUsdEquivalent,
  type AuthoritativeWithdrawalFee,
} from '@/lib/withdrawal-fee-quote';
import {
  compareExactDecimalStrings,
  evaluateWithdrawalAccountEligibility,
  getWithdrawalAmountDecimals,
  isSupportedWithdrawalPair,
  normalizeWithdrawalNetwork as normalizeNetwork,
  validateWithdrawalDestination as validateDestinationAddress,
  SUPPORTED_WITHDRAWAL_ASSETS as SUPPORTED_ASSETS,
  getSupportedWithdrawalNetworks,
} from '@/lib/withdrawal-validation';

// BTC/LTC request creation remains independently gated by ENABLE_UTXO_WITHDRAWALS
// and the database's utxo_withdrawals_enabled control.

export interface WithdrawalRequestInput {
  asset?: string;
  amount?: string;
  network?: string;
  chain?: string;
  destinationAddress?: string;
  totpCode?: string;
  idempotencyKey?: string;
  authHeader?: string | null;
}

export interface WithdrawalServiceResult {
  success: boolean;
  withdrawalId?: string;
  status: string;
  asset?: string;
  network?: string;
  destinationAddress?: string;
  amountRequested?: number;
  networkFee?: number;
  totalDebited?: number;
  message: string;
  error?: string;
  statusCode?: number;
  retryAfterSeconds?: number;
}

/**
 * Unified Canonical Server-Side Withdrawal Gateway
 */
export async function executeCanonicalWithdrawal(input: WithdrawalRequestInput): Promise<WithdrawalServiceResult> {
  // Reject coercible numeric JSON, exponent syntax and non-decimal input even
  // while the withdrawal release interlock is closed. The network-specific scale
  // is checked again below before any future reservation path can run.
  if (!parseStrictDecimalAmount(input.amount, { maxDecimals: 18, maxIntegerDigits: 18 })) {
    return {
      success: false,
      status: 'INVALID_AMOUNT',
      error: 'Withdrawal amount must be a positive decimal string with supported precision.',
      message: 'Invalid withdrawal amount.',
      statusCode: 400,
    };
  }

  // Source-controlled production interlock: this build does not yet include
  // a released non-exportable signer and on-chain sanctions/exposure screening
  // adapter. Reject before DB reads, reservations, or idempotency records.
  if (!isProductionFundsMovementReleased(process.env)) {
    return {
      success: false,
      status: 'PRODUCTION_FINANCIAL_RELEASE_BLOCKED',
      error: 'Production withdrawals remain disabled until non-exportable custody signing and on-chain screening integrations are released and verified.',
      message: 'Withdrawals are temporarily unavailable. Your wallet balance has not been changed.',
      statusCode: 503,
    };
  }

  // Independent release interlock: the deployed production request/worker/settlement
  // RPC contracts are not yet schema-compatible. Do not reserve any funds until a
  // schema-matched migration is deployed, verified, and this switch is deliberately enabled.
  if (process.env.ENABLE_WITHDRAWALS !== 'true') {
    return {
      success: false,
      status: 'DISABLED',
      error: 'Withdrawals are temporarily unavailable while secure settlement infrastructure is being completed.',
      message: 'Withdrawals are temporarily unavailable. Your wallet balance has not been changed.',
      statusCode: 503,
    };
  }

  // Authoritative server-side platform guard: check if withdrawals are allowed
  try {
    await assertPlatformControlAllowed('withdrawal');
  } catch (guardErr: any) {
    return {
      success: false,
      status: 'REJECTED',
      error: guardErr.message || 'Withdrawals are temporarily disabled by administrator.',
      message: guardErr.message || 'Withdrawals are temporarily disabled by administrator.',
      statusCode: guardErr.statusCode || 403,
    };
  }

  const supabaseAdmin = getSupabaseAdminClient();

  // 1. Check Global Emergency Pause
  const { data: settings, error: settingsError } = await supabaseAdmin
    .from('platform_settings')
    .select('global_kill_switch_active, withdrawals_enabled')
    .eq('id', 1)
    .maybeSingle();

  // Financial controls must fail closed if the authoritative settings row cannot be read.
  if (settingsError || !settings) {
    return {
      success: false,
      status: 'WITHDRAWAL_CONTROLS_UNAVAILABLE',
      error: 'Withdrawals are temporarily unavailable while security controls are checked. Please try again later.',
      message: 'Withdrawal security settings could not be verified.',
      statusCode: 503,
    };
  }

  if (settings.global_kill_switch_active || !settings.withdrawals_enabled) {
    return {
      success: false,
      status: 'REJECTED',
      error: 'EMERGENCY_PAUSE: Withdrawals are temporarily disabled for system maintenance.',
      message: 'Withdrawals are currently disabled for maintenance.',
      statusCode: 503,
    };
  }

  // 2. Authenticate Caller Session
  const supabase = await createClient();
  let user: any = null;

  if (input.authHeader && input.authHeader.startsWith('Bearer ')) {
    const token = input.authHeader.replace(/^Bearer\s+/i, '').trim();
    try {
      const { data, error } = await supabaseAdmin.auth.getUser(token);
      if (!error && data?.user) {
        user = data.user;
      }
    } catch {}
  }

  if (!user) {
    const { data: { user: cookieUser }, error: authError } = await supabase.auth.getUser();
    if (!authError && cookieUser) {
      user = cookieUser;
    }
  }

  if (!user) {
    return {
      success: false,
      status: 'UNAUTHORIZED',
      error: 'Unauthorized: Active user session required',
      message: 'Active user session required',
      statusCode: 401,
    };
  }

  // Enforce authenticated account-wide withdrawal rate limit independent of IP,
  // preventing rotating proxies or withdrawal route aliases from resetting quota.
  const accountRateLimited = await enforceAccountApiRateLimit({
    scope: 'wallet:withdraw',
    userId: user.id,
    maxRequests: 15,
    windowSeconds: 300,
  });
  if (accountRateLimited) {
    const retryAfterHeader = Number(accountRateLimited.headers.get('Retry-After') || 300);
    return {
      success: false,
      status: accountRateLimited.status === 503 ? 'RATE_LIMIT_UNAVAILABLE' : 'RATE_LIMIT_EXCEEDED',
      error:
        accountRateLimited.status === 503
          ? 'Rate-limit protection is temporarily unavailable. Please try again shortly.'
          : 'Too many withdrawal requests. Please wait before trying again.',
      message:
        accountRateLimited.status === 503
          ? 'Rate-limit protection unavailable.'
          : 'Too many withdrawal requests.',
      statusCode: accountRateLimited.status,
      retryAfterSeconds: Number.isFinite(retryAfterHeader) ? retryAfterHeader : 300,
    };
  }

  // 3. User Profile Verification & Security Checks
  const { data: userProfile, error: profileError } = await supabaseAdmin
    .from('profiles')
    .select('id, is_verified, kyc_status, id_verified, is_kyc_locked, is_2fa_enabled, is_mfa_enabled, two_factor_enabled, totp_secret, two_factor_secret, is_banned, is_restricted, is_suspended, is_on_hold, is_withdrawal_locked, is_emergency_frozen, is_minor_restricted, withdrawals_disabled, account_status, status')
    .eq('id', user.id)
    .maybeSingle();

  if (profileError || !userProfile) {
    return {
      success: false,
      status: 'ACCOUNT_STATUS_UNAVAILABLE',
      error: 'Withdrawals are temporarily unavailable because account security status could not be verified.',
      message: 'Account security status could not be verified.',
      statusCode: 503,
    };
  }

  const eligibility = evaluateWithdrawalAccountEligibility(userProfile as Record<string, unknown>);
  if (!eligibility.eligible) {
    const eligibilityMessage = eligibility.code === 'KYC_REQUIRED'
      ? 'KYC_REQUIRED: Approved Tier 2 identity verification is required to withdraw funds.'
      : eligibility.code === 'ACCOUNT_RESTRICTED'
        ? 'ACCOUNT_RESTRICTED: Withdrawals are restricted on your account. Please contact support@wayones.com.'
        : 'Withdrawals are unavailable because account eligibility could not be verified.';
    return {
      success: false,
      status: eligibility.code,
      error: eligibilityMessage,
      message: eligibilityMessage,
      statusCode: eligibility.statusCode,
    };
  }

  // Enforce Authoritative Password-Change Security Hold
  const pwdHold = await checkPasswordChangeHold(user.id);
  if (!pwdHold.isAvailable) {
    return {
      success: false,
      status: 'PASSWORD_WITHDRAWAL_HOLD_UNAVAILABLE',
      error: 'Withdrawals are temporarily unavailable because the password-change security hold could not be verified.',
      message: 'Password-change security hold could not be verified.',
      statusCode: 503,
    };
  }
  if (pwdHold.isHeld) {
    return {
      success: false,
      status: 'PASSWORD_WITHDRAWAL_HOLD',
      error: `PASSWORD_WITHDRAWAL_HOLD: Withdrawals are temporarily suspended following a recent password change for security reasons. Please try again in ${pwdHold.remainingHours} hour(s).`,
      message: `Withdrawals are temporarily held for security after a password change. Remaining hold: ${pwdHold.remainingHours} hour(s).`,
      statusCode: 403,
    };
  }

  // Enforce Supabase Auth TOTP AAL2 whenever the account has verified MFA factors
  // (or unconditionally when REQUIRE_SUPABASE_MFA_AAL2=true).
  const supabaseMfaGate = await enforceSupabaseMfaAal2(supabase as any, {
    allowWhenNoVerifiedFactors: process.env.REQUIRE_SUPABASE_MFA_AAL2 !== 'true',
    actionLabel: 'create a withdrawal',
    bearerToken: input.authHeader?.replace(/^Bearer\s+/i, '').trim() || null,
  });
  if (!supabaseMfaGate.ok) {
    return {
      success: false,
      status: supabaseMfaGate.code,
      error: supabaseMfaGate.error,
      message: supabaseMfaGate.error,
      statusCode: supabaseMfaGate.httpStatus,
    };
  }

  // Enforce Authoritative 2FA TOTP Verification
  const is2faActive = Boolean(userProfile?.is_2fa_enabled || userProfile?.is_mfa_enabled || userProfile?.two_factor_enabled);
  const secret = userProfile?.totp_secret || userProfile?.two_factor_secret;

  if (is2faActive) {
    if (typeof input.totpCode !== 'string' || input.totpCode.trim().length === 0 || input.totpCode.length > 128) {
      return {
        success: false,
        status: 'TWO_FACTOR_REQUIRED',
        error: 'TWO_FACTOR_REQUIRED: A 6-digit authenticator TOTP code is required to execute a withdrawal.',
        message: 'A 6-digit authenticator code is required.',
        statusCode: 403,
      };
    }
    const verification = await verifyUserTotpForSensitiveAction(
      supabaseAdmin, user.id, secret, input.totpCode, 'withdrawal'
    );
    if (!verification.ok) {
      return {
        success: false,
        status: verification.status === 429 ? 'TWO_FACTOR_RATE_LIMITED' : verification.status === 401 ? 'INVALID_2FA' : 'TWO_FACTOR_UNAVAILABLE',
        error: verification.error,
        message: verification.error,
        statusCode: verification.status,
        retryAfterSeconds: verification.retryAfterSeconds,
      };
    }
  }

  // 4. Validate Asset, Network and exact decimal precision.
  const rawAmount = input.amount;
  if (typeof rawAmount !== 'string') {
    return {
      success: false,
      status: 'INVALID_AMOUNT',
      error: 'Withdrawal amount must be supplied as a decimal string.',
      message: 'Invalid withdrawal amount.',
      statusCode: 400,
    };
  }

  if (typeof input.asset !== 'string' || !input.asset.trim()) {
    return {
      success: false,
      status: 'UNSUPPORTED_ASSET',
      error: 'A valid withdrawal asset symbol is required.',
      message: 'Unsupported asset',
      statusCode: 400,
    };
  }
  if (
    (input.network !== undefined && input.network !== null && typeof input.network !== 'string') ||
    (input.chain !== undefined && input.chain !== null && typeof input.chain !== 'string')
  ) {
    return {
      success: false,
      status: 'UNSUPPORTED_NETWORK',
      error: 'Network must be provided as a valid text code.',
      message: 'Unsupported network',
      statusCode: 400,
    };
  }

  const assetSymbol = input.asset.toUpperCase().trim();
  const rawNetwork = input.network || input.chain;
  if (typeof rawNetwork !== 'string' || !rawNetwork.trim()) {
    return {
      success: false,
      status: 'UNSUPPORTED_NETWORK',
      error: 'A withdrawal network is required. It cannot be inferred safely from the asset.',
      message: 'Unsupported network',
      statusCode: 400,
    };
  }
  const networkCode = normalizeNetwork(rawNetwork);
  if (!networkCode) {
    return {
      success: false,
      status: 'UNSUPPORTED_NETWORK',
      error: 'A valid withdrawal network is required.',
      message: 'Unsupported network',
      statusCode: 400,
    };
  }

  if (!SUPPORTED_ASSETS.includes(assetSymbol as (typeof SUPPORTED_ASSETS)[number])) {
    return {
      success: false,
      status: 'UNSUPPORTED_ASSET',
      error: `Unsupported asset: ${assetSymbol}. Supported: ${SUPPORTED_ASSETS.join(', ')}.`,
      message: 'Unsupported asset',
      statusCode: 400,
    };
  }

  if (!isSupportedWithdrawalPair(assetSymbol, networkCode)) {
    const supportedNetworks = getSupportedWithdrawalNetworks(assetSymbol);
    return {
      success: false,
      status: 'UNSUPPORTED_NETWORK',
      error: `Unsupported network ${networkCode} for ${assetSymbol}. Supported: ${supportedNetworks.join(', ')}.`,
      message: 'Unsupported network',
      statusCode: 400,
    };
  }

  if ((assetSymbol === 'BTC' || assetSymbol === 'LTC') && process.env.ENABLE_UTXO_WITHDRAWALS !== 'true') {
    return {
      success: false,
      status: 'UTXO_WITHDRAWALS_DISABLED',
      error: 'BTC/LTC external withdrawals are disabled until the UTXO reservation and signing release is explicitly enabled.',
      message: 'BTC/LTC withdrawals are temporarily unavailable.',
      statusCode: 503,
    };
  }

  const allowedDecimals = getWithdrawalAmountDecimals(assetSymbol, networkCode);
  if (allowedDecimals === null) {
    return {
      success: false,
      status: 'UNSUPPORTED_NETWORK',
      error: `No withdrawal precision is configured for ${assetSymbol}/${networkCode}.`,
      message: 'Unsupported network',
      statusCode: 400,
    };
  }

  const strictAmount = parseStrictDecimalAmount(rawAmount, {
    maxDecimals: allowedDecimals,
    maxIntegerDigits: 18,
  });
  const parsedAmount = strictAmount?.value ?? Number.NaN;
  if (!strictAmount || !Number.isFinite(parsedAmount) || parsedAmount <= 0 || parsedAmount >= 1e18) {
    return {
      success: false,
      status: 'INVALID_AMOUNT_PRECISION',
      error: `Amount must be a positive decimal string with no more than ${allowedDecimals} fractional digits for ${networkCode}.`,
      message: 'Invalid withdrawal precision.',
      statusCode: 400,
    };
  }

  // The public registry is an additional server-side allow-list. Static code
  // support alone never enables a route absent from the live asset/network registry.
  const { data: assetConfig, error: assetConfigError } = await supabaseAdmin
    .from('assets')
    .select('code, is_enabled')
    .eq('code', assetSymbol)
    .maybeSingle();

  if (assetConfigError) {
    return {
      success: false,
      status: 'WITHDRAWAL_ASSET_CONFIG_UNAVAILABLE',
      error: 'The selected asset configuration could not be verified. Please retry later.',
      message: 'Asset configuration unavailable.',
      statusCode: 503,
    };
  }
  if (!assetConfig || assetConfig.is_enabled !== true) {
    return {
      success: false,
      status: 'UNSUPPORTED_ASSET',
      error: `Withdrawals are not enabled for ${assetSymbol}.`,
      message: 'Unsupported or disabled withdrawal asset.',
      statusCode: 400,
    };
  }

  const { data: networkConfig, error: networkConfigError } = await supabaseAdmin
    .from('asset_networks')
    .select('asset_code, network_code, is_enabled, is_withdrawal_enabled, min_withdrawal')
    .eq('asset_code', assetSymbol)
    .eq('network_code', networkCode)
    .maybeSingle();

  if (networkConfigError) {
    return {
      success: false,
      status: 'WITHDRAWAL_NETWORK_CONFIG_UNAVAILABLE',
      error: 'The selected asset/network configuration could not be verified. Please retry later.',
      message: 'Network configuration unavailable.',
      statusCode: 503,
    };
  }
  if (!networkConfig || networkConfig.is_enabled !== true || networkConfig.is_withdrawal_enabled !== true) {
    return {
      success: false,
      status: 'UNSUPPORTED_NETWORK',
      error: `Withdrawals are not enabled for ${assetSymbol} on ${networkCode}.`,
      message: 'Unsupported or disabled withdrawal network.',
      statusCode: 400,
    };
  }

  const rawMinWithdrawal = typeof networkConfig.min_withdrawal === 'string'
    ? networkConfig.min_withdrawal
    : typeof networkConfig.min_withdrawal === 'number' && Number.isFinite(networkConfig.min_withdrawal)
      ? networkConfig.min_withdrawal.toString()
      : null;
  const minWithdrawalText = rawMinWithdrawal !== null
    ? parseExactPositiveDecimalString(rawMinWithdrawal, 18)
    : null;
  const minimumComparison = minWithdrawalText
    ? compareExactDecimalStrings(strictAmount.decimal, minWithdrawalText, 18)
    : null;
  if (minimumComparison === null) {
    return {
      success: false,
      status: 'WITHDRAWAL_NETWORK_CONFIG_UNAVAILABLE',
      error: 'The configured network minimum is invalid or unavailable. Please contact support.',
      message: 'Network withdrawal minimum could not be verified.',
      statusCode: 503,
    };
  }
  if (minimumComparison < 0) {
    return {
      success: false,
      status: 'MIN_WITHDRAWAL_NOT_MET',
      error: `The minimum withdrawal for ${assetSymbol}/${networkCode} is ${minWithdrawalText} ${assetSymbol}.`,
      message: 'Network minimum withdrawal not met.',
      statusCode: 400,
    };
  }

  // Validate the destination against the selected network, then canonicalize
  // EVM addresses before fingerprinting or reserving the withdrawal.
  const addressValidation = validateDestinationAddress(input.destinationAddress || '', networkCode);
  if (!addressValidation.valid) {
    return {
      success: false,
      status: 'INVALID_ADDRESS',
      error: addressValidation.error || 'Invalid destination address format',
      message: 'Invalid destination address format',
      statusCode: 400,
    };
  }
  const validDestination = addressValidation.formatted;

  // Validate the caller key before mutable checks so a retry can return its original result.
  if (
    typeof input.idempotencyKey !== 'string' ||
    input.idempotencyKey.length < 16 ||
    input.idempotencyKey.length > 128 ||
    !/^[A-Za-z0-9._:-]+$/.test(input.idempotencyKey)
  ) {
    return {
      success: false,
      status: 'INVALID_IDEMPOTENCY_KEY',
      error: 'A valid idempotency key (16–128 letters, numbers, dots, underscores, colons, or hyphens) is required.',
      message: 'Invalid idempotency key',
      statusCode: 400,
    };
  }

  // Return an already-committed receipt before consulting current gas or market
  // feeds. The helper uses the exact same fingerprint as the atomic reservation RPC.
  const { data: replayLookup, error: replayLookupError } = await supabaseAdmin.rpc(
    'get_withdrawal_idempotency_replay',
    {
      p_user_id: user.id,
      p_network: networkCode,
      p_to_address: validDestination,
      p_amount: strictAmount.decimal,
      p_asset: assetSymbol,
      p_idempotency_key: input.idempotencyKey,
    }
  );

  if (replayLookupError) {
    if (replayLookupError.code === '23505') {
      return {
        success: false,
        status: 'IDEMPOTENCY_KEY_CONFLICT',
        error: 'This idempotency key was already used for different withdrawal details. Use a new key only for a new withdrawal.',
        message: 'Idempotency key conflict',
        statusCode: 409,
      };
    }
    if (replayLookupError.code === '55P03') {
      return {
        success: false,
        status: 'WITHDRAWAL_ALREADY_PROCESSING',
        error: 'A request with this idempotency key is already being processed. Check withdrawal history before retrying.',
        message: 'Withdrawal request is already processing',
        statusCode: 409,
      };
    }
    return {
      success: false,
      status: 'IDEMPOTENCY_LOOKUP_UNAVAILABLE',
      error: 'Withdrawal history could not be verified. Check your withdrawal history before retrying.',
      message: 'Withdrawal idempotency could not be verified.',
      statusCode: 503,
    };
  }

  if (!replayLookup || typeof replayLookup.found !== 'boolean') {
    return {
      success: false,
      status: 'IDEMPOTENCY_LOOKUP_UNAVAILABLE',
      error: 'Withdrawal history could not be verified. Check your withdrawal history before retrying.',
      message: 'Withdrawal idempotency response was invalid.',
      statusCode: 503,
    };
  }

  if (replayLookup.found === true) {
    const saved = replayLookup.response as Record<string, unknown> | undefined;
    const savedAmount = Number(saved?.amount);
    const savedFee = Number(saved?.network_fee);
    const savedTotal = Number(saved?.total_debited);
    const savedWithdrawalId = saved?.withdrawal_id;
    const savedStatus = saved?.status;
    if (
      saved?.success !== true ||
      typeof savedWithdrawalId !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(savedWithdrawalId) ||
      typeof savedStatus !== 'string' ||
      !Number.isFinite(savedAmount) || savedAmount <= 0 ||
      !Number.isFinite(savedFee) || savedFee < 0 ||
      !Number.isFinite(savedTotal) || savedTotal <= 0 ||
      Math.abs(savedTotal - (savedAmount + savedFee)) > 1e-8
    ) {
      return {
        success: false,
        status: 'RESERVATION_UNCONFIRMED',
        error: 'The saved withdrawal receipt could not be verified. Check withdrawal history before retrying.',
        message: 'Saved withdrawal receipt is invalid.',
        statusCode: 503,
      };
    }

    return {
      success: true,
      withdrawalId: savedWithdrawalId,
      status: savedStatus,
      asset: typeof saved.asset === 'string' ? saved.asset : assetSymbol,
      network: typeof saved.network === 'string' ? saved.network : networkCode,
      destinationAddress: validDestination,
      amountRequested: savedAmount,
      networkFee: savedFee,
      totalDebited: savedTotal,
      message: 'Previously submitted withdrawal request retrieved successfully.',
      statusCode: 200,
    };
  }

  // Pending-approval lockout, maximum amount and rolling 24-hour limit are
  // enforced by request_withdrawal inside the idempotent reservation transaction.

  // 5. Server-Authoritative Fee and USD Quote. Any missing RPC, live price,
  // hot-wallet signer, or governance setting blocks the request before reservation.
  let feeInfo: AuthoritativeWithdrawalFee;
  let usdEquivalentText: string;
  let usdEquivalent: number;
  try {
    feeInfo = await resolveAuthoritativeWithdrawalFee(
      assetSymbol,
      networkCode,
      validDestination,
      strictAmount.decimal,
    );
    usdEquivalentText = await calculateWithdrawalUsdEquivalent(assetSymbol, strictAmount.decimal);
    usdEquivalent = Number(usdEquivalentText);
  } catch {
    return {
      success: false,
      status: 'WITHDRAWAL_FEE_QUOTE_UNAVAILABLE',
      error: 'A fresh, authoritative network fee and USD price could not be verified. No funds were reserved; please retry later.',
      message: 'Withdrawal fee quote unavailable.',
      statusCode: 503,
    };
  }
  if (
    !Number.isFinite(usdEquivalent) ||
    BigInt(usdEquivalentText.replace('.', '')) < 500n
  ) {
    return {
      success: false,
      status: 'MIN_WITHDRAWAL_USD_NOT_MET',
      error: 'The minimum withdrawal is $5 USD equivalent. Smaller deposits may remain in your wallet, but cannot be withdrawn until the minimum is reached.',
      message: 'Minimum withdrawal is $5 USD equivalent.',
      statusCode: 400,
    };
  }

  // 6. Fail-closed on-chain KYT & sanctions screening prior to balance reservation.
  const kytResult = await screenOnchainOperation({
    direction: 'withdrawal',
    asset: assetSymbol as 'BTC' | 'LTC' | 'ETH' | 'USDT',
    networkCode: networkCode as 'BTC' | 'LTC' | 'ETH' | 'ERC20' | 'BEP20' | 'BSC' | 'TRC20' | 'TRON',
    address: validDestination,
    amountUsd: usdEquivalent,
    amountNative: strictAmount.decimal,
    userId: user.id,
  });
  // Persist every withdrawal screening decision before any balance reservation.
  // If the audit store is unavailable, the withdrawal request fails closed.
  const { error: kytAuditError } = await supabaseAdmin
    .from('onchain_kyt_screenings')
    .insert({
      operation_type: 'withdrawal',
      operation_id: null,
      user_id: user.id,
      direction: 'withdrawal',
      network_code: networkCode,
      asset_code: assetSymbol,
      counterparty_addresses: [validDestination],
      tx_hash: null,
      provider_name: kytResult.providerName,
      decision: kytResult.decision,
      canonical_outcome: kytResult.outcome ?? null,
      policy_version: kytResult.policyVersion ?? null,
      provider_contract_version: kytResult.providerContractVersion ?? null,
      raw_response_sha256: kytResult.rawResponseSha256 ?? null,
      warnings: kytResult.warnings ?? [],
      partial_evidence: kytResult.partialEvidence ?? false,
      deprecated_endpoint_detected: kytResult.deprecatedEndpointDetected ?? false,
      participant_addresses: kytResult.participantAddresses ?? [validDestination],
      expires_at: kytResult.expiresAtIso ?? null,
      risk_score: kytResult.riskScore,
      reason_codes: kytResult.reasonCodes,
      screening_reference: kytResult.screeningId,
      evaluated_at: kytResult.evaluatedAtIso,
    });

  if (kytAuditError) {
    return {
      success: false,
      status: 'WITHDRAWAL_KYT_AUDIT_UNAVAILABLE',
      error: 'The compliance screening result could not be recorded. No withdrawal funds were reserved.',
      message: 'Risk screening audit unavailable.',
      statusCode: 503,
    };
  }
  if (kytResult.decision === 'REJECTED') {
    return {
      success: false,
      status: 'WITHDRAWAL_KYT_REJECTED',
      error: 'Withdrawal rejected by automated sanctions and risk screening policy.',
      message: 'Destination failed compliance screening.',
      statusCode: 403,
    };
  }
  if (kytResult.decision !== 'APPROVED') {
    return {
      success: false,
      status: kytResult.decision === 'MANUAL_REVIEW' ? 'WITHDRAWAL_KYT_MANUAL_REVIEW' : 'WITHDRAWAL_KYT_UNAVAILABLE',
      error: kytResult.decision === 'MANUAL_REVIEW'
        ? 'Withdrawal requires manual compliance review before funds can be dispatched.'
        : 'On-chain risk screening is currently unavailable. No funds were reserved.',
      message: kytResult.decision === 'MANUAL_REVIEW'
        ? 'Compliance manual review required.'
        : 'Risk screening unavailable.',
      statusCode: kytResult.decision === 'MANUAL_REVIEW' ? 403 : 503,
    };
  }

  // Per-withdrawal and rolling 24-hour limits are authoritative in
  // public.request_withdrawal, under the profile lock and before reservation.

  // 8. Every request uses the idempotent reservation RPC. Never fall back to
  // request_withdrawal directly, because that would bypass duplicate protection.
  const { data: rpcResult, error: rpcError } = await supabaseAdmin.rpc('request_withdrawal_idempotent', {
    p_user_id: user.id,
    p_network: networkCode,
    p_to_address: validDestination,
    p_amount: strictAmount.decimal,
    p_fee: feeInfo.feeCryptoText,
    p_asset: assetSymbol,
    p_usd_equivalent: usdEquivalentText,
    p_idempotency_key: input.idempotencyKey,
  });

  if (rpcError) {
    const rpcMessage = String(rpcError.message || '');
    const keyConflict =
      rpcError.code === '23505' &&
      rpcMessage.includes('Idempotency key was used for different withdrawal details');
    const approvalPending =
      rpcError.code === '55P03' &&
      rpcMessage.includes('awaiting administrator approval');
    const requestInProgress =
      rpcError.code === '55P03' &&
      !approvalPending;
    const hardLimitExceeded =
      rpcError.code === '22023' &&
      rpcMessage.includes('Maximum single withdrawal limit exceeded');
    const dailyLimitExceeded =
      rpcError.code === '22023' &&
      rpcMessage.includes('Rolling 24-hour withdrawal limit exceeded');
    const accountForbidden = rpcError.code === '42501';
    const unavailableControl =
      rpcError.code === 'P0001' &&
      /control|pause|governance/i.test(rpcMessage);
    const missingBalance = rpcError.code === 'P0002';

    const status = keyConflict
      ? 'IDEMPOTENCY_KEY_CONFLICT'
      : approvalPending
        ? 'WITHDRAWAL_APPROVAL_PENDING'
        : requestInProgress
          ? 'WITHDRAWAL_ALREADY_PROCESSING'
          : hardLimitExceeded
            ? 'MAXIMUM_WITHDRAWAL_LIMIT_EXCEEDED'
            : dailyLimitExceeded
              ? 'DAILY_WITHDRAWAL_LIMIT_EXCEEDED'
              : accountForbidden
                ? 'ACCOUNT_RESTRICTED'
                : unavailableControl
                  ? 'WITHDRAWAL_CONTROLS_UNAVAILABLE'
                  : missingBalance
                    ? 'INSUFFICIENT_BALANCE'
                    : 'RESERVATION_FAILED';

    const message = keyConflict
      ? 'This idempotency key was already used for different withdrawal details. Use a new key only for a new withdrawal.'
      : approvalPending
        ? 'Your previous withdrawal is awaiting administrator approval. You cannot create another withdrawal until it is approved or rejected.'
        : requestInProgress
          ? 'A request with this idempotency key is already being processed. Check withdrawal history before retrying.'
          : hardLimitExceeded
            ? 'The maximum single-withdrawal limit was exceeded.'
            : dailyLimitExceeded
              ? 'The rolling 24-hour withdrawal limit was exceeded.'
              : accountForbidden
                ? 'Your account is not eligible to withdraw funds.'
                : unavailableControl
                  ? 'Withdrawals are temporarily unavailable because platform security controls could not be verified.'
                  : missingBalance
                    ? 'The requested asset balance is unavailable or not provisioned.'
                    : 'Withdrawal could not be confirmed. Check your withdrawal history before retrying.';

    return {
      success: false,
      status,
      error: message,
      message,
      statusCode: keyConflict || requestInProgress ? 409
        : approvalPending || accountForbidden ? 403
        : hardLimitExceeded || dailyLimitExceeded ? 400
        : missingBalance ? 409
        : 503,
    };
  }

  const withdrawalId = rpcResult?.withdrawal_id;
  const returnedStatus = rpcResult?.status;
  const committedAmount = Number(rpcResult?.amount);
  const committedFee = Number(rpcResult?.network_fee);
  const committedTotal = Number(rpcResult?.total_debited);
  if (
    rpcResult?.success !== true ||
    typeof withdrawalId !== 'string' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(withdrawalId) ||
    typeof returnedStatus !== 'string' ||
    !Number.isFinite(committedAmount) || committedAmount <= 0 ||
    !Number.isFinite(committedFee) || committedFee < 0 ||
    !Number.isFinite(committedTotal) || committedTotal <= 0 ||
    Math.abs(committedTotal - (committedAmount + committedFee)) > 1e-8
  ) {
    return {
      success: false,
      status: 'RESERVATION_UNCONFIRMED',
      error: 'Withdrawal could not be confirmed. Check your withdrawal history before retrying.',
      message: 'Withdrawal reservation response could not be verified.',
      statusCode: 503,
    };
  }

  // Activity Notification is emitted only for the first successful reservation.
  if (rpcResult.idempotent_replay !== true) {
    try {
      await supabaseAdmin.from('notifications').insert({
        user_id: user.id,
        title: returnedStatus === 'PENDING_APPROVAL' ? 'Withdrawal Awaiting Approval' : 'Withdrawal Pending',
        message: `Withdrawal of ${committedAmount} ${assetSymbol} has been received and is ${returnedStatus === 'PENDING_APPROVAL' ? 'awaiting administrator approval' : 'pending processing'}.`,
        type: 'withdrawal',
        is_read: false,
        metadata: { link: '/wallets' },
        created_at: new Date().toISOString(),
      });
    } catch (notificationError) {
      console.warn('[Withdrawal] Notification insert failed after committed reservation:', notificationError);
    }
  }

  return {
    success: true,
    withdrawalId,
    status: returnedStatus,
    asset: assetSymbol,
    network: networkCode,
    destinationAddress: validDestination,
    amountRequested: committedAmount,
    networkFee: committedFee,
    totalDebited: committedTotal,
    message: returnedStatus === 'PENDING_APPROVAL' ? 'Withdrawal is awaiting administrator approval.' : 'Withdrawal Pending',
    statusCode: 200,
  };
}
