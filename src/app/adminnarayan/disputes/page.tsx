import { createAdminClient } from "@/lib/supabase/admin";
import { redirect } from "next/navigation";
import { verifyServerAdmin } from "@/lib/server-admin-auth";
import { DisputeTableClient } from "./dispute-table-client";
import { LocalizedText } from '@/components/i18n/localized-text';

export const dynamic = "force-dynamic";

export default async function AdminDisputesPage() {
  const auth = await verifyServerAdmin();
  if (!auth.authorized || !auth.adminId || auth.supportAdmin === true) {
    redirect("/unauthorized");
  }

  const adminSupabase = createAdminClient();
  const { data: isSuperadmin, error: superadminError } = await adminSupabase.rpc(
    "is_active_superadmin_identity",
    { p_user_id: auth.adminId },
  );
  if (superadminError) {
    return <div className="p-6 text-red-500">{<LocalizedText value={"Superadmin dispute permissions could not be verified."} />}</div>;
  }
  if (isSuperadmin !== true) {
    redirect("/unauthorized");
  }
  const { data: disputes, error } = await adminSupabase
    .from("disputes")
    .select(`
      *,
      trade:trades (
        id,
        amount,
        crypto_currency,
        fiat_amount,
        fiat_currency,
        buyer_id,
        seller_id,
        status
      )
    `)
    .order("created_at", { ascending: false });

  if (error) {
    return <div className="p-6 text-red-500">{<LocalizedText value={"Dispute records could not be verified. Please retry."} />}</div>;
  }

  return (
    <div className="p-6 space-y-6">
      <div>
        <h1 className="text-3xl font-bold tracking-tight">{<LocalizedText value={"Dispute Resolution Center"} />}</h1>
        <p className="text-muted-foreground">
          {<LocalizedText value={"\r\n          Review open P2P trade disputes, examine buyer and seller evidence, and manage private recommendations.\r\n        "} />}</p>
      </div>
      <DisputeTableClient initialDisputes={disputes || []} canResolveDisputes={isSuperadmin === true} />
    </div>
  );
}
