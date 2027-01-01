import { readBoundedJsonObject } from '@/lib/security/bounded-json';
import { NextRequest, NextResponse } from "next/server";
import { getSupabaseAdminClient } from "@/lib/supabase/server";
import { verifyServerAdmin } from "@/lib/server-admin-auth";
import { enforceApiRateLimit } from "@/lib/security/api-rate-limit";
import { adminUnblockUserBlock } from "@/lib/platform-bulk-actions";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const auth = await verifyServerAdmin(req, { allowSupportReadOnly: true });
    if (!auth.authorized) return auth.response!;
    const getRateLimited = await enforceApiRateLimit(req, {
      scope: "admin:user_blocks_read",
      userId: auth.adminId ?? undefined,
      maxRequests: 90,
      windowSeconds: 60,
    });
    if (getRateLimited) return getRateLimited;
    if (auth.supportAdmin === true || auth.supportReadOnly === true) {
      return NextResponse.json(
        { success: false, error: 'Full administrator access is required to view platform-wide user block records.', blocks: [] },
        { status: 403 }
      );
    }

    const supabase = getSupabaseAdminClient();

    // Query user_blocks with joined blocker and blocked profiles
    const { data: blocks, error } = await supabase
      .from("user_blocks")
      .select(`
        id,
        blocker_id,
        blocked_id,
        created_at
      `)
      .order("created_at", { ascending: false })
      .limit(500);

    if (error) {
      console.error("[GET /api/admin/user-blocks] Error:", error);
      return NextResponse.json({ success: false, error: "Failed to fetch user blocks.", blocks: [] }, { status: 500 });
    }

    // Fetch user profiles for mapping
    const userIds = Array.from(
      new Set(
        (blocks || [])
          .flatMap((b: any) => [b.blocker_id, b.blocked_id])
          .filter(Boolean)
      )
    );

    let profileMap = new Map<string, any>();
    if (userIds.length > 0) {
      const { data: profs } = await supabase
        .from("profiles")
        .select("id, username, full_name, email, status")
        .in("id", userIds);

      (profs || []).forEach((p: any) => {
        profileMap.set(p.id, p);
      });
    }

    const enrichedBlocks = (blocks || []).map((b: any) => {
      const blocker = profileMap.get(b.blocker_id) || { id: b.blocker_id, username: "Unknown", email: "N/A" };
      const blocked = profileMap.get(b.blocked_id) || { id: b.blocked_id, username: "Unknown", email: "N/A" };

      return {
        id: b.id,
        blockerId: b.blocker_id,
        blockedId: b.blocked_id,
        blockerUsername: blocker.username || blocker.full_name || blocker.email,
        blockerEmail: blocker.email || "N/A",
        blockedUsername: blocked.username || blocked.full_name || blocked.email,
        blockedEmail: blocked.email || "N/A",
        createdAt: b.created_at,
        isActive: true,
      };
    });

    return NextResponse.json({
      success: true,
      blocks: enrichedBlocks,
      totalCount: enrichedBlocks.length,
    });
  } catch (err: any) {
    console.error("[GET /api/admin/user-blocks] Internal error:", err);
    return NextResponse.json({ success: false, error: "Internal server error", blocks: [] }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const auth = await verifyServerAdmin(req);
    if (!auth.authorized || !auth.adminId) {
      return auth.response || NextResponse.json({ success: false, error: 'A verified administrator identity is required.' }, { status: 403 });
    }

    const postRateLimited = await enforceApiRateLimit(req, {
      scope: "admin:user_blocks_write",
      userId: auth.adminId,
      maxRequests: 30,
      windowSeconds: 60,
    });
    if (postRateLimited) return postRateLimited;

    if (auth.supportAdmin === true || auth.supportReadOnly === true) {
      return NextResponse.json({ success: false, error: 'Full administrator access is required to change user blocks.' }, { status: 403 });
    }

    const boundedJsonBody = await readBoundedJsonObject(req, 16 * 1024);
    if (!boundedJsonBody.ok) {
      return NextResponse.json({ error: boundedJsonBody.error }, { status: boundedJsonBody.status });
    }
    const body = boundedJsonBody.data;
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return NextResponse.json({ success: false, error: "A valid JSON object is required." }, { status: 400 });
    }

    const rawBlockId = body.blockId;
    const rawBlockerId = body.blockerId;
    const rawBlockedId = body.blockedId;
    const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    for (const [field, value] of [["blockId", rawBlockId], ["blockerId", rawBlockerId], ["blockedId", rawBlockedId]] as const) {
      if (value !== undefined && value !== null &&
          (typeof value !== "string" || !uuidPattern.test(value.trim()))) {
        return NextResponse.json({ success: false, error: `${field} must be a valid UUID.` }, { status: 400 });
      }
    }

    const blockId = typeof rawBlockId === "string" ? rawBlockId.trim() : null;
    const blockerId = typeof rawBlockerId === "string" ? rawBlockerId.trim() : null;
    const blockedId = typeof rawBlockedId === "string" ? rawBlockedId.trim() : null;
    const adminId = auth.adminId;

    if (!blockId && (!blockerId || !blockedId)) {
      return NextResponse.json({ success: false, error: "A block ID or both blocker and blocked user IDs are required." }, { status: 400 });
    }

    const res = await adminUnblockUserBlock(blockId, blockerId, blockedId, adminId);
    if (!res.success) {
      return NextResponse.json({ success: false, error: res.error || "Failed to unblock user." }, { status: 500 });
    }

    return NextResponse.json({
      success: true,
      message: "User successfully unblocked by administrator.",
    });
  } catch (err: any) {
    console.error("[POST /api/admin/user-blocks] Internal error:", err);
    return NextResponse.json({ success: false, error: "Internal server error" }, { status: 500 });
  }
}
