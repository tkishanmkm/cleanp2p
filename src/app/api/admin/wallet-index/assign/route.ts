import { NextRequest, NextResponse } from "next/server";
import { getSupabaseAdminClient } from "@/lib/supabase/server";
import { verifyServerAdmin } from "@/lib/server-admin-auth";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    const auth = await verifyServerAdmin(req);
    if (!auth.authorized) return auth.response!;
    if (auth.supportAdmin === true || auth.supportReadOnly === true) {
      return NextResponse.json(
        { success: false, error: "Full administrator access is required to verify wallet derivation indexes." },
        { status: 403 },
      );
    }

    const admin = getSupabaseAdminClient();
    const [missingResult, invalidResult] = await Promise.all([
      admin.from("profiles")
        .select("id", { count: "exact", head: true })
        .is("wallet_index", null),
      admin.from("profiles")
        .select("id", { count: "exact", head: true })
        .lte("wallet_index", 0),
    ]);

    if (missingResult.error || invalidResult.error ||
        typeof missingResult.count !== "number" || typeof invalidResult.count !== "number") {
      console.error(
        "[ADMIN WALLET INDEX] Integrity count failed:",
        missingResult.error?.code || invalidResult.error?.code || "UNKNOWN",
      );
      return NextResponse.json(
        {
          success: false,
          code: "WALLET_INDEX_RECONCILIATION_REQUIRED",
          error: "Wallet-index integrity could not be verified. No profile or sequence changes were attempted.",
        },
        { status: 503 },
      );
    }

    const remainingCount = missingResult.count + invalidResult.count;
    if (remainingCount > 0) {
      return NextResponse.json(
        {
          success: false,
          code: "WALLET_INDEX_BACKFILL_REQUIRED",
          missingCount: missingResult.count,
          invalidCount: invalidResult.count,
          remainingCount,
          error: "Profiles with missing or invalid wallet indexes were found. The legacy batch allocator is retired; repair requires a reviewed database migration. No indexes were changed.",
        },
        { status: 503 },
      );
    }

    return NextResponse.json(
      {
        success: true,
        missingCount: 0,
        invalidCount: 0,
        remainingCount: 0,
        complete: true,
        allocationMode: "automatic_signup_trigger",
        message: "No legacy profile requires backfill. New profiles receive a monotonic index from user_wallet_index_seq during signup.",
      },
      { headers: { "Cache-Control": "no-store, max-age=0" } },
    );
  } catch (error: unknown) {
    console.error(
      "[ADMIN WALLET INDEX] Unexpected verification failure:",
      error instanceof Error ? error.name : "UnknownError",
    );
    return NextResponse.json(
      { success: false, error: "Wallet derivation indexes could not be verified safely." },
      { status: 500 },
    );
  }
}
