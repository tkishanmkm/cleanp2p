-- Keep the public platform-control RPC while removing SECURITY DEFINER.
-- RLS permits only the three pre-existing public operational flags; the
-- remaining system_settings keys stay inaccessible to browser roles.
BEGIN;

DO $preflight$
DECLARE
  v_function_oid oid := to_regprocedure('public.get_public_platform_control_flags()');
BEGIN
  IF v_function_oid IS NULL THEN
    RAISE EXCEPTION 'Public platform-control RPC is missing.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='public' AND table_name='system_settings'
      AND column_name='key' AND data_type='text'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='public' AND table_name='system_settings'
      AND column_name='value' AND data_type='jsonb'
  ) THEN
    RAISE EXCEPTION 'system_settings key/value schema is not the reviewed contract.';
  END IF;

  IF NOT (
    SELECT relrowsecurity
    FROM pg_class
    WHERE oid='public.system_settings'::regclass
  ) THEN
    RAISE EXCEPTION 'system_settings RLS must remain enabled.';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname='public' AND tablename='system_settings'
      AND policyname='public_platform_control_flags_read'
  ) THEN
    RAISE EXCEPTION 'The public flags policy already exists; refusing to replace it.';
  END IF;

  IF NOT pg_catalog.pg_get_functiondef(v_function_oid) LIKE
    '%emergency_mode%' OR NOT pg_catalog.pg_get_functiondef(v_function_oid) LIKE
    '%maintenance_mode%' OR NOT pg_catalog.pg_get_functiondef(v_function_oid) LIKE
    '%prevent_user_login%' THEN
    RAISE EXCEPTION 'Existing public control flag set differs from reviewed contract.';
  END IF;
END;
$preflight$;

REVOKE ALL PRIVILEGES ON TABLE public.system_settings
  FROM PUBLIC, anon, authenticated;
GRANT SELECT (key, value) ON TABLE public.system_settings
  TO anon, authenticated;

CREATE POLICY public_platform_control_flags_read
  ON public.system_settings
  FOR SELECT TO anon, authenticated
  USING (key IN ('emergency_mode','maintenance_mode','prevent_user_login'));

CREATE OR REPLACE FUNCTION public.get_public_platform_control_flags()
RETURNS TABLE(key text, value jsonb)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $function$
  SELECT s.key, s.value
  FROM public.system_settings AS s
  WHERE s.key IN ('emergency_mode', 'maintenance_mode', 'prevent_user_login');
$function$;

ALTER FUNCTION public.get_public_platform_control_flags() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.get_public_platform_control_flags()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_public_platform_control_flags()
  TO anon, authenticated, service_role, postgres;

NOTIFY pgrst, 'reload schema';
COMMIT;
