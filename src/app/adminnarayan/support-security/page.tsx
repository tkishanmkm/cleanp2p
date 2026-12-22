import { redirect } from "next/navigation";
import { verifyServerAdmin } from "@/lib/server-admin-auth";
import { SupportSecurityClient } from "./support-security-client";

export const dynamic = "force-dynamic";
export const metadata = {
  title: "Support Admin Security Setup",
  robots: { index: false, follow: false, noarchive: true },
};

export default async function SupportSecurityPage() {
  const auth = await verifyServerAdmin(undefined, {
    allowSupportReadOnly: true,
    allowUnenrolled2FA: true,
  });
  if (!auth.authorized || !auth.user || auth.supportAdmin !== true) {
    redirect("/unauthorized");
  }
  return <SupportSecurityClient />;
}
