BEGIN;

-- Both helpers use schema-qualified auth/public references and pg_catalog
-- built-ins, so an empty search_path is safe and removes writable-schema
-- resolution from SECURITY DEFINER execution.
ALTER FUNCTION public.assert_current_session_aal2(boolean)
  SET search_path = '';

ALTER FUNCTION public.user_has_verified_supabase_totp(uuid)
  SET search_path = '';

COMMIT;
