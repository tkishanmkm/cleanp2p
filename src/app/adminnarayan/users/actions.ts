"use server";

import { createAdminClient } from "@/lib/supabase/admin";
import { verifyServerAdmin } from "@/lib/server-admin-auth";
import { revalidatePath } from "next/cache";

export async function updateUserRoleAction(userId: string, newRole: "user" | "admin") {
  const auth = await verifyServerAdmin();
  if (!auth.authorized || !auth.adminId || auth.supportAdmin === true || auth.supportReadOnly === true) {
    return { success: false, error: "Unauthorized: Full administrator privileges required." };
  }

  const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  if (typeof userId !== "string" || !uuidPattern.test(userId)) {
    return { success: false, error: "A valid target user ID is required." };
  }
  if (userId === auth.adminId) {
    return { success: false, error: "Forbidden: Administrators cannot modify their own role." };
  }
  if (newRole !== "user" && newRole !== "admin") {
    return { success: false, error: "Invalid target role." };
  }

  const adminSupabase = createAdminClient();
  const { data, error } = await adminSupabase.rpc("admin_update_user_role_authorized", {
p_admin_id: auth.adminId,
p_admin_email: auth.adminEmail ?? null,
p_target_user_id: userId,
p_new_role: newRole,
});

  if (error || !data || typeof data !== "object" || data.success !== true ||
      data.target_user_id !== userId || data.role !== newRole) {
    console.error("[updateUserRoleAction] Actor-bound role RPC failed:", error?.code || "invalid_rpc_response");
    return { success: false, error: "The role change and audit record could not be confirmed." };
  }

  revalidatePath("/adminnarayan/users");
  revalidatePath("/adminnarayan/dashboard");
  return { success: true };
}

export async function toggleUserSuspensionAction(userId: string, currentSuspendedStatus: boolean) {
  const auth = await verifyServerAdmin();
  if (!auth.authorized || !auth.adminId || auth.supportAdmin === true || auth.supportReadOnly === true) {
    return { success: false, error: "Unauthorized: Full administrator privileges required." };
  }
  const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  if (typeof userId !== "string" || !uuidPattern.test(userId) || typeof currentSuspendedStatus !== "boolean") {
    return { success: false, error: "A valid target user ID and suspension state are required." };
  }

  // Block self-suspension
  if (userId === auth.adminId) {
    return { success: false, error: "Forbidden: Administrators cannot suspend their own account." };
  }

  const newStatus = !currentSuspendedStatus ? "suspended" : "active";
  const adminSupabase = createAdminClient();
  const { data, error } = await adminSupabase.rpc("admin_update_user_status_secure", {
    p_admin_id: auth.adminId,
    p_target_user_id: userId,
    p_status: newStatus,
    p_ban_reason: null,
    p_ban_policy: null,
  });

  if (error || !data || typeof data !== "object" || data.success !== true ||
      data.target_user_id !== userId || data.status !== newStatus) {
    console.error("[toggleUserSuspensionAction] Actor-bound status RPC failed:", error?.code || "invalid_rpc_response");
    return { success: false, error: "The suspension change and audit record could not be confirmed." };
  }

  revalidatePath("/adminnarayan/users");
  revalidatePath("/adminnarayan/dashboard");
  return { success: true };
}

