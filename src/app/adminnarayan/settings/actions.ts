"use server";

import { createAdminClient } from "@/lib/supabase/admin";
import { verifyServerAdmin } from "@/lib/server-admin-auth";
import { revalidatePath } from "next/cache";

function readFormNumber(formData: FormData, key: string): number {
  const raw = formData.get(key);
  if (typeof raw !== "string" || raw.trim() === "") return Number.NaN;
  return Number(raw);
}

export async function updateAppSettingsAction(formData: FormData) {
  const auth = await verifyServerAdmin();
  if (!auth.authorized || !auth.adminId || auth.supportAdmin === true || auth.supportReadOnly === true) {
    return { success: false, error: "Unauthorized: Full administrator privileges required." };
  }

  const platformFeePercentage = readFormNumber(formData, "platform_fee_percent");
  const escrowFeePercentage = readFormNumber(formData, "escrow_fee_percent");
  const minTradeAmount = readFormNumber(formData, "min_trade_amount");

  if (!Number.isFinite(platformFeePercentage) || platformFeePercentage < 0 || platformFeePercentage > 10) {
    return { success: false, error: "Internal transfer fee must be between 0% and 10%." };
  }
  if (!Number.isFinite(escrowFeePercentage) || escrowFeePercentage < 0 || escrowFeePercentage > 10) {
    return { success: false, error: "Escrow fee must be between 0% and 10%." };
  }
  if (!Number.isFinite(minTradeAmount) || minTradeAmount <= 0 || minTradeAmount > 1000000) {
    return { success: false, error: "Minimum trade amount must be greater than zero and no more than 1,000,000." };
  }

  const adminSupabase = createAdminClient();
  const { data, error } = await adminSupabase.rpc("admin_update_app_settings_atomic", {
    p_admin_id: auth.adminId,
    p_platform_fee_percent: platformFeePercentage,
    p_escrow_fee_percent: escrowFeePercentage,
    p_min_trade_amount: minTradeAmount,
  });

  if (error || !data || typeof data !== "object" ||
      data.success !== true || data.audit_logged !== true) {
    console.error("[updateAppSettingsAction] Atomic settings/audit RPC failed:", error?.code || "invalid_rpc_response");
    return { success: false, error: "Marketplace fee settings could not be updated and audited. No changes were committed." };
  }

  revalidatePath("/adminnarayan/settings");
  revalidatePath("/buy");
  revalidatePath("/sell");
  return { success: true };
}

export async function updateWithdrawalGovernanceAction(formData: FormData) {
  const auth = await verifyServerAdmin();
  if (!auth.authorized || !auth.adminId || auth.supportAdmin === true || auth.supportReadOnly === true) {
    return { success: false, error: "Unauthorized: Full administrator privileges required." };
  }

  const maxSingleUsd = readFormNumber(formData, "max_single_withdrawal_usd");
  const approvalThresholdUsd = readFormNumber(formData, "withdrawal_approval_threshold_usd");
  const dailyLimitUsd = readFormNumber(formData, "daily_withdrawal_limit_usd");
  const passwordHoldHours = readFormNumber(formData, "password_change_withdrawal_hold_hours");
  const withdrawalFeeMultiplier = readFormNumber(formData, "withdrawal_fee_multiplier");

  if (!Number.isFinite(maxSingleUsd) || maxSingleUsd <= 0) {
    return { success: false, error: "Maximum single withdrawal must be a positive number." };
  }
  if (!Number.isFinite(approvalThresholdUsd) || approvalThresholdUsd <= 0) {
    return { success: false, error: "Approval threshold must be a positive number." };
  }
  if (!Number.isFinite(dailyLimitUsd) || dailyLimitUsd <= 0) {
    return { success: false, error: "Daily withdrawal limit must be a positive number." };
  }
  if (!Number.isFinite(passwordHoldHours) || passwordHoldHours < 0 || passwordHoldHours > 168) {
    return { success: false, error: "Password change hold must be between 0 and 168 hours." };
  }
  if (!Number.isFinite(withdrawalFeeMultiplier) || withdrawalFeeMultiplier < 1 || withdrawalFeeMultiplier > 10) {
    return { success: false, error: "Withdrawal gas fee multiplier must be between 1x and 10x." };
  }

  if (approvalThresholdUsd > maxSingleUsd) {
    return {
      success: false,
      error: "Approval threshold ($" + approvalThresholdUsd + ") cannot exceed maximum single withdrawal ($" + maxSingleUsd + ").",
    };
  }
  if (dailyLimitUsd < maxSingleUsd) {
    return {
      success: false,
      error: "Daily withdrawal limit ($" + dailyLimitUsd + ") cannot be less than maximum single withdrawal ($" + maxSingleUsd + ").",
    };
  }

  const adminSupabase = createAdminClient();
  const { data, error } = await adminSupabase.rpc("admin_update_withdrawal_governance_atomic", {
    p_admin_id: auth.adminId,
    p_max_single_withdrawal_usd: maxSingleUsd,
    p_approval_threshold_usd: approvalThresholdUsd,
    p_daily_withdrawal_limit_usd: dailyLimitUsd,
    p_password_change_withdrawal_hold_hours: passwordHoldHours,
    p_withdrawal_fee_multiplier: withdrawalFeeMultiplier,
  });

  if (error || !data || typeof data !== "object" ||
      data.success !== true || data.audit_logged !== true) {
    console.error("[updateWithdrawalGovernanceAction] Atomic settings/audit RPC failed:", error?.code || "invalid_rpc_response");
    return { success: false, error: "Withdrawal governance settings could not be updated and audited. No changes were committed." };
  }

  revalidatePath("/adminnarayan/settings");
  return { success: true };
}
