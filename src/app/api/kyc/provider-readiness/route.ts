import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { getKycamlProviderStatus } from "@/lib/server/kycaml-client";

export const dynamic = "force-dynamic";

export async function GET(_req: NextRequest) {
  try {
    const supabase = await createClient();
    const { data: { user }, error } = await supabase.auth.getUser();

    if (error || !user) {
      return NextResponse.json(
        { error: "Unauthorized" },
        { status: 401, headers: { "Cache-Control": "no-store" } },
      );
    }

    const readiness = await getKycamlProviderStatus();
    return NextResponse.json(
      {
        provider: "KYCAML",
        ...readiness,
      },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch {
    return NextResponse.json(
      {
        provider: "KYCAML",
        status: "unavailable",
        ready: false,
        api_url_configured: false,
        api_key_configured: false,
        upstream_reachable: false,
        automated_verification: "not_ready",
        approval_enabled: false,
        blockers: ["readiness_check_unavailable"],
      },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
}
