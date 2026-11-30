import { getSupabaseAdminClient } from "@/lib/supabase/server";

export class UserEmergencyFrozenError extends Error {
  public readonly code = "USER_EMERGENCY_FROZEN";
  public readonly statusCode = 403;

  constructor(message = "Your account is under an emergency security freeze. Financial operations are temporarily blocked.") {
    super(message);
    this.name = "UserEmergencyFrozenError";
  }
}

export class UserFreezeStateUnavailableError extends Error {
  public readonly code = "USER_FREEZE_STATE_UNAVAILABLE";
  public readonly statusCode = 503;

  constructor() {
    super("Account security status could not be verified. Please retry.");
    this.name = "UserFreezeStateUnavailableError";
  }
}

/**
 * Authoritatively verifies whether a user account is under an emergency security freeze.
 * Queries public.profiles.is_emergency_frozen using the service role admin client.
 * Throws 403 for a confirmed freeze and 503 when the authoritative state cannot be read.
 */
export async function assertUserNotEmergencyFrozen(userId: string): Promise<void> {
  if (!userId) throw new UserFreezeStateUnavailableError();

  try {
    const admin = getSupabaseAdminClient();
    const { data: profile, error } = await admin
      .from("profiles")
      .select("is_emergency_frozen")
      .eq("id", userId)
      .maybeSingle();

    if (error || !profile || typeof profile.is_emergency_frozen !== "boolean") {
      throw new UserFreezeStateUnavailableError();
    }

    if (profile.is_emergency_frozen === true) {
      throw new UserEmergencyFrozenError();
    }
  } catch (err) {
    if (err instanceof UserEmergencyFrozenError || err instanceof UserFreezeStateUnavailableError) {
      throw err;
    }
    console.error("[assertUserNotEmergencyFrozen] Unable to verify authoritative freeze state.");
    throw new UserFreezeStateUnavailableError();
  }
}
