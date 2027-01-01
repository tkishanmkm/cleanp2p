import { getSupabaseAdminClient } from "@/lib/supabase/server";
import { safeErrorLabel } from "@/lib/security/safe-log";

type AtomicBulkAdAction = 'PAUSE' | 'RESUME' | 'DELETE';

type AtomicBulkAdResult = {
  success: boolean;
  affectedCount: number;
  skippedCount: number;
  partialFailure: boolean;
  failedStage?: string;
  error?: string;
};

function readAtomicCount(value: unknown): number | null {
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

/**
 * All bulk advertisement changes, their global-pause marker and audit record
 * are committed by one trusted database transaction. A failure rolls the full
 * operation back; the application never performs split-table fallback writes.
 */
async function runAtomicBulkAdAction(
  adminId: string,
  adminEmail: string,
  action: AtomicBulkAdAction
): Promise<AtomicBulkAdResult> {
  try {
    if (!adminId || !adminEmail.trim()) {
      return {
        success: false,
        affectedCount: 0,
        skippedCount: 0,
        partialFailure: false,
        failedStage: 'validate_admin_identity',
        error: 'A verified administrator identity is required for bulk advertisement controls.',
      };
    }

    const supabase = getSupabaseAdminClient();
    const { data, error } = await supabase.rpc('admin_bulk_ads_action_atomic', {
      p_admin_id: adminId,
      p_admin_email: adminEmail,
      p_action: action,
    });

    if (error) {
      console.error('[runAtomicBulkAdAction] Database transaction rejected:', {
        action,
        code: error.code || 'unknown',
      });
      return {
        success: false,
        affectedCount: 0,
        skippedCount: 0,
        partialFailure: false,
        failedStage: 'atomic_database_transaction',
        error: 'The atomic advertisement operation could not be confirmed. Reconcile current ad states before retrying.',
      };
    }

    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      return {
        success: false,
        affectedCount: 0,
        skippedCount: 0,
        partialFailure: false,
        failedStage: 'validate_atomic_response',
        error: 'The database returned an invalid bulk advertisement operation response.',
      };
    }

    const result = data as Record<string, unknown>;
    const affectedCount = readAtomicCount(result.affected_count);
    const skippedCount = readAtomicCount(result.skipped_count ?? 0);
    if (
      result.success !== true ||
      result.action !== action ||
      affectedCount === null ||
      skippedCount === null
    ) {
      return {
        success: false,
        affectedCount: 0,
        skippedCount: 0,
        partialFailure: false,
        failedStage: 'validate_atomic_response',
        error: 'The database returned an incomplete or mismatched bulk advertisement operation result.',
      };
    }

    return {
      success: true,
      affectedCount,
      skippedCount,
      partialFailure: false,
    };
  } catch (err: unknown) {
    console.error('[runAtomicBulkAdAction] Atomic operation failed.', { errorCode: safeErrorLabel(err) });
    return {
      success: false,
      affectedCount: 0,
      skippedCount: 0,
      partialFailure: false,
      failedStage: 'atomic_database_transaction',
      error: 'The atomic advertisement operation could not be completed. Reconcile current ad states before retrying.',
    };
  }
}

export async function pauseAllAds(adminId: string, adminEmail: string): Promise<{
  success: boolean;
  affectedCount: number;
  partialFailure?: boolean;
  failedStage?: string;
  error?: string;
}> {
  const result = await runAtomicBulkAdAction(adminId, adminEmail, 'PAUSE');
  return result;
}

export async function resumeAllAds(adminId: string, adminEmail: string): Promise<{
  success: boolean;
  affectedCount: number;
  skippedCount: number;
  partialFailure?: boolean;
  failedStage?: string;
  error?: string;
}> {
  const result = await runAtomicBulkAdAction(adminId, adminEmail, 'RESUME');
  return result;
}

export async function deleteAllAds(adminId: string, adminEmail: string): Promise<{
  success: boolean;
  affectedCount: number;
  partialFailure?: boolean;
  failedStage?: string;
  error?: string;
}> {
  const result = await runAtomicBulkAdAction(adminId, adminEmail, 'DELETE');
  return result;
}

export async function banAllUsers(
  adminId: string,
  adminEmail: string,
  reason?: string
): Promise<{
  success: boolean;
  affectedCount: number;
  skippedCount?: number;
  conflictCount?: number;
  runId?: string;
  error?: string;
}> {
  try {
    const supabase = getSupabaseAdminClient();

    const { data: rpcData, error: rpcErr } = await supabase.rpc("execute_bulk_ban_atomic", {
      p_admin_id: adminId,
      p_admin_email: adminEmail,
      p_reason: reason || "Global administrator administrative ban",
    });

    if (rpcErr) {
      console.error("[banAllUsers] RPC failed.", { errorCode: safeErrorLabel(rpcErr) });
      return { success: false, affectedCount: 0, error: "Bulk ban operation could not be confirmed. Reconcile account states before retrying." };
    }

    if (!rpcData || !rpcData.success) {
      return {
        success: false,
        affectedCount: 0,
        error: "Bulk ban operation was not confirmed. Reconcile account states before retrying.",
      };
    }

    return {
      success: true,
      affectedCount: rpcData.affected_count || 0,
      skippedCount: rpcData.skipped_count || 0,
      conflictCount: rpcData.conflict_count || 0,
      runId: rpcData.operation_run_id || rpcData.run_id,
    };
  } catch (err: unknown) {
    console.error("[banAllUsers] Operation failed.", { errorCode: safeErrorLabel(err) });
    return { success: false, affectedCount: 0, error: "Bulk ban operation could not be completed. Reconcile account states before retrying." };
  }
}

