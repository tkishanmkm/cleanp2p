import { readBoundedJsonObject } from '@/lib/security/bounded-json';
import { NextRequest, NextResponse } from "next/server";
import { verifyServerAdmin } from "@/lib/server-admin-auth";
import { getSupabaseAdminClient } from "@/lib/supabase/server";
import { getPlatformSettings, type PlatformControlKey } from "@/lib/platform-settings";
import { isProductionFundsMovementReleased } from "@/lib/security/production-funds-readiness";
import { enforceApiRateLimit } from "@/lib/security/api-rate-limit";

export const dynamic = "force-dynamic";

function getEffectivePlatformSettings<T extends {
  prevent_withdrawals: boolean;
  prevent_transfers: boolean;
}>(settings: T) {
  const fundsReleaseReady = isProductionFundsMovementReleased();
  return {
    ...settings,
    prevent_withdrawals: settings.prevent_withdrawals || !fundsReleaseReady,
    prevent_transfers: settings.prevent_transfers || !fundsReleaseReady,
    funds_release_ready: fundsReleaseReady,
  };
}

const ALLOWED_KEYS: readonly PlatformControlKey[] = [
  "emergency_mode",
  "prevent_new_trades",
  "prevent_withdrawals",
  "prevent_transfers",
  "prevent_new_ads",
  "prevent_user_login",
  "prevent_new_signups",
  "maintenance_mode",
] as const;

export async function GET(req: NextRequest) {
  try {
    const platformSettings = await getPlatformSettings(true);
    const effectiveSettings = getEffectivePlatformSettings(platformSettings);

    const auth = await verifyServerAdmin(req, { allowSupportReadOnly: true });
    const canReadFullAdminSettings = auth.authorized && auth.supportAdmin !== true && auth.supportReadOnly !== true;

    if (!canReadFullAdminSettings) {
      // Safe subset for non-admin callers (only status flags)
      return NextResponse.json({
        emergency_mode: platformSettings.emergency_mode,
        prevent_new_trades: platformSettings.prevent_new_trades,
        prevent_withdrawals: effectiveSettings.prevent_withdrawals,
        prevent_transfers: effectiveSettings.prevent_transfers,
        prevent_new_ads: platformSettings.prevent_new_ads,
        prevent_user_login: platformSettings.prevent_user_login,
        prevent_new_signups: platformSettings.prevent_new_signups,
        maintenance_mode: effectiveSettings.maintenance_mode,
        updated_at: effectiveSettings.updated_at,
        funds_release_ready: effectiveSettings.funds_release_ready,
      });
    }

    return NextResponse.json({
      success: true,
      settings: effectiveSettings,
    });
  } catch (err: any) {
    console.error('[GET /api/admin/platform-settings] Error:', err);
    return NextResponse.json({ error: 'Failed to load platform settings.' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const auth = await verifyServerAdmin(req);
    if (!auth.authorized || !auth.adminId) {
      return auth.response || NextResponse.json({ success: false, error: 'A verified administrator identity is required.' }, { status: 403 });
    }
    // Support-admin emergency sessions are scoped to support workflows, not global controls.
    if (auth.supportAdmin === true) {
      return NextResponse.json(
        { success: false, error: "Support administrators cannot change global platform settings." },
        { status: 403 }
      );
    }

    const rateLimited = await enforceApiRateLimit(req, {
      scope: 'admin:platform_settings',
      userId: auth.adminId,
      maxRequests: 30,
      windowSeconds: 300,
    });
    if (rateLimited) return rateLimited;

    const boundedJsonBody = await readBoundedJsonObject(req, 16 * 1024);
    if (!boundedJsonBody.ok) {
      return NextResponse.json({ error: boundedJsonBody.error }, { status: boundedJsonBody.status });
    }
    const body = boundedJsonBody.data;
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return NextResponse.json({ success: false, error: "A valid JSON object is required." }, { status: 400 });
    }
    const adminEmail = auth.adminEmail || "";
    const adminId = auth.adminId;
    if (body.reason !== undefined && body.reason !== null && typeof body.reason !== "string") {
      return NextResponse.json({ success: false, error: "Reason must be text." }, { status: 400 });
    }
    const reason = typeof body.reason === "string" ? body.reason.trim() : undefined;
    if (reason && reason.length > 1000) {
      return NextResponse.json({ success: false, error: "Reason must not exceed 1,000 characters." }, { status: 400 });
    }

    // Check for invalid keys in the request body
    const bodyKeys = Object.keys(body).filter((k) => k !== "reason");
    if (bodyKeys.length === 0 || bodyKeys.length > ALLOWED_KEYS.length) {
      return NextResponse.json(
        { success: false, error: "Provide between one and eight global control keys." },
        { status: 400 }
      );
    }

    for (const key of bodyKeys) {
      if (!ALLOWED_KEYS.includes(key as PlatformControlKey)) {
        return NextResponse.json(
          {
            success: false,
            error: `Invalid control key '${key}'. Allowed keys: ${ALLOWED_KEYS.join(", ")}`,
          },
          { status: 400 }
        );
      }
      if (typeof body[key] !== "boolean") {
        return NextResponse.json(
          {
            success: false,
            error: `Value for '${key}' must be a boolean (true or false).`,
          },
          { status: 400 }
        );
      }
    }

    if (body.emergency_mode === true && (!reason || reason.length < 3)) {
      return NextResponse.json(
        { success: false, error: "A reason of at least 3 characters is required to enable emergency mode." },
        { status: 400 }
      );
    }

    const updates = Object.fromEntries(bodyKeys.map((key) => [key, body[key]]));
    if (
      !isProductionFundsMovementReleased() &&
      (updates.prevent_withdrawals === false || updates.prevent_transfers === false)
    ) {
      return NextResponse.json(
        {
          success: false,
          code: "PRODUCTION_FUNDS_CONTROLS_CANNOT_BE_CLEARED",
          error: "Withdrawal and transfer protections cannot be cleared until production custody and on-chain screening are independently released.",
        },
        { status: 423, headers: { "Cache-Control": "no-store, max-age=0" } }
      );
    }

    const adminClient = getSupabaseAdminClient();
    const { data: updateResult, error: updateError } = await adminClient.rpc(
      "admin_set_platform_controls_authorized",
      {
        p_updates: updates,
        p_reason: reason ?? null,
        p_actor_id: adminId,
        p_actor_email: adminEmail || null,
      }
    );

    if (updateError || !updateResult || updateResult.success !== true) {
      console.error("[AdminPlatformSettings] Atomic platform-control update failed:", updateError?.code || "invalid_rpc_response");
      return NextResponse.json(
        {
          success: false,
          error: "Platform controls could not be updated and audited. No changes were committed.",
        },
        { status: updateError?.code === "42501" ? 403 : 503 }
      );
    }

    const updated = (updateResult.updated || updates) as Record<string, boolean>;

    // The atomic RPC has committed both control rows and audit entries. A failed
    // cache-refresh read must not turn that committed update into a false failure.
    let current: Awaited<ReturnType<typeof getPlatformSettings>> | null = null;
    try {
      current = await getPlatformSettings(true);
    } catch (refreshError) {
      console.error("[AdminPlatformSettings] Control update committed but settings refresh failed:", refreshError);
    }

    return NextResponse.json({
      success: true,
      message: "Global platform controls updated successfully.",
      updated,
      settings: current ? getEffectivePlatformSettings(current) : null,
    });
  } catch (err: any) {
    console.error('[POST /api/admin/platform-settings] Error:', err);
    return NextResponse.json({ error: 'Failed to update platform settings.' }, { status: 500 });
  }
}
