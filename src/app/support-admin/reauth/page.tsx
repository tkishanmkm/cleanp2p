import { redirect } from "next/navigation";
import { createClient, getSupabaseAdminClient } from "@/lib/supabase/server";
import { SupportAdminReauthClient } from "./support-admin-reauth-client";

export const dynamic = "force-dynamic";
export const metadata = {
  title: "Support Admin Reauthentication",
  robots: { index: false, follow: false, noarchive: true },
};

export default async function SupportAdminReauthPage() {
  const supabase = await createClient();
  const { data: { user }, error: authError } = await supabase.auth.getUser();
  if (authError || !user) redirect("/adminnarayan/login");

  const adminDb = getSupabaseAdminClient();
  const { data: adminRows, error: adminError } = await adminDb.rpc(
    "verify_admin_login",
    { user_uuid: user.id },
  );
  if (adminError) {
    return (
      <main className="mx-auto flex min-h-screen max-w-lg items-center justify-center bg-slate-950 p-6 text-slate-100">
        <section className="w-full rounded-xl border border-amber-800 bg-slate-900 p-6">
          <h1 className="text-lg font-semibold">Support sign-in unavailable</h1>
          <p className="mt-2 text-sm text-slate-300">Administrator identity could not be verified. No privileged session was issued.</p>
        </section>
      </main>
    );
  }
  if (Array.isArray(adminRows) && adminRows[0]?.is_valid === true) {
    redirect("/adminnarayan/dashboard");
  }

  const [{ data: grant, error: grantError }, { data: profile, error: profileError }] = await Promise.all([
    adminDb.from("support_admin_grants")
      .select("is_enabled")
      .eq("user_id", user.id)
      .eq("is_enabled", true)
      .maybeSingle(),
    adminDb.from("profiles")
      .select("status, account_status, is_banned, is_suspended, is_restricted, is_on_hold, is_emergency_frozen, is_minor_restricted, admin_2fa_enabled, is_2fa_enabled")
      .eq("id", user.id)
      .maybeSingle(),
  ]);

  const profileActive = Boolean(profile)
    && String(profile?.status || "").toLowerCase() === "active"
    && !["banned", "suspended", "restricted", "frozen", "blocked", "inactive", "deleted", "closed", "on_hold", "hold", "deletion_pending"]
      .includes(String(profile?.account_status || "").toLowerCase())
    && profile?.is_banned !== true
    && profile?.is_suspended !== true
    && profile?.is_restricted !== true
    && profile?.is_on_hold !== true
    && profile?.is_emergency_frozen !== true
    && profile?.is_minor_restricted !== true;

  if (grantError || profileError) {
    return (
      <main className="mx-auto flex min-h-screen max-w-lg items-center justify-center bg-slate-950 p-6 text-slate-100">
        <section className="w-full rounded-xl border border-amber-800 bg-slate-900 p-6">
          <h1 className="text-lg font-semibold">Support sign-in unavailable</h1>
          <p className="mt-2 text-sm text-slate-300">Support-admin eligibility could not be verified. No privileged session was issued.</p>
        </section>
      </main>
    );
  }
  if (!grant || !profileActive) redirect("/unauthorized");
  if (profile?.admin_2fa_enabled !== true && profile?.is_2fa_enabled !== true) {
    redirect("/adminnarayan/support-security");
  }

  return <SupportAdminReauthClient />;
}