export async function unbanAllUsers(adminId: string, adminEmail: string): Promise<{
  success: boolean;
  affectedCount: number;
  conflictCount?: number;
  error?: string;
}> {
  try {
    const supabase = getSupabaseAdminClient();

    const { data: rpcData, error: rpcErr } = await supabase.rpc("execute_bulk_unban_atomic", {
      p_admin_id: adminId,
      p_admin_email: adminEmail,
    });

    if (rpcErr) {
      console.error("[unbanAllUsers] RPC failed.", { errorCode: safeErrorLabel(rpcErr) });
      return { success: false, affectedCount: 0, error: "Bulk unban operation could not be confirmed. Reconcile account states before retrying." };
    }

    if (!rpcData || !rpcData.success) {
      return {
        success: false,
        affectedCount: 0,
        error: "Bulk unban operation was not confirmed. Reconcile account states before retrying.",
      };
    }

    return {
      success: true,
      affectedCount: rpcData.restored_count || 0,
      conflictCount: rpcData.conflict_count || 0,
    };
  } catch (err: unknown) {
    console.error("[unbanAllUsers] Operation failed.", { errorCode: safeErrorLabel(err) });
    return { success: false, affectedCount: 0, error: "Bulk unban operation could not be completed. Reconcile account states before retrying." };
  }
}

export async function restrictAllUsers(
  adminId: string,
  adminEmail: string,
  reason?: string
): Promise<{
  success: boolean;
  affectedCount: number;
  skippedCount?: number;
  conflictCount?: number;
  runId?: string;
  error?: string;
}> {
  try {
    const supabase = getSupabaseAdminClient();

    const { data: rpcData, error: rpcErr } = await supabase.rpc("execute_bulk_restrict_atomic", {
      p_admin_id: adminId,
      p_admin_email: adminEmail,
      p_reason: reason || "Global administrator restriction",
    });

    if (rpcErr) {
      console.error("[restrictAllUsers] RPC failed.", { errorCode: safeErrorLabel(rpcErr) });
      return { success: false, affectedCount: 0, error: "Bulk restriction operation could not be confirmed. Reconcile account states before retrying." };
    }

    if (!rpcData || !rpcData.success) {
      return {
        success: false,
        affectedCount: 0,
        error: "Bulk restriction operation was not confirmed. Reconcile account states before retrying.",
      };
    }

    return {
      success: true,
      affectedCount: rpcData.affected_count || 0,
      skippedCount: rpcData.skipped_count || 0,
      conflictCount: rpcData.conflict_count || 0,
      runId: rpcData.operation_run_id || rpcData.run_id,
    };
  } catch (err: unknown) {
    console.error("[restrictAllUsers] Operation failed.", { errorCode: safeErrorLabel(err) });
    return { success: false, affectedCount: 0, error: "Bulk restriction operation could not be completed. Reconcile account states before retrying." };
  }
}

export async function unrestrictAllUsers(adminId: string, adminEmail: string): Promise<{
  success: boolean;
  affectedCount: number;
  conflictCount?: number;
  error?: string;
}> {
  try {
    const supabase = getSupabaseAdminClient();

    const { data: rpcData, error: rpcErr } = await supabase.rpc("execute_bulk_unrestrict_atomic", {
      p_admin_id: adminId,
      p_admin_email: adminEmail,
    });

    if (rpcErr) {
      console.error("[unrestrictAllUsers] RPC failed.", { errorCode: safeErrorLabel(rpcErr) });
      return { success: false, affectedCount: 0, error: "Bulk unrestriction operation could not be confirmed. Reconcile account states before retrying." };
    }

    if (!rpcData || !rpcData.success) {
      return {
        success: false,
        affectedCount: 0,
        error: "Bulk unrestriction operation was not confirmed. Reconcile account states before retrying.",
      };
    }

    return {
      success: true,
      affectedCount: rpcData.restored_count || 0,
      conflictCount: rpcData.conflict_count || 0,
    };
  } catch (err: unknown) {
    console.error("[unrestrictAllUsers] Operation failed.", { errorCode: safeErrorLabel(err) });
    return { success: false, affectedCount: 0, error: "Bulk unrestriction operation could not be completed. Reconcile account states before retrying." };
  }
}

export async function adminUnblockUserBlock(
  blockId: string | null,
  blockerId: string | null,
  blockedId: string | null,
  adminId: string
): Promise<{ success: boolean; error?: string; deletedCount?: number }> {
  try {
    if (!adminId || (!blockId && (!blockerId || !blockedId))) {
      return {
        success: false,
        error: "A verified administrator and a block ID or blocker/blocked pair are required.",
      };
    }

    const supabase = getSupabaseAdminClient();
    const { data, error } = await supabase.rpc("admin_unblock_user_block_atomic", {
      p_block_id: blockId || null,
      p_blocker_id: blockerId || null,
      p_blocked_id: blockedId || null,
      p_admin_id: adminId,
    });

    if (error) {
      console.error("[adminUnblockUserBlock] Atomic RPC failed:", { code: error.code || "unknown" });
      return { success: false, error: "The unblock action and audit record could not be committed." };
    }

    if (!data || typeof data !== "object" || Array.isArray(data) ||
        data.success !== true || data.audit_logged !== true ||
        !Number.isSafeInteger(data.deleted_count) || data.deleted_count < 0) {
      return { success: false, error: "The database did not confirm an audited unblock action." };
    }

    return { success: true, deletedCount: data.deleted_count };
  } catch (err: unknown) {
    console.error("[adminUnblockUserBlock] Atomic operation failed.", { errorCode: safeErrorLabel(err) });
    return { success: false, error: "The unblock action could not be committed." };
  }
}
