-- Official Supabase Auth TOTP MFA (`aal2`) database & RLS enforcement layer.
--
-- Security Policy Notes:
--   1. Never stores TOTP secrets in application tables; reads verification status
--      directly from Supabase Auth's managed `auth.mfa_factors` table and session
--      assurance claim `auth.jwt()->>'aal'`.
--   2. Auth Leaked Password Protection remains DISABLED per explicit WAYONES policy
--      and is accurately documented as an accepted Supabase Auth advisor warning.
--   3. Safe to rehearse cleanly on PostgreSQL 17 with `to_regclass(...)` guards
--      for tables that depend on upstream schema migrations.

BEGIN;

CREATE OR REPLACE FUNCTION public.user_has_verified_supabase_totp(p_user_id uuid)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_caller_id uuid := (SELECT auth.uid());
  v_role text := COALESCE((SELECT auth.role()), current_setting('role', true), '');
BEGIN
  IF p_user_id IS NULL THEN
    RETURN false;
  END IF;

  IF v_role <> 'service_role'
     AND (v_caller_id IS NULL OR v_caller_id IS DISTINCT FROM p_user_id) THEN
    RAISE EXCEPTION 'FORBIDDEN_MFA_STATUS_QUERY' USING ERRCODE = '42501';
  END IF;

  IF to_regclass('auth.mfa_factors') IS NULL THEN
    RETURN false;
  END IF;

  RETURN EXISTS (
    SELECT 1
    FROM auth.mfa_factors f
    WHERE f.user_id = p_user_id
      AND lower(COALESCE(f.factor_type::text, '')) = 'totp'
      AND lower(COALESCE(f.status::text, '')) = 'verified'
  );
END;
$$;

REVOKE ALL ON FUNCTION public.user_has_verified_supabase_totp(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.user_has_verified_supabase_totp(uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.assert_current_session_aal2(
  p_require_enrollment boolean DEFAULT false
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_uid uuid := (SELECT auth.uid());
  v_aal text := COALESCE((SELECT auth.jwt()->>'aal'), '');
  v_has_verified boolean := false;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'AUTHENTICATION_REQUIRED' USING ERRCODE = '42501';
  END IF;

  v_has_verified := public.user_has_verified_supabase_totp(v_uid);

  IF p_require_enrollment AND NOT v_has_verified THEN
    RAISE EXCEPTION 'MFA_ENROLLMENT_REQUIRED' USING ERRCODE = '42501';
  END IF;

  IF (p_require_enrollment OR v_has_verified) AND v_aal IS DISTINCT FROM 'aal2' THEN
    RAISE EXCEPTION 'MFA_AAL2_REQUIRED' USING ERRCODE = '42501';
  END IF;

  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.assert_current_session_aal2(boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.assert_current_session_aal2(boolean) TO authenticated, service_role;

-- Attach AS RESTRICTIVE mutation policies requiring `aal2` whenever the acting user
-- has a verified Supabase TOTP factor in `auth.mfa_factors`.
DO $$
DECLARE
  v_table text;
BEGIN
  FOREACH v_table IN ARRAY ARRAY[
    'public.withdrawal_requests',
    'public.internal_transfers',
    'public.trades'
  ]
  LOOP
    IF to_regclass(v_table) IS NOT NULL THEN
      EXECUTE format('DROP POLICY IF EXISTS "Enforce AAL2 when TOTP enrolled (insert)" ON %s', v_table);
      EXECUTE format(
        'CREATE POLICY "Enforce AAL2 when TOTP enrolled (insert)" ON %s AS RESTRICTIVE FOR INSERT TO authenticated WITH CHECK (NOT public.user_has_verified_supabase_totp((SELECT auth.uid())) OR (SELECT auth.jwt()->>''aal'') = ''aal2'')',
        v_table
      );

      EXECUTE format('DROP POLICY IF EXISTS "Enforce AAL2 when TOTP enrolled (update)" ON %s', v_table);
      EXECUTE format(
        'CREATE POLICY "Enforce AAL2 when TOTP enrolled (update)" ON %s AS RESTRICTIVE FOR UPDATE TO authenticated USING (NOT public.user_has_verified_supabase_totp((SELECT auth.uid())) OR (SELECT auth.jwt()->>''aal'') = ''aal2'') WITH CHECK (NOT public.user_has_verified_supabase_totp((SELECT auth.uid())) OR (SELECT auth.jwt()->>''aal'') = ''aal2'')',
        v_table
      );

      EXECUTE format('DROP POLICY IF EXISTS "Enforce AAL2 when TOTP enrolled (delete)" ON %s', v_table);
      EXECUTE format(
        'CREATE POLICY "Enforce AAL2 when TOTP enrolled (delete)" ON %s AS RESTRICTIVE FOR DELETE TO authenticated USING (NOT public.user_has_verified_supabase_totp((SELECT auth.uid())) OR (SELECT auth.jwt()->>''aal'') = ''aal2'')',
        v_table
      );
    END IF;
  END LOOP;
END
$$;

COMMIT;
