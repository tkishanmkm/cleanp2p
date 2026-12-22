-- Fail-closed runtime controls at the final on-chain deposit credit boundary.
-- This extends the existing KYT trigger so all credit callers, including any
-- future service caller, must satisfy the global emergency switch and the
-- exact canonical asset/network deposit flags before CONFIRMED/CREDITED.
BEGIN;

DO $preflight$
DECLARE
  v_missing text[] := ARRAY[]::text[];
  v_function_oid oid;
  v_trigger_count integer;
  v_function_owner text;
  v_is_secdef boolean;
  v_config text[];
BEGIN
  IF to_regclass('public.platform_settings') IS NULL THEN
    v_missing := array_append(v_missing, 'public.platform_settings');
  END IF;
  IF to_regclass('public.asset_networks') IS NULL THEN
    v_missing := array_append(v_missing, 'public.asset_networks');
  END IF;
  IF to_regclass('public.onchain_deposits') IS NULL THEN
    v_missing := array_append(v_missing, 'public.onchain_deposits');
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='public' AND table_name='platform_settings'
      AND column_name='id' AND data_type='integer'
  ) THEN
    v_missing := array_append(v_missing, 'platform_settings.id integer');
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='public' AND table_name='platform_settings'
      AND column_name='global_kill_switch_active' AND data_type='boolean'
  ) THEN
    v_missing := array_append(v_missing, 'platform_settings.global_kill_switch_active boolean');
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='public' AND table_name='asset_networks'
      AND column_name='asset_code' AND data_type='text'
  ) THEN
    v_missing := array_append(v_missing, 'asset_networks.asset_code text');
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='public' AND table_name='asset_networks'
      AND column_name='network_code' AND data_type='text'
  ) THEN
    v_missing := array_append(v_missing, 'asset_networks.network_code text');
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='public' AND table_name='asset_networks'
      AND column_name='is_enabled' AND data_type='boolean'
  ) THEN
    v_missing := array_append(v_missing, 'asset_networks.is_enabled boolean');
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='public' AND table_name='asset_networks'
      AND column_name='is_deposit_enabled' AND data_type='boolean'
  ) THEN
    v_missing := array_append(v_missing, 'asset_networks.is_deposit_enabled boolean');
  END IF;

  IF cardinality(v_missing) > 0 THEN
    RAISE EXCEPTION 'DEPOSIT_RUNTIME_CONTROLS_PREFLIGHT_FAILED: %', array_to_string(v_missing, ', ');
  END IF;

  v_function_oid := to_regprocedure('public.guard_onchain_deposit_credit_requires_kyt()');
  IF v_function_oid IS NULL THEN
    RAISE EXCEPTION 'DEPOSIT_RUNTIME_CONTROLS_PREFLIGHT_FAILED: the existing PublicAML credit guard function is missing';
  END IF;

  SELECT pg_get_userbyid(p.proowner), p.prosecdef, p.proconfig
    INTO v_function_owner, v_is_secdef, v_config
  FROM pg_proc p
  WHERE p.oid = v_function_oid;

  IF v_function_owner IS DISTINCT FROM 'postgres'
     OR v_is_secdef IS DISTINCT FROM TRUE
     OR v_config IS DISTINCT FROM ARRAY['search_path=""']::text[] THEN
    RAISE EXCEPTION 'DEPOSIT_RUNTIME_CONTROLS_PREFLIGHT_FAILED: existing KYT trigger function owner/security/search_path mismatch';
  END IF;

  SELECT count(*) INTO v_trigger_count
  FROM pg_trigger t
  WHERE t.tgrelid = 'public.onchain_deposits'::regclass
    AND t.tgname = 'trg_onchain_deposit_credit_requires_kyt'
    AND t.tgfoid = v_function_oid
    AND NOT t.tgisinternal
    AND t.tgenabled = 'O';

  IF v_trigger_count <> 1 THEN
    RAISE EXCEPTION 'DEPOSIT_RUNTIME_CONTROLS_PREFLIGHT_FAILED: exactly one enabled PublicAML deposit-credit trigger is required';
  END IF;
END;
$preflight$;

