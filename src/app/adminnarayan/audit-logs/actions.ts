"use server";

import { createAdminClient } from "@/lib/supabase/admin";
import { verifyServerAdmin } from "@/lib/server-admin-auth";
import { sanitizeCsvCell } from "@/lib/security/safe-url";

export async function exportAuditLogsAction(format: "csv" | "json") {
  const auth = await verifyServerAdmin();
  if (!auth.authorized || !auth.adminId || auth.supportAdmin === true) {
    return { success: false, error: "Unauthorized: Full administrator permissions required to export audit logs." };
  }
  if (format !== "csv" && format !== "json") {
    return { success: false, error: "Unsupported audit export format." };
  }

  // Fetch full log history
  const adminSupabase = createAdminClient();
  const { data: logs, error } = await adminSupabase
    .from("admin_audit_logs")
    .select(`
      id,
      created_at,
      action,
      target_id,
      details,
      admin:profiles!admin_id(full_name)
    `)
    .order("created_at", { ascending: false });

  if (error || !logs) {
    console.error("[Admin Audit Export] Failed to query audit logs:", error?.code || "unknown");
    return { success: false, error: "Unable to export audit logs right now." };
  }

  if (format === "json") {
    const jsonString = JSON.stringify(logs, null, 2);
    return {
      success: true,
      data: jsonString,
      filename: `admin_audit_logs_${new Date().toISOString().split("T")[0]}.json`,
      contentType: "application/json",
    };
  }

  // Generate CSV format with spreadsheet formula injection neutralization
  const headers = ["ID", "Timestamp", "Admin Name", "Action", "Target ID", "Details"];
  const csvRows = logs.map((log) => {
    const adminName = (log.admin as any)?.full_name || "Unknown";
    return [
      sanitizeCsvCell(log.id),
      sanitizeCsvCell(log.created_at),
      sanitizeCsvCell(adminName),
      sanitizeCsvCell(log.action),
      sanitizeCsvCell(log.target_id || ""),
      sanitizeCsvCell(log.details || {}),
    ].join(",");
  });

  const csvString = [headers.join(","), ...csvRows].join("\n");

  return {
    success: true,
    data: csvString,
    filename: `admin_audit_logs_${new Date().toISOString().split("T")[0]}.csv`,
    contentType: "text/csv",
  };
}
