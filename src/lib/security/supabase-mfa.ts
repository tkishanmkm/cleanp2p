import { NextResponse } from 'next/server';

export type SupabaseAssuranceLevel = 'aal1' | 'aal2';

export interface SupabaseTotpFactorSummary {
  id: string;
  friendlyName: string | null;
  factorType: 'totp';
  status: 'verified' | 'unverified';
  createdAt: string | null;
  updatedAt: string | null;
}

export interface SupabaseMfaStatus {
  available: boolean;
  currentLevel: SupabaseAssuranceLevel | null;
  nextLevel: SupabaseAssuranceLevel | null;
  factors: SupabaseTotpFactorSummary[];
  verifiedTotpFactors: SupabaseTotpFactorSummary[];
  hasVerifiedTotp: boolean;
  aal2Satisfied: boolean;
}

export interface SupabaseMfaClientLike {
  auth?: {
    mfa?: {
      getAuthenticatorAssuranceLevel?: () => Promise<{
        data?: {
          currentLevel?: string | null;
          nextLevel?: string | null;
          currentAuthenticationMethods?: unknown[] | null;
        } | null;
        error?: { message?: string } | null;
      }>;
      listFactors?: () => Promise<{
        data?: {
          totp?: Array<{
            id?: string;
            friendly_name?: string | null;
            factor_type?: string;
            status?: string;
            created_at?: string;
            updated_at?: string;
          }>;
          all?: Array<{
            id?: string;
            friendly_name?: string | null;
            factor_type?: string;
            status?: string;
            created_at?: string;
            updated_at?: string;
          }>;
        } | null;
        error?: { message?: string } | null;
      }>;
    };
  };
}

/**
 * Extracts the `aal` claim from a verified Supabase JWT access token payload
 * for Bearer-authenticated requests. Signature verification must already be
 * performed by `supabase.auth.getUser(token)` prior to reading this claim.
 */
export function decodeJwtAssuranceLevel(
  accessToken?: string | null,
): SupabaseAssuranceLevel | null {
  if (!accessToken || typeof accessToken !== 'string') return null;
  const parts = accessToken.trim().split('.');
  if (parts.length !== 3) return null;
  try {
    const payloadJson = Buffer.from(parts[1], 'base64url').toString('utf8');
    const payload = JSON.parse(payloadJson) as { aal?: unknown };
    if (payload.aal === 'aal2') return 'aal2';
    if (payload.aal === 'aal1') return 'aal1';
    return null;
  } catch {
    return null;
  }
}

function normalizeAssuranceLevel(value: unknown): SupabaseAssuranceLevel | null {
  return value === 'aal2' ? 'aal2' : value === 'aal1' ? 'aal1' : null;
}

export function sanitizeTotpFactorList(rawFactors: unknown[]): SupabaseTotpFactorSummary[] {
  const seen = new Set<string>();
  const sanitized: SupabaseTotpFactorSummary[] = [];
  for (const raw of rawFactors) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as Record<string, unknown>;
    const id = typeof item.id === 'string' ? item.id.trim() : '';
    const factorType = String(item.factor_type ?? 'totp').toLowerCase();
    if (!id || factorType !== 'totp' || seen.has(id)) continue;
    seen.add(id);
    const status = String(item.status ?? '').toLowerCase() === 'verified' ? 'verified' : 'unverified';
    sanitized.push({
      id,
      friendlyName: typeof item.friendly_name === 'string' ? item.friendly_name.slice(0, 64) : null,
      factorType: 'totp',
      status,
      createdAt: typeof item.created_at === 'string' ? item.created_at : null,
      updatedAt: typeof item.updated_at === 'string' ? item.updated_at : null,
    });
  }
  return sanitized;
}

/**
 * Inspects current session assurance level and enrolled Supabase Auth TOTP factors.
 * Never returns or logs TOTP secrets or `otpauth://` URIs.
 */
