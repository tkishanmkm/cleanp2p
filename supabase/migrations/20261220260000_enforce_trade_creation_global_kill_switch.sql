-- Enforce the canonical platform kill switch inside the authenticated
-- P2P escrow-creation RPC. This protects direct PostgREST callers as well as
-- web routes, while preserving the existing prevent_new_trades/emergency_mode
-- policy checks and the existing authenticated/service_role ACL.
BEGIN;

DO $preflight$
DECLARE
  v_oid oid;
  v_owner text;
  v_secdef boolean;
  v_config text[];
  v_definition text;
  v_marker_count integer;
  v_anchor_count integer;
BEGIN
  IF to_regclass('public.platform_settings') IS NULL THEN
    RAISE EXCEPTION 'TRADE_GLOBAL_KILL_SWITCH_PREFLIGHT_FAILED: platform_settings table missing';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='public'
      AND table_name='platform_settings'
      AND column_name='id'
      AND data_type='integer'
  ) THEN
    RAISE EXCEPTION 'TRADE_GLOBAL_KILL_SWITCH_PREFLIGHT_FAILED: platform_settings.id must be integer';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='public'
      AND table_name='platform_settings'
      AND column_name='global_kill_switch_active'
      AND data_type='boolean'
  ) THEN
    RAISE EXCEPTION 'TRADE_GLOBAL_KILL_SWITCH_PREFLIGHT_FAILED: global_kill_switch_active must be boolean';
  END IF;

  v_oid := to_regprocedure(
    'public.initiate_trade_with_escrow(text,numeric,numeric,text,numeric,text,text,text,uuid)'
  );
  IF v_oid IS NULL THEN
    RAISE EXCEPTION 'TRADE_GLOBAL_KILL_SWITCH_PREFLIGHT_FAILED: canonical initiate_trade_with_escrow signature missing';
  END IF;

  SELECT pg_get_userbyid(p.proowner), p.prosecdef, p.proconfig
    INTO v_owner, v_secdef, v_config
  FROM pg_proc p
  WHERE p.oid = v_oid;

  IF v_owner IS DISTINCT FROM 'postgres'
     OR v_secdef IS DISTINCT FROM TRUE
     OR v_config IS DISTINCT FROM ARRAY['search_path=""']::text[]
     OR NOT has_function_privilege('authenticated', v_oid, 'EXECUTE')
     OR NOT has_function_privilege('service_role', v_oid, 'EXECUTE')
     OR has_function_privilege('anon', v_oid, 'EXECUTE') THEN
    RAISE EXCEPTION 'TRADE_GLOBAL_KILL_SWITCH_PREFLIGHT_FAILED: function owner, SECURITY DEFINER, search_path or ACL mismatch';
  END IF;

  v_definition := pg_get_functiondef(v_oid);
  v_marker_count := (
    length(v_definition) -
    length(replace(v_definition, 'WAYONES_TRADE_GLOBAL_KILL_SWITCH_V1', ''))
  ) / length('WAYONES_TRADE_GLOBAL_KILL_SWITCH_V1');
  v_anchor_count := (
    length(v_definition) -
    length(replace(v_definition, '    IF v_emergency_mode THEN', ''))
  ) / length('    IF v_emergency_mode THEN');

  IF v_marker_count > 1 OR (v_marker_count = 0 AND v_anchor_count <> 1) THEN
    RAISE EXCEPTION 'TRADE_GLOBAL_KILL_SWITCH_PREFLIGHT_FAILED: exact emergency-mode insertion anchor mismatch';
  END IF;
END;
$preflight$;

