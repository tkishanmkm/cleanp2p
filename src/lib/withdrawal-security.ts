import { safeErrorLabel } from '@/lib/security/safe-log';
import { getSupabaseAdminClient } from '@/lib/supabase/server';

export interface PasswordHoldCheckResult {
  isHeld: boolean;
  isAvailable: boolean;
  remainingHours?: number;
  holdHours: number;
}

export interface WithdrawalGovernanceSettings {
  maxSingleUsd: number;
  dailyLimitUsd: number;
  approvalThresholdUsd: number;
  passwordHoldHours: number;
  withdrawalsEnabled: boolean;
  globalKillSwitch: boolean;
}

/**
 * Checks whether a user has an active withdrawal currently awaiting administrator approval.
 * Queries public.withdrawals for status IN ('PENDING_APPROVAL', 'pending_approval').
 */
export async function hasPendingWithdrawalApproval(userId: string): Promise<boolean> {
  if (!userId) throw new Error('Pending withdrawal approval state is unavailable.');

  try {
    const supabaseAdmin = getSupabaseAdminClient();
    const { data, error } = await supabaseAdmin
      .from('withdrawals')
      .select('id')
      .eq('user_id', userId)
      .in('status', ['PENDING_APPROVAL', 'pending_approval'])
      .limit(1)
      .maybeSingle();

    if (error) {
      console.warn('[WithdrawalSecurity] Error checking pending withdrawal approval.', { errorCode: safeErrorLabel(error) });
      // Fail-safe: query onchain_withdrawals
      const { data: onchainData, error: onchainError } = await supabaseAdmin
        .from('onchain_withdrawals')
        .select('id')
        .eq('user_id', userId)
        .in('status', ['PENDING_APPROVAL', 'pending_approval'])
        .limit(1)
        .maybeSingle();

      if (onchainError) throw new Error('Pending withdrawal approval state is unavailable.');
      return Boolean(onchainData?.id);
    }

    return Boolean(data?.id);
  } catch (err) {
    console.error('[WithdrawalSecurity] Unable to verify pending withdrawal approval state.');
    throw err instanceof Error ? err : new Error('Pending withdrawal approval state is unavailable.');
  }
}

/**
 * Checks whether a user is currently under a temporary withdrawal security hold following a recent password change.
 * Defaults to a 24-hour security cooling-off window.
 */
export async function checkPasswordChangeHold(userId: string): Promise<PasswordHoldCheckResult> {
  const defaultHoldHours = 24.0;
  if (!userId) return { isHeld: false, isAvailable: false, holdHours: defaultHoldHours };

  try {
    const supabaseAdmin = getSupabaseAdminClient();

    // Both the user's password timestamp and the singleton policy must be
    // readable. A schema/query failure must never be interpreted as "no hold".
    const [profileRes, settingsRes] = await Promise.all([
      supabaseAdmin
        .from('profiles')
        .select('password_changed_at')
        .eq('id', userId)
        .maybeSingle(),
      supabaseAdmin
        .from('platform_settings')
        .select('password_change_withdrawal_hold_hours')
        .eq('id', 1)
        .maybeSingle(),
    ]);

    if (profileRes.error || !profileRes.data || settingsRes.error || !settingsRes.data) {
      return { isHeld: false, isAvailable: false, holdHours: defaultHoldHours };
    }

    const rawHoldHours = settingsRes.data.password_change_withdrawal_hold_hours;
    const holdHours = rawHoldHours === null || rawHoldHours === undefined
      ? defaultHoldHours
      : Number(rawHoldHours);
    if (!Number.isFinite(holdHours) || holdHours < 1 || holdHours > 168) {
      return { isHeld: false, isAvailable: false, holdHours: defaultHoldHours };
    }

    const passwordChangedAt = profileRes.data.password_changed_at;
    if (passwordChangedAt === null || passwordChangedAt === undefined || passwordChangedAt === '') {
      return { isHeld: false, isAvailable: true, holdHours };
    }

    const changedTime = new Date(passwordChangedAt).getTime();
    if (!Number.isFinite(changedTime)) {
      return { isHeld: false, isAvailable: false, holdHours };
    }

    const holdExpiryTime = changedTime + holdHours * 60 * 60 * 1000;
    const now = Date.now();
    if (now < holdExpiryTime) {
      const remainingHours = Math.ceil((holdExpiryTime - now) / (60 * 60 * 1000));
      return {
        isHeld: true,
        isAvailable: true,
        remainingHours: Math.max(1, remainingHours),
        holdHours,
      };
    }

    return { isHeld: false, isAvailable: true, holdHours };
  } catch (err) {
    console.error('[WithdrawalSecurity] Password-change hold lookup failed.');
    return { isHeld: false, isAvailable: false, holdHours: defaultHoldHours };
  }
}

/**
 * Retrieves the current platform-wide withdrawal limits and governance thresholds.
 */
export async function getWithdrawalGovernanceSettings(): Promise<WithdrawalGovernanceSettings> {
  const defaults: WithdrawalGovernanceSettings = {
    maxSingleUsd: 4000.0,
    dailyLimitUsd: 10000.0,
    approvalThresholdUsd: 2000.0,
    passwordHoldHours: 24.0,
    // Fail closed when governance settings are missing or unavailable.
    withdrawalsEnabled: false,
    globalKillSwitch: true,
  };

  try {
    const supabaseAdmin = getSupabaseAdminClient();
    const { data, error } = await supabaseAdmin
      .from('platform_settings')
      .select('max_single_withdrawal_usd, daily_withdrawal_limit_usd, withdrawal_approval_threshold_usd, password_change_withdrawal_hold_hours, withdrawals_enabled, global_kill_switch_active')
      .eq('id', 1)
      .maybeSingle();

    if (error || !data) {
      return defaults;
    }

    return {
      maxSingleUsd: Number(data.max_single_withdrawal_usd || defaults.maxSingleUsd),
      dailyLimitUsd: Number(data.daily_withdrawal_limit_usd || defaults.dailyLimitUsd),
      approvalThresholdUsd: Number(data.withdrawal_approval_threshold_usd || defaults.approvalThresholdUsd),
      passwordHoldHours: Number(data.password_change_withdrawal_hold_hours || defaults.passwordHoldHours),
      withdrawalsEnabled: data.withdrawals_enabled === true,
      globalKillSwitch: data.global_kill_switch_active !== false,
    };
  } catch (err) {
    console.error('[WithdrawalSecurity] Governance settings lookup failed.');
    return defaults;
  }
}