CREATE OR REPLACE FUNCTION public.deposit_credit_runtime_controls_allow(
  p_asset_code text,
  p_network_code text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_global_kill_switch boolean;
  v_asset_enabled boolean;
  v_deposit_enabled boolean;
BEGIN
  IF p_asset_code IS NULL OR pg_catalog.btrim(p_asset_code) = ''
     OR p_network_code IS NULL OR pg_catalog.btrim(p_network_code) = '' THEN
    RETURN FALSE;
  END IF;

  SELECT ps.global_kill_switch_active
    INTO v_global_kill_switch
  FROM public.platform_settings AS ps
  WHERE ps.id = 1
  FOR SHARE;

  IF NOT FOUND OR v_global_kill_switch IS DISTINCT FROM FALSE THEN
    RETURN FALSE;
  END IF;

  SELECT an.is_enabled, an.is_deposit_enabled
    INTO v_asset_enabled, v_deposit_enabled
  FROM public.asset_networks AS an
  WHERE pg_catalog.upper(pg_catalog.btrim(an.asset_code)) =
        pg_catalog.upper(pg_catalog.btrim(p_asset_code))
    AND pg_catalog.upper(pg_catalog.btrim(an.network_code)) =
        pg_catalog.upper(pg_catalog.btrim(p_network_code))
  FOR SHARE;

  IF NOT FOUND
     OR v_asset_enabled IS DISTINCT FROM TRUE
     OR v_deposit_enabled IS DISTINCT FROM TRUE THEN
    RETURN FALSE;
  END IF;

  RETURN TRUE;
END;
$function$;

ALTER FUNCTION public.deposit_credit_runtime_controls_allow(text, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.deposit_credit_runtime_controls_allow(text, text)
  FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON FUNCTION public.deposit_credit_runtime_controls_allow(text, text) IS
  'Internal final deposit-credit control: requires global kill switch open and exact enabled asset/network deposit configuration.';

DO $patch$
DECLARE
  v_function_oid oid;
  v_definition text;
  v_anchor text;
  v_replacement text;
  v_occurrences integer;
  v_marker_count integer;
BEGIN
  v_function_oid := to_regprocedure('public.guard_onchain_deposit_credit_requires_kyt()');
  IF v_function_oid IS NULL THEN
    RAISE EXCEPTION 'DEPOSIT_RUNTIME_CONTROLS_PATCH_FAILED: PublicAML guard disappeared after preflight';
  END IF;

  v_definition := pg_get_functiondef(v_function_oid);
  v_definition := replace(v_definition, E'\r\n', E'\n');
  v_marker_count := (
    length(v_definition) -
    length(replace(v_definition, 'WAYONES_DEPOSIT_RUNTIME_CONTROLS_V1', ''))
  ) / length('WAYONES_DEPOSIT_RUNTIME_CONTROLS_V1');

  IF v_marker_count = 1 THEN
    RETURN;
  ELSIF v_marker_count <> 0 THEN
    RAISE EXCEPTION 'DEPOSIT_RUNTIME_CONTROLS_PATCH_FAILED: unexpected duplicate patch marker';
  END IF;

  v_anchor := E'  IF NOT v_has_approval THEN\n'
    || E'    RAISE EXCEPTION \'ONCHAIN_KYT_APPROVAL_REQUIRED: deposit credit requires recent matching PublicAML address and transaction approvals.\'\n'
    || E'      USING ERRCODE = \'23514\';\n'
    || E'  END IF;\n\n'
    || E'  RETURN NEW;';

  v_replacement := v_anchor;
  v_replacement := replace(v_replacement, E'\n\n  RETURN NEW;', E'\n\n  -- WAYONES_DEPOSIT_RUNTIME_CONTROLS_V1\n'
    || E'  IF NOT public.deposit_credit_runtime_controls_allow(NEW.asset_symbol, NEW.network) THEN\n'
    || E'    RAISE EXCEPTION \'DEPOSIT_PROCESSING_DISABLED: global kill switch or exact asset/network deposit control is closed.\'\n'
    || E'      USING ERRCODE = \'23514\';\n'
    || E'  END IF;\n\n  RETURN NEW;');

  v_occurrences := (
    length(v_definition) - length(replace(v_definition, v_anchor, ''))
  ) / length(v_anchor);

  IF v_occurrences <> 1 THEN
    RAISE EXCEPTION 'DEPOSIT_RUNTIME_CONTROLS_PATCH_FAILED: expected exactly one known KYT approval tail, found %', v_occurrences;
  END IF;

  v_definition := replace(v_definition, v_anchor, v_replacement);
  IF position('WAYONES_DEPOSIT_RUNTIME_CONTROLS_V1' IN v_definition) = 0 THEN
    RAISE EXCEPTION 'DEPOSIT_RUNTIME_CONTROLS_PATCH_FAILED: injected marker missing';
  END IF;

  EXECUTE v_definition;
END;
$patch$;

DO $postflight$
DECLARE
  v_function_oid oid;
  v_function_definition text;
  v_owner text;
  v_is_secdef boolean;
  v_config text[];
BEGIN
  v_function_oid := to_regprocedure('public.deposit_credit_runtime_controls_allow(text,text)');
  IF v_function_oid IS NULL THEN
    RAISE EXCEPTION 'DEPOSIT_RUNTIME_CONTROLS_POSTFLIGHT_FAILED: helper function missing';
  END IF;

  SELECT pg_get_userbyid(p.proowner), p.prosecdef, p.proconfig
    INTO v_owner, v_is_secdef, v_config
  FROM pg_proc p
  WHERE p.oid = v_function_oid;

  IF v_owner IS DISTINCT FROM 'postgres'
     OR v_is_secdef IS DISTINCT FROM TRUE
     OR v_config IS DISTINCT FROM ARRAY['search_path=""']::text[]
     OR has_function_privilege('anon', v_function_oid, 'EXECUTE')
     OR has_function_privilege('authenticated', v_function_oid, 'EXECUTE')
     OR has_function_privilege('service_role', v_function_oid, 'EXECUTE') THEN
    RAISE EXCEPTION 'DEPOSIT_RUNTIME_CONTROLS_POSTFLIGHT_FAILED: helper security boundary mismatch';
  END IF;

  v_function_oid := to_regprocedure('public.guard_onchain_deposit_credit_requires_kyt()');
  v_function_definition := pg_get_functiondef(v_function_oid);

  IF position('WAYONES_DEPOSIT_RUNTIME_CONTROLS_V1' IN v_function_definition) = 0
     OR position('deposit_credit_runtime_controls_allow(NEW.asset_symbol, NEW.network)' IN v_function_definition) = 0 THEN
    RAISE EXCEPTION 'DEPOSIT_RUNTIME_CONTROLS_POSTFLIGHT_FAILED: KYT trigger does not invoke runtime control guard';
  END IF;
END;
$postflight$;

COMMIT;
