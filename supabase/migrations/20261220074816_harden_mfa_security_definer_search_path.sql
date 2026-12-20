BEGIN;

-- This earlier migration and the later 20261219210000 migration both enforce
-- the same empty search_path contract. Accept either the original known path
-- or the already-hardened empty path so the chronological sequence is safe.
DO $preflight$
DECLARE
  v_assert regprocedure := pg_catalog.to_regprocedure('public.assert_current_session_aal2(boolean)');
  v_totp regprocedure := pg_catalog.to_regprocedure('public.user_has_verified_supabase_totp(uuid)');
  v_assert_config text[];
  v_totp_config text[];
BEGIN
  IF v_assert IS NULL OR v_totp IS NULL THEN
    RAISE EXCEPTION 'Expected AAL2/TOTP SECURITY DEFINER functions are missing.';
  END IF;

  SELECT p.proconfig INTO v_assert_config FROM pg_catalog.pg_proc p WHERE p.oid = v_assert;
  SELECT p.proconfig INTO v_totp_config FROM pg_catalog.pg_proc p WHERE p.oid = v_totp;

  IF NOT EXISTS (
       SELECT 1 FROM pg_catalog.pg_proc p
        WHERE p.oid = v_assert
          AND p.prosecdef
          AND pg_catalog.pg_get_userbyid(p.proowner) = 'postgres'
     )
     OR NOT EXISTS (
       SELECT 1 FROM pg_catalog.pg_proc p
        WHERE p.oid = v_totp
          AND p.prosecdef
          AND pg_catalog.pg_get_userbyid(p.proowner) = 'postgres'
     ) THEN
    RAISE EXCEPTION 'Expected postgres-owned SECURITY DEFINER MFA functions; refusing search_path hardening.';
  END IF;

  IF NOT (
       COALESCE(v_assert_config, ARRAY[]::text[]) @> ARRAY['search_path=public, auth, pg_temp']
       OR COALESCE(v_assert_config, ARRAY[]::text[]) @> ARRAY['search_path=""']
     )
     OR NOT (
       COALESCE(v_totp_config, ARRAY[]::text[]) @> ARRAY['search_path=public, auth, pg_temp']
       OR COALESCE(v_totp_config, ARRAY[]::text[]) @> ARRAY['search_path=""']
     ) THEN
    RAISE EXCEPTION 'Unexpected MFA function search_path; refusing migration.';
  END IF;

  IF NOT pg_catalog.has_function_privilege('authenticated', v_assert, 'EXECUTE')
     OR NOT pg_catalog.has_function_privilege('authenticated', v_totp, 'EXECUTE')
     OR NOT pg_catalog.has_function_privilege('service_role', v_assert, 'EXECUTE')
     OR NOT pg_catalog.has_function_privilege('service_role', v_totp, 'EXECUTE')
     OR pg_catalog.has_function_privilege('anon', v_assert, 'EXECUTE')
     OR pg_catalog.has_function_privilege('anon', v_totp, 'EXECUTE') THEN
    RAISE EXCEPTION 'Unexpected MFA function ACL; refusing migration.';
  END IF;
END;
$preflight$;

ALTER FUNCTION public.assert_current_session_aal2(boolean) SET search_path TO '';
ALTER FUNCTION public.user_has_verified_supabase_totp(uuid) SET search_path TO '';

DO $postflight$
DECLARE
  v_assert regprocedure := pg_catalog.to_regprocedure('public.assert_current_session_aal2(boolean)');
  v_totp regprocedure := pg_catalog.to_regprocedure('public.user_has_verified_supabase_totp(uuid)');
BEGIN
  IF NOT EXISTS (
       SELECT 1 FROM pg_catalog.pg_proc p
        WHERE p.oid = v_assert
          AND p.prosecdef
          AND pg_catalog.pg_get_userbyid(p.proowner) = 'postgres'
          AND COALESCE(p.proconfig, ARRAY[]::text[]) @> ARRAY['search_path=""']
     )
     OR NOT EXISTS (
       SELECT 1 FROM pg_catalog.pg_proc p
        WHERE p.oid = v_totp
          AND p.prosecdef
          AND pg_catalog.pg_get_userbyid(p.proowner) = 'postgres'
          AND COALESCE(p.proconfig, ARRAY[]::text[]) @> ARRAY['search_path=""']
     ) THEN
    RAISE EXCEPTION 'MFA SECURITY DEFINER empty search_path postcondition failed.';
  END IF;

  IF NOT pg_catalog.has_function_privilege('authenticated', v_assert, 'EXECUTE')
     OR NOT pg_catalog.has_function_privilege('authenticated', v_totp, 'EXECUTE')
     OR NOT pg_catalog.has_function_privilege('service_role', v_assert, 'EXECUTE')
     OR NOT pg_catalog.has_function_privilege('service_role', v_totp, 'EXECUTE')
     OR pg_catalog.has_function_privilege('anon', v_assert, 'EXECUTE')
     OR pg_catalog.has_function_privilege('anon', v_totp, 'EXECUTE') THEN
    RAISE EXCEPTION 'MFA SECURITY DEFINER ACL preservation postcondition failed.';
  END IF;
END;
$postflight$;

COMMIT;