DO $patch$
DECLARE
  v_oid oid;
  v_definition text;
  v_anchor text := E'    IF v_emergency_mode THEN';
  v_replacement text := E'    -- WAYONES_TRADE_GLOBAL_KILL_SWITCH_V1\n'
    || E'    PERFORM 1\n'
    || E'    FROM public.platform_settings AS ps\n'
    || E'    WHERE ps.id = 1\n'
    || E'      AND ps.global_kill_switch_active IS FALSE\n'
    || E'    FOR SHARE;\n'
    || E'    IF NOT FOUND THEN\n'
    || E'        RAISE EXCEPTION \'PLATFORM_GLOBAL_KILL_SWITCH_ACTIVE: new P2P trades are disabled until the canonical platform kill switch is explicitly opened.\'\n'
    || E'            USING ERRCODE = \'P0001\', DETAIL = \'PLATFORM_GLOBAL_KILL_SWITCH_ACTIVE\';\n'
    || E'    END IF;\n\n'
    || E'    IF v_emergency_mode THEN';
  v_marker_count integer;
  v_anchor_count integer;
BEGIN
  v_oid := to_regprocedure(
    'public.initiate_trade_with_escrow(text,numeric,numeric,text,numeric,text,text,text,uuid)'
  );
  v_definition := pg_get_functiondef(v_oid);

  v_marker_count := (
    length(v_definition) -
    length(replace(v_definition, 'WAYONES_TRADE_GLOBAL_KILL_SWITCH_V1', ''))
  ) / length('WAYONES_TRADE_GLOBAL_KILL_SWITCH_V1');

  IF v_marker_count = 1 THEN
    NULL;
  ELSIF v_marker_count <> 0 THEN
    RAISE EXCEPTION 'TRADE_GLOBAL_KILL_SWITCH_PATCH_FAILED: duplicate marker found';
  ELSE
    v_anchor_count := (
      length(v_definition) -
      length(replace(v_definition, v_anchor, ''))
    ) / length(v_anchor);

    IF v_anchor_count <> 1 THEN
      RAISE EXCEPTION 'TRADE_GLOBAL_KILL_SWITCH_PATCH_FAILED: expected one exact emergency-mode anchor, found %', v_anchor_count;
    END IF;

    v_definition := replace(v_definition, v_anchor, v_replacement);
    IF position('WAYONES_TRADE_GLOBAL_KILL_SWITCH_V1' IN v_definition) = 0 THEN
      RAISE EXCEPTION 'TRADE_GLOBAL_KILL_SWITCH_PATCH_FAILED: marker was not injected';
    END IF;

    EXECUTE v_definition;
  END IF;
END;
$patch$;

DO $postflight$
DECLARE
  v_oid oid;
  v_owner text;
  v_secdef boolean;
  v_config text[];
  v_definition text;
BEGIN
  v_oid := to_regprocedure(
    'public.initiate_trade_with_escrow(text,numeric,numeric,text,numeric,text,text,text,uuid)'
  );
  IF v_oid IS NULL THEN
    RAISE EXCEPTION 'TRADE_GLOBAL_KILL_SWITCH_POSTFLIGHT_FAILED: function missing';
  END IF;

  SELECT pg_get_userbyid(p.proowner), p.prosecdef, p.proconfig
    INTO v_owner, v_secdef, v_config
  FROM pg_proc p
  WHERE p.oid = v_oid;

  IF v_owner IS DISTINCT FROM 'postgres'
     OR v_secdef IS DISTINCT FROM TRUE
     OR v_config IS DISTINCT FROM ARRAY['search_path=""']::text[]
     OR NOT has_function_privilege('authenticated', v_oid, 'EXECUTE')
     OR NOT has_function_privilege('service_role', v_oid, 'EXECUTE')
     OR has_function_privilege('anon', v_oid, 'EXECUTE') THEN
    RAISE EXCEPTION 'TRADE_GLOBAL_KILL_SWITCH_POSTFLIGHT_FAILED: function security boundary or ACL changed';
  END IF;

  v_definition := pg_get_functiondef(v_oid);
  IF position('WAYONES_TRADE_GLOBAL_KILL_SWITCH_V1' IN v_definition) = 0
     OR position('ps.global_kill_switch_active IS FALSE' IN v_definition) = 0
     OR position('FOR SHARE' IN v_definition) = 0 THEN
    RAISE EXCEPTION 'TRADE_GLOBAL_KILL_SWITCH_POSTFLIGHT_FAILED: fail-closed locked switch check missing';
  END IF;
END;
$postflight$;

COMMIT;
