-- Supabase OAuth inserts may carry the provider-verified email claim before
-- Auth writes auth.users.email_confirmed_at. Validate the provider claim at
-- insert time instead of rejecting a valid OAuth registration on that timing.

DO $migration$
DECLARE
  v_function_oid oid := 'public.enforce_verified_registration_before_auth_user_insert()'::regprocedure;
  v_definition text;
  v_old_condition text;
  v_new_condition text;
BEGIN
  v_old_condition := $old$IF v_email = '' OR NEW.email_confirmed_at IS NULL THEN$old$;
  v_new_condition := $new$IF v_email = ''
       OR (
         NEW.email_confirmed_at IS NULL
         AND pg_catalog.lower(COALESCE(
           NEW.raw_user_meta_data ->> 'email_verified',
           NEW.raw_user_meta_data ->> 'verified',
           ''
         )) NOT IN ('true', '1')
       ) THEN$new$;

  SELECT pg_catalog.pg_get_functiondef(v_function_oid)
    INTO v_definition;

  IF v_definition IS NULL
     OR pg_catalog.strpos(v_definition, v_old_condition) = 0
     OR (
       pg_catalog.length(v_definition)
       - pg_catalog.length(pg_catalog.replace(v_definition, v_old_condition, ''))
     ) <> pg_catalog.length(v_old_condition) THEN
    RAISE EXCEPTION 'OAuth registration guard source drifted; expected exactly one original email-confirmation check';
  END IF;

  EXECUTE pg_catalog.replace(v_definition, v_old_condition, v_new_condition);

  SELECT pg_catalog.pg_get_functiondef(v_function_oid)
    INTO v_definition;

  IF pg_catalog.strpos(v_definition, 'email_verified') = 0
     OR pg_catalog.strpos(v_definition, 'verified') = 0
     OR pg_catalog.strpos(v_definition, v_old_condition) > 0 THEN
    RAISE EXCEPTION 'OAuth verified-email guard replacement did not verify';
  END IF;
END
$migration$;
