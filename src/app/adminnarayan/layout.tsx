import { ReactNode } from "react";
import { redirect } from "next/navigation";
import { verifyServerAdmin } from "@/lib/server-admin-auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { AdminShell } from "./admin-shell";

export const dynamic = "force-dynamic";
export const metadata = {
  robots: { index: false, follow: false, noarchive: true },
};

export default async function AdminLayout({ children }: { children: ReactNode }) {
  const auth = await verifyServerAdmin(undefined, { allowSupportReadOnly: true, allowUnenrolled2FA: true });
  if (!auth.authorized || !auth.user) {
    redirect("/login");
  }
  const user = auth.user;

  // Support operators never receive platform counters or privileged datasets.
  if (auth.supportAdmin === true || auth.supportReadOnly === true) {
    return (
      <AdminShell adminEmail={user.email} adminName="Support Admin" counts={{}}>
        {children}
      </AdminShell>
    );
  }

  // Fetch admin profile details & quick counters only after canonical server-side
  // role, account-state and signed administrator 2FA verification succeeds.
  const adminSupabase = createAdminClient();
  let adminName: string | undefined;
  const counts: { disputes?: number; deposits?: number; withdrawals?: number; tickets?: number } = {};

  try {
    const [profileRes, disputesRes, depositsRes, withdrawalsRes, ticketsRes] = await Promise.allSettled([
      user ? adminSupabase.from("profiles").select("full_name").eq("id", user.id).maybeSingle() : Promise.resolve({ data: null }),
      adminSupabase.from("disputes").select("*", { count: "exact", head: true }).eq("status", "open"),
      adminSupabase.from("deposits").select("*", { count: "exact", head: true }).eq("status", "awaiting_confirmation"),
      adminSupabase.from("withdrawals").select("*", { count: "exact", head: true }).eq("status", "pending"),
      adminSupabase.from("support_tickets").select("*", { count: "exact", head: true }).eq("status", "Open"),
    ]);

    if (profileRes.status === "fulfilled" && profileRes.value?.data) {
      adminName = profileRes.value.data.full_name;
    }

    if (disputesRes.status === "fulfilled") counts.disputes = disputesRes.value.count ?? 0;
    if (depositsRes.status === "fulfilled") counts.deposits = depositsRes.value.count ?? 0;
    if (withdrawalsRes.status === "fulfilled") counts.withdrawals = withdrawalsRes.value.count ?? 0;
    if (ticketsRes.status === "fulfilled") counts.tickets = ticketsRes.value.count ?? 0;
  } catch (err) {
    console.error("[ADMIN LAYOUT STATS FETCH ERROR]:", err);
  }

  return (
    <AdminShell adminEmail={user?.email} adminName={adminName} counts={counts}>
      {children}
    </AdminShell>
  );
}
