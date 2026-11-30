-- Retire the legacy signup trigger that put a reusable bearer credential
-- in pg_net request headers. User sessions now provision their own wallets.
BEGIN;

DO $wallet_signup_dispatch_preflight$
DECLARE
  v_profile_oid OID := pg_catalog.to_regclass('public.profiles');
  v_function_oid OID := pg_catalog.to_regprocedure('public.trigger_provision_user_wallets()');
  v_definition TEXT;
BEGIN
  IF v_profile_oid IS NULL THEN
    RAISE EXCEPTION 'Wallet signup dispatch retirement refused: public.profiles is missing.';
  END IF;

  IF v_function_oid IS NULL THEN
    IF EXISTS (
      SELECT 1 FROM pg_catalog.pg_trigger
      WHERE tgrelid = v_profile_oid
        AND tgname = 'trg_provision_user_wallets'
        AND NOT tgisinternal
    ) THEN
      RAISE EXCEPTION 'Wallet signup dispatch retirement refused: trigger exists without its expected function.';
    END IF;
    RETURN;
  END IF;

  SELECT pg_catalog.pg_get_functiondef(v_function_oid) INTO v_definition;

  IF v_definition NOT ILIKE '%wallet_provisioning_bearer%'
     OR v_definition NOT ILIKE '%net.http_post%'
     OR v_definition NOT ILIKE '%Authorization%' THEN
    RAISE EXCEPTION 'Wallet signup dispatch retirement refused: active dispatcher differs from the reviewed bearer-over-pg_net implementation.';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_catalog.pg_trigger
    WHERE tgfoid = v_function_oid
      AND NOT tgisinternal
      AND NOT (tgrelid = v_profile_oid AND tgname = 'trg_provision_user_wallets')
  ) THEN
    RAISE EXCEPTION 'Wallet signup dispatch retirement refused: dispatcher is attached to an unexpected trigger.';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_trigger
    WHERE tgrelid = v_profile_oid
      AND tgname = 'trg_provision_user_wallets'
      AND tgfoid = v_function_oid
      AND NOT tgisinternal
      AND tgenabled IN ('O', 'A')
  ) THEN
    RAISE EXCEPTION 'Wallet signup dispatch retirement refused: expected active signup dispatch trigger was not found.';
  END IF;
END;
$wallet_signup_dispatch_preflight$;

DROP TRIGGER IF EXISTS trg_provision_user_wallets ON public.profiles;

DO $wallet_signup_dispatch_verify$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_catalog.pg_trigger
    WHERE tgrelid = 'public.profiles'::regclass
      AND tgname = 'trg_provision_user_wallets'
      AND NOT tgisinternal
  ) THEN
    RAISE EXCEPTION 'Wallet signup dispatch retirement verification failed: trigger is still attached.';
  END IF;

  IF pg_catalog.to_regprocedure('public.trigger_provision_user_wallets()') IS NOT NULL THEN
    EXECUTE 'REVOKE ALL PRIVILEGES ON FUNCTION public.trigger_provision_user_wallets() FROM PUBLIC, anon, authenticated, service_role';
    EXECUTE 'DROP FUNCTION public.trigger_provision_user_wallets()';
  END IF;

  IF pg_catalog.to_regprocedure('public.trigger_provision_user_wallets()') IS NOT NULL THEN
    RAISE EXCEPTION 'Wallet signup dispatch retirement verification failed: dispatcher function remains.';
  END IF;
END;
$wallet_signup_dispatch_verify$;

COMMIT;