export async function getSupabaseMfaStatus(
  supabase: SupabaseMfaClientLike | null | undefined,
  options?: { bearerToken?: string | null },
): Promise<SupabaseMfaStatus> {
  const mfa = supabase?.auth?.mfa;
  if (
    !mfa ||
    typeof mfa.getAuthenticatorAssuranceLevel !== 'function' ||
    typeof mfa.listFactors !== 'function'
  ) {
    const bearerAal = decodeJwtAssuranceLevel(options?.bearerToken);
    return {
      available: false,
      currentLevel: bearerAal,
      nextLevel: bearerAal,
      factors: [],
      verifiedTotpFactors: [],
      hasVerifiedTotp: false,
      aal2Satisfied: bearerAal === 'aal2',
    };
  }

  const [aalRes, factorsRes] = await Promise.all([
    mfa.getAuthenticatorAssuranceLevel(),
    mfa.listFactors(),
  ]);

  if (aalRes.error || factorsRes.error) {
    return {
      available: false,
      currentLevel: decodeJwtAssuranceLevel(options?.bearerToken),
      nextLevel: null,
      factors: [],
      verifiedTotpFactors: [],
      hasVerifiedTotp: false,
      aal2Satisfied: false,
    };
  }

  const rawList = Array.isArray(factorsRes.data?.totp) && factorsRes.data.totp.length > 0
    ? factorsRes.data.totp
    : Array.isArray(factorsRes.data?.all)
      ? factorsRes.data.all
      : [];
  const factors = sanitizeTotpFactorList(rawList);
  const verifiedTotpFactors = factors.filter((factor) => factor.status === 'verified');
  const bearerAal = decodeJwtAssuranceLevel(options?.bearerToken);
  const currentLevel = bearerAal ?? normalizeAssuranceLevel(aalRes.data?.currentLevel);
  const nextLevel =
    normalizeAssuranceLevel(aalRes.data?.nextLevel) ??
    (verifiedTotpFactors.length > 0 ? 'aal2' : currentLevel);

  return {
    available: true,
    currentLevel,
    nextLevel,
    factors,
    verifiedTotpFactors,
    hasVerifiedTotp: verifiedTotpFactors.length > 0,
    aal2Satisfied: currentLevel === 'aal2',
  };
}

export type EnforceSupabaseMfaResult =
  | { ok: true; status: SupabaseMfaStatus }
  | {
      ok: false;
      status: SupabaseMfaStatus;
      code: 'MFA_STATUS_UNAVAILABLE' | 'MFA_ENROLLMENT_REQUIRED' | 'MFA_AAL2_REQUIRED';
      httpStatus: 403 | 503;
      error: string;
      response: NextResponse;
    };

/**
 * Server-side Supabase Auth TOTP `aal2` enforcement boundary.
 *
 * - Whenever the user has at least one verified Supabase TOTP factor, `aal2` is
 *   unconditionally required unless explicitly bypassed (which no sensitive route does).
 * - When `requireEnrollment` is true (e.g. factor unenrollment, or `REQUIRE_SUPABASE_MFA_AAL2=true`),
 *   even users with 0 verified TOTP factors fail closed until enrolled and verified to `aal2`.
 */
export async function enforceSupabaseMfaAal2(
  supabase: SupabaseMfaClientLike | null | undefined,
  options: {
    requireEnrollment?: boolean;
    allowWhenNoVerifiedFactors?: boolean;
    actionLabel?: string;
    bearerToken?: string | null;
    env?: Readonly<Record<string, string | undefined>>;
  } = {},
): Promise<EnforceSupabaseMfaResult> {
  const env = options.env ?? process.env;
  const requireEnrollment =
    options.requireEnrollment === true ||
    env.REQUIRE_SUPABASE_MFA_AAL2 === 'true';
  const allowWhenNoVerifiedFactors =
    options.allowWhenNoVerifiedFactors ?? !requireEnrollment;
  const actionLabel = options.actionLabel || 'perform this security-sensitive action';

  const status = await getSupabaseMfaStatus(supabase, {
    bearerToken: options.bearerToken,
  });

  if (!status.available) {
    if (!requireEnrollment && allowWhenNoVerifiedFactors) {
      return { ok: true, status };
    }
    const error = 'Supabase MFA assurance status could not be verified.';
    return {
      ok: false,
      status,
      code: 'MFA_STATUS_UNAVAILABLE',
      httpStatus: 503,
      error,
      response: NextResponse.json(
        { success: false, code: 'MFA_STATUS_UNAVAILABLE', error },
        { status: 503, headers: { 'Cache-Control': 'no-store, max-age=0' } },
      ),
    };
  }

  if (!status.hasVerifiedTotp) {
    if (!requireEnrollment && allowWhenNoVerifiedFactors) {
      return { ok: true, status };
    }
    const error = `Enrolled Supabase TOTP MFA is required to ${actionLabel}.`;
    return {
      ok: false,
      status,
      code: 'MFA_ENROLLMENT_REQUIRED',
      httpStatus: 403,
      error,
      response: NextResponse.json(
        { success: false, code: 'MFA_ENROLLMENT_REQUIRED', error },
        { status: 403, headers: { 'Cache-Control': 'no-store, max-age=0' } },
      ),
    };
  }

  if (!status.aal2Satisfied) {
    const error = `AAL2 verification with your TOTP authenticator is required to ${actionLabel}.`;
    return {
      ok: false,
      status,
      code: 'MFA_AAL2_REQUIRED',
      httpStatus: 403,
      error,
      response: NextResponse.json(
        {
          success: false,
          code: 'MFA_AAL2_REQUIRED',
          currentLevel: status.currentLevel,
          nextLevel: status.nextLevel,
          error,
        },
        { status: 403, headers: { 'Cache-Control': 'no-store, max-age=0' } },
      ),
    };
  }

  return { ok: true, status };
}