export async function toggleUserBanStatus(
  userId: string,
  isBanned: boolean,
  banReason?: string,
  banPolicy?: "immediate" | "three_months" | "permanent_freeze"
) {
  const auth = await verifyServerAdmin();
  if (!auth.authorized || !auth.adminId || auth.supportAdmin === true || auth.supportReadOnly === true) {
    throw new Error("Unauthorized: Full administrator privileges required.");
  }

  const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  if (typeof userId !== "string" || !uuidPattern.test(userId)) {
    throw new Error("A valid target user ID is required.");
  }
  if (userId === auth.adminId) {
    throw new Error("Forbidden: Administrators cannot ban their own account.");
  }

  const cleanReason = (banReason || "").trim();
  if (isBanned && (cleanReason.length < 3 || cleanReason.length > 500 || !banPolicy)) {
    throw new Error("A ban reason and explicit withdrawal policy are required.");
  }

  const adminSupabase = createAdminClient();
  const newStatus = isBanned ? "banned" : "active";
  const { data, error } = await adminSupabase.rpc("admin_update_user_status_secure", {
    p_admin_id: auth.adminId,
    p_target_user_id: userId,
    p_status: newStatus,
    p_ban_reason: isBanned ? cleanReason : null,
    p_ban_policy: isBanned ? banPolicy : null,
  });

  if (error || !data || typeof data !== "object" || data.success !== true ||
      data.target_user_id !== userId || data.status !== newStatus) {
    console.error("[toggleUserBanStatus] Actor-bound status RPC failed:", error?.code || "invalid_rpc_response");
    throw new Error("The ban-status change and audit record could not be confirmed.");
  }

  revalidatePath("/adminnarayan/users");
  revalidatePath("/adminnarayan/dashboard");
}

export async function freezeUserAction(targetUserId: string, reason: string) {
  const auth = await verifyServerAdmin();
  if (!auth.authorized || !auth.adminId) {
    return { success: false, error: "Unauthorized: Administrator privileges required." };
  }
  if (auth.supportAdmin === true) {
    return { success: false, error: "Support administrators cannot perform this account-administration action." };
  }

  if (targetUserId === auth.adminId) {
    return { success: false, error: "Forbidden: Administrators cannot apply an emergency freeze to their own account." };
  }

  const cleanReason = (reason || "").trim();
  if (cleanReason.length < 3) {
    return { success: false, error: "Reason required: An explicit reason must be provided for an emergency freeze." };
  }

  // The server gate has verified the current administrator and signed 2FA session.
  const adminSupabase = createAdminClient();

  try {
    const { data: rpcData, error: rpcErr } = await adminSupabase.rpc("admin_freeze_user_authorized", {
      p_target_user_id: targetUserId,
      p_reason: cleanReason,
      p_actor_id: auth.adminId,
      p_actor_email: auth.adminEmail ?? null,
    });

    if (rpcErr) {
      return { success: false, error: rpcErr.message };
    }
    if (!rpcData || typeof rpcData !== "object" || rpcData.success !== true) {
      return { success: false, error: "Emergency freeze was not confirmed by the database." };
    }
  } catch (err: unknown) {
    return { success: false, error: err instanceof Error ? err.message : "Failed to apply emergency freeze." };
  }

  revalidatePath("/adminnarayan/users");
  revalidatePath(`/adminnarayan/users/${targetUserId}`);
  revalidatePath("/adminnarayan/dashboard");
  return { success: true };
}

export async function unfreezeUserAction(targetUserId: string, reason?: string) {
  const auth = await verifyServerAdmin();
  if (!auth.authorized || !auth.adminId) {
    return { success: false, error: "Unauthorized: Administrator privileges required." };
  }
  if (auth.supportAdmin === true) {
    return { success: false, error: "Support administrators cannot perform this account-administration action." };
  }

  const cleanReason = (reason || "").trim() || "Admin unfreeze";
  // The server gate has verified the current administrator and signed 2FA session.
  const adminSupabase = createAdminClient();

  try {
    const { data: rpcData, error: rpcErr } = await adminSupabase.rpc("admin_unfreeze_user_authorized", {
      p_target_user_id: targetUserId,
      p_reason: cleanReason,
      p_actor_id: auth.adminId,
      p_actor_email: auth.adminEmail ?? null,
    });

    if (rpcErr) {
      return { success: false, error: rpcErr.message };
    }
    if (!rpcData || typeof rpcData !== "object" || rpcData.success !== true) {
      return { success: false, error: "Emergency unfreeze was not confirmed by the database." };
    }
  } catch (err: unknown) {
    return { success: false, error: err instanceof Error ? err.message : "Failed to lift emergency freeze." };
  }

  revalidatePath("/adminnarayan/users");
  revalidatePath(`/adminnarayan/users/${targetUserId}`);
  revalidatePath("/adminnarayan/dashboard");
  return { success: true };
}


