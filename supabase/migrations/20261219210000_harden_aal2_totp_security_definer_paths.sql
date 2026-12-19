BEGIN;

DO $preflight$
DECLARE
  v_assert regprocedure := 'public.assert_current_session_aal2(boolean)'::regprocedure;
  v_totp regprocedure := 'public.user_has_verified_supabase_totp(uuid)'::regprocedure;
  v_assert_config text[];
  v_totp_config text[];
BEGIN
  SELECT p.proconfig INTO v_assert_config FROM pg_proc p WHERE p.oid = v_assert;
  SELECT p.proconfig INTO v_totp_config FROM pg_proc p WHERE p.oid = v_totp;
  IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = v_assert AND p.prosecdef AND pg_get_userbyid(p.proowner) = 'postgres')
     OR NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = v_totp AND p.prosecdef AND pg_get_userbyid(p.proowner) = 'postgres') THEN
    RAISE EXCEPTION 'Expected postgres-owned SECURITY DEFINER MFA functions; refusing search_path hardening.';
  END IF;
  -- The preceding 20261219180000 migration performs the same hardening.
  -- Accept its empty path as an already-satisfied state so chronological replay
  -- does not reject a correct earlier application.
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
  IF NOT has_function_privilege('authenticated', v_assert, 'EXECUTE')
     OR NOT has_function_privilege('authenticated', v_totp, 'EXECUTE')
     OR has_function_privilege('anon', v_assert, 'EXECUTE')
     OR has_function_privilege('anon', v_totp, 'EXECUTE') THEN
    RAISE EXCEPTION 'Unexpected MFA function ACL; refusing migration.';
  END IF;
END;
$preflight$;

ALTER FUNCTION public.assert_current_session_aal2(boolean) SET search_path TO '';
ALTER FUNCTION public.user_has_verified_supabase_totp(uuid) SET search_path TO '';

DO $postflight$
DECLARE
  v_assert regprocedure := 'public.assert_current_session_aal2(boolean)'::regprocedure;
  v_totp regprocedure := 'public.user_has_verified_supabase_totp(uuid)'::regprocedure;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = v_assert AND p.prosecdef AND COALESCE(p.proconfig, ARRAY[]::text[]) @> ARRAY['search_path=""'])
     OR NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = v_totp AND p.prosecdef AND COALESCE(p.proconfig, ARRAY[]::text[]) @> ARRAY['search_path=""']) THEN
    RAISE EXCEPTION 'MFA SECURITY DEFINER empty search_path postcondition failed.';
  END IF;
  IF NOT has_function_privilege('authenticated', v_assert, 'EXECUTE')
     OR NOT has_function_privilege('authenticated', v_totp, 'EXECUTE')
     OR NOT has_function_privilege('service_role', v_assert, 'EXECUTE')
     OR NOT has_function_privilege('service_role', v_totp, 'EXECUTE')
     OR has_function_privilege('anon', v_assert, 'EXECUTE')
     OR has_function_privilege('anon', v_totp, 'EXECUTE') THEN
    RAISE EXCEPTION 'MFA SECURITY DEFINER ACL preservation postcondition failed.';
  END IF;
END;
$postflight$;

COMMENT ON FUNCTION public.assert_current_session_aal2(boolean) IS 'Requires the authenticated caller session to meet the configured MFA AAL2 policy; SECURITY DEFINER with empty search_path.';
COMMENT ON FUNCTION public.user_has_verified_supabase_totp(uuid) IS 'Returns TOTP enrollment status only for the authenticated caller own identity or trusted backend; SECURITY DEFINER with empty search_path.';

COMMIT;
