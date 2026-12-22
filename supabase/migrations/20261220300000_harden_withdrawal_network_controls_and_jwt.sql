-- Enforce exact asset/network withdrawal enablement at reservation, approval and
-- queue-claim boundaries. Also require signed service-role JWTs for all four
-- privileged withdrawal RPCs; PostgreSQL session role is not a credential.
BEGIN;

DO $preflight$
DECLARE
  v_target record;
  v_oid regprocedure;
  v_owner text;
  v_secdef boolean;
  v_config text[];
  v_definition text;
  v_network_anchor text := $anchor$v_network := CASE v_network
    WHEN 'TRON' THEN 'TRC20'
    WHEN 'ETH' THEN 'ERC20'
    WHEN 'ETHEREUM' THEN 'ERC20'
    WHEN 'BSC' THEN 'BEP20'
    WHEN 'BINANCE' THEN 'BEP20'
    ELSE v_network
  END;$anchor$;
  v_claim_anchor text := $anchor$  WITH candidates AS (
    SELECT w.id
    FROM public.onchain_withdrawals w$anchor$;
  v_legacy_pattern text := $pattern$IF[[:space:]]+auth[.]role[(][)][[:space:]]+IS[[:space:]]+DISTINCT[[:space:]]+FROM[[:space:]]+'service_role'[[:space:]]+AND[[:space:]]+current_setting[(]'role',[[:space:]]*true[)][[:space:]]+IS[[:space:]]+DISTINCT[[:space:]]+FROM[[:space:]]+'service_role'[[:space:]]+THEN$pattern$;
  v_hardened_guard text := $hardened$IF auth.role() IS DISTINCT FROM 'service_role' THEN$hardened$;
  v_legacy_count integer;
  v_hardened_count integer;
  v_marker_count integer;
  v_anchor_count integer;
BEGIN
  v_network_anchor := pg_catalog.replace(v_network_anchor, E'\r\n', E'\n');
  v_claim_anchor := pg_catalog.replace(v_claim_anchor, E'\r\n', E'\n');
  IF to_regclass('public.asset_networks') IS NULL
     OR to_regclass('public.platform_settings') IS NULL
     OR to_regclass('public.system_settings') IS NULL
     OR to_regclass('public.onchain_withdrawals') IS NULL THEN
    RAISE EXCEPTION 'WITHDRAWAL_NETWORK_GATE_PREFLIGHT_FAILED: required control or queue table missing';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='public' AND table_name='asset_networks'
      AND column_name='asset_code' AND data_type='text'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='public' AND table_name='asset_networks'
      AND column_name='network_code' AND data_type='text'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='public' AND table_name='asset_networks'
      AND column_name='is_enabled' AND data_type='boolean'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='public' AND table_name='asset_networks'
      AND column_name='is_withdrawal_enabled' AND data_type='boolean'
  ) THEN
    RAISE EXCEPTION 'WITHDRAWAL_NETWORK_GATE_PREFLIGHT_FAILED: canonical asset/network withdrawal columns are missing';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_index i
    JOIN pg_class t ON t.oid=i.indrelid
    JOIN pg_namespace n ON n.oid=t.relnamespace
    WHERE n.nspname='public'
      AND t.relname='asset_networks'
      AND i.indisunique IS TRUE
      AND i.indisvalid IS TRUE
      AND pg_get_indexdef(i.indexrelid) ILIKE '%(asset_code, network_code)%'
  ) THEN
    RAISE EXCEPTION 'WITHDRAWAL_NETWORK_GATE_PREFLIGHT_FAILED: unique asset/network registry index is missing';
  END IF;

  FOR v_target IN
    SELECT signature
    FROM (VALUES
      ('public.request_withdrawal(uuid,text,text,numeric,numeric,text,numeric)'),
      ('public.request_withdrawal_idempotent(uuid,text,text,numeric,numeric,text,numeric,text)'),
      ('public.claim_pending_withdrawals(integer,text)'),
      ('public.approve_withdrawal(uuid,uuid)')
    ) AS targets(signature)
  LOOP
    v_oid := to_regprocedure(v_target.signature);
    IF v_oid IS NULL THEN
      RAISE EXCEPTION 'WITHDRAWAL_NETWORK_GATE_PREFLIGHT_FAILED: required RPC missing: %', v_target.signature;
    END IF;

    SELECT pg_get_userbyid(p.proowner), p.prosecdef, p.proconfig
      INTO v_owner, v_secdef, v_config
    FROM pg_proc p
    WHERE p.oid=v_oid;

    IF v_owner IS DISTINCT FROM 'postgres'
       OR v_secdef IS DISTINCT FROM TRUE
       OR v_config IS NULL
       OR NOT (v_config @> ARRAY['search_path=""']::text[])
       OR NOT has_function_privilege('service_role',v_oid,'EXECUTE')
       OR has_function_privilege('anon',v_oid,'EXECUTE')
       OR has_function_privilege('authenticated',v_oid,'EXECUTE') THEN
      RAISE EXCEPTION 'WITHDRAWAL_NETWORK_GATE_PREFLIGHT_FAILED: owner/security/search_path/ACL mismatch: %', v_target.signature;
    END IF;

    v_definition := pg_get_functiondef(v_oid);
    v_definition := pg_catalog.replace(v_definition, E'\r\n', E'\n');
    v_legacy_count := regexp_count(v_definition,v_legacy_pattern);
    v_hardened_count := (
      length(v_definition)-length(replace(v_definition,v_hardened_guard,''))
    )/length(v_hardened_guard);

    IF NOT ((v_legacy_count=1 AND v_hardened_count=0)
         OR (v_legacy_count=0 AND v_hardened_count=1)) THEN
      RAISE EXCEPTION 'WITHDRAWAL_NETWORK_GATE_PREFLIGHT_FAILED: unexpected JWT guard in % (legacy %, hardened %)',
        v_target.signature,v_legacy_count,v_hardened_count;
    END IF;
  END LOOP;

  v_oid := 'public.request_withdrawal_idempotent(uuid,text,text,numeric,numeric,text,numeric,text)'::regprocedure;
  v_definition := pg_get_functiondef(v_oid);
    v_definition := pg_catalog.replace(v_definition, E'\r\n', E'\n');
  IF position('request_withdrawal(' in v_definition)=0 THEN
    RAISE EXCEPTION 'WITHDRAWAL_NETWORK_GATE_PREFLIGHT_FAILED: idempotent wrapper no longer delegates to canonical request_withdrawal';
  END IF;

  v_oid := 'public.request_withdrawal(uuid,text,text,numeric,numeric,text,numeric)'::regprocedure;
  v_definition := pg_get_functiondef(v_oid);
    v_definition := pg_catalog.replace(v_definition, E'\r\n', E'\n');
  v_marker_count := (
    length(v_definition)-length(replace(v_definition,'WAYONES_WITHDRAWAL_NETWORK_REGISTRY_V1',''))
  )/length('WAYONES_WITHDRAWAL_NETWORK_REGISTRY_V1');
  v_anchor_count := (
    length(v_definition)-length(replace(v_definition,v_network_anchor,''))
  )/length(v_network_anchor);
  IF v_marker_count>1 OR (v_marker_count=0 AND v_anchor_count<>1) THEN
    RAISE EXCEPTION 'WITHDRAWAL_NETWORK_GATE_PREFLIGHT_FAILED: request_withdrawal normalization anchor mismatch';
  END IF;

  v_oid := 'public.claim_pending_withdrawals(integer,text)'::regprocedure;
  v_definition := pg_get_functiondef(v_oid);
    v_definition := pg_catalog.replace(v_definition, E'\r\n', E'\n');
  v_marker_count := (
    length(v_definition)-length(replace(v_definition,'WAYONES_WITHDRAWAL_CLAIM_NETWORK_REGISTRY_V1',''))
  )/length('WAYONES_WITHDRAWAL_CLAIM_NETWORK_REGISTRY_V1');
  v_anchor_count := (
    length(v_definition)-length(replace(v_definition,v_claim_anchor,''))
  )/length(v_claim_anchor);
  IF v_marker_count>1 OR (v_marker_count=0 AND v_anchor_count<>1) THEN
    RAISE EXCEPTION 'WITHDRAWAL_NETWORK_GATE_PREFLIGHT_FAILED: withdrawal queue candidate anchor mismatch';
  END IF;

  v_oid := 'public.approve_withdrawal(uuid,uuid)'::regprocedure;
  v_definition := pg_get_functiondef(v_oid);
    v_definition := pg_catalog.replace(v_definition, E'\r\n', E'\n');
  v_marker_count := (
    length(v_definition)-length(replace(v_definition,'WAYONES_WITHDRAWAL_APPROVAL_NETWORK_GATE_V1',''))
  )/length('WAYONES_WITHDRAWAL_APPROVAL_NETWORK_GATE_V1');
  IF position('WAYONES_WITHDRAWAL_ADMIN_PAIR_IDENTITY_TOTALS_V1' in v_definition)=0
     OR position('public.is_active_full_admin_actor(p_admin_id)' in v_definition)=0
     OR position('support_admin_grants' in v_definition)=0
     OR position('acquire_support_admin_actor_lock(p_admin_id)' in v_definition)=0
     OR v_marker_count>1 THEN
    RAISE EXCEPTION 'WITHDRAWAL_NETWORK_GATE_PREFLIGHT_FAILED: approve_withdrawal must first have the canonical full-admin boundary';
  END IF;
END;
$preflight$;

DO $apply_network_patch$
DECLARE
  v_target record;
  v_oid regprocedure;
  v_definition text;
  v_updated text;
  v_legacy_pattern text := $pattern$IF[[:space:]]+auth[.]role[(][)][[:space:]]+IS[[:space:]]+DISTINCT[[:space:]]+FROM[[:space:]]+'service_role'[[:space:]]+AND[[:space:]]+current_setting[(]'role',[[:space:]]*true[)][[:space:]]+IS[[:space:]]+DISTINCT[[:space:]]+FROM[[:space:]]+'service_role'[[:space:]]+THEN$pattern$;
  v_hardened_guard text := $hardened$IF auth.role() IS DISTINCT FROM 'service_role' THEN$hardened$;
  v_network_anchor text := $anchor$v_network := CASE v_network
    WHEN 'TRON' THEN 'TRC20'
    WHEN 'ETH' THEN 'ERC20'
    WHEN 'ETHEREUM' THEN 'ERC20'
    WHEN 'BSC' THEN 'BEP20'
    WHEN 'BINANCE' THEN 'BEP20'
    ELSE v_network
  END;$anchor$;
  v_network_patch text := $patch$
  -- WAYONES_WITHDRAWAL_NETWORK_REGISTRY_V1
  PERFORM 1
  FROM public.asset_networks AS an
  WHERE pg_catalog.upper(pg_catalog.btrim(an.asset_code)) = v_asset
    AND pg_catalog.upper(pg_catalog.btrim(an.network_code)) = v_network
    AND an.is_enabled IS TRUE
    AND an.is_withdrawal_enabled IS TRUE
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Withdrawal is disabled for this asset/network or its registry entry is unavailable'
      USING ERRCODE = 'P0001';
  END IF;
$patch$;
  v_claim_anchor text := $anchor$  WITH candidates AS (
    SELECT w.id
    FROM public.onchain_withdrawals w$anchor$;
  v_claim_patch text := $patch$  WITH eligible_networks AS MATERIALIZED (
    SELECT
      pg_catalog.upper(pg_catalog.btrim(an.asset_code)) AS asset_code,
      pg_catalog.upper(pg_catalog.btrim(an.network_code)) AS network_code
    FROM public.asset_networks AS an
    WHERE an.is_enabled IS TRUE
      AND an.is_withdrawal_enabled IS TRUE
    FOR SHARE
  ),
  candidates AS (
    SELECT w.id
    FROM public.onchain_withdrawals w
    JOIN eligible_networks AS en
      ON en.asset_code = pg_catalog.upper(pg_catalog.btrim(w.asset_symbol))
     AND en.network_code = pg_catalog.upper(pg_catalog.btrim(w.network))$patch$;
  v_approval_anchor text := '  -- WAYONES_WITHDRAWAL_ADMIN_PAIR_IDENTITY_TOTALS_V1';
  v_approval_patch text := $patch$  -- WAYONES_WITHDRAWAL_ADMIN_PAIR_IDENTITY_TOTALS_V1
  -- WAYONES_WITHDRAWAL_APPROVAL_NETWORK_GATE_V1
  PERFORM 1
  FROM public.platform_settings AS ps
  WHERE ps.id = 1
    AND ps.global_kill_switch_active IS FALSE
    AND ps.withdrawals_enabled IS TRUE
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Platform withdrawal controls are closed or unavailable'
      USING ERRCODE = 'P0001';
  END IF;

  PERFORM 1
  FROM public.system_settings AS ss
  WHERE ss.key = 'prevent_withdrawals'
    AND ss.value IS NOT NULL
    AND pg_catalog.jsonb_typeof(ss.value) IN ('boolean','string')
    AND ss.value #>> '{}' = 'false'
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'System withdrawal pause is active or unavailable'
      USING ERRCODE = 'P0001';
  END IF;

  PERFORM 1
  FROM public.system_settings AS ss
  WHERE ss.key = 'emergency_mode'
    AND ss.value IS NOT NULL
    AND pg_catalog.jsonb_typeof(ss.value) IN ('boolean','string')
    AND ss.value #>> '{}' = 'false'
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Emergency withdrawal pause is active or unavailable'
      USING ERRCODE = 'P0001';
  END IF;

  IF pg_catalog.upper(pg_catalog.btrim(v_onchain.asset_symbol)) IN ('BTC','LTC') THEN
    PERFORM 1
    FROM public.platform_settings AS ps
    WHERE ps.id = 1
      AND ps.utxo_withdrawals_enabled IS TRUE
    FOR SHARE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'BTC/LTC withdrawals are disabled by the UTXO platform control'
        USING ERRCODE = 'P0001';
    END IF;
  END IF;

  PERFORM 1
  FROM public.asset_networks AS an
  WHERE pg_catalog.upper(pg_catalog.btrim(an.asset_code)) =
        pg_catalog.upper(pg_catalog.btrim(v_onchain.asset_symbol))
    AND pg_catalog.upper(pg_catalog.btrim(an.network_code)) =
        pg_catalog.upper(pg_catalog.btrim(v_onchain.network))
    AND an.is_enabled IS TRUE
    AND an.is_withdrawal_enabled IS TRUE
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Withdrawal is disabled for this asset/network or its registry entry is unavailable'
      USING ERRCODE = 'P0001';
  END IF;$patch$;
  v_marker_count integer;
  v_anchor_count integer;
BEGIN
  v_network_anchor := pg_catalog.replace(v_network_anchor, E'\r\n', E'\n');
  v_claim_anchor := pg_catalog.replace(v_claim_anchor, E'\r\n', E'\n');
  v_network_patch := pg_catalog.replace(v_network_patch, E'\r\n', E'\n');
  v_claim_patch := pg_catalog.replace(v_claim_patch, E'\r\n', E'\n');
  v_approval_patch := pg_catalog.replace(v_approval_patch, E'\r\n', E'\n');
  -- Replace session-role fallback with signed service-role JWT verification.
  FOR v_target IN
    SELECT signature
    FROM (VALUES
      ('public.request_withdrawal(uuid,text,text,numeric,numeric,text,numeric)'),
      ('public.request_withdrawal_idempotent(uuid,text,text,numeric,numeric,text,numeric,text)'),
      ('public.claim_pending_withdrawals(integer,text)'),
      ('public.approve_withdrawal(uuid,uuid)')
    ) AS targets(signature)
  LOOP
    v_oid := to_regprocedure(v_target.signature);
    v_definition := pg_get_functiondef(v_oid);
    v_definition := pg_catalog.replace(v_definition, E'\r\n', E'\n');
    IF regexp_count(v_definition,v_legacy_pattern)=1 THEN
      v_definition := regexp_replace(v_definition,v_legacy_pattern,v_hardened_guard,'g');
      EXECUTE v_definition;
    END IF;
  END LOOP;

  -- Request-time network gate, before balance reservation and ledger writes.
  v_oid := 'public.request_withdrawal(uuid,text,text,numeric,numeric,text,numeric)'::regprocedure;
  v_definition := pg_get_functiondef(v_oid);
    v_definition := pg_catalog.replace(v_definition, E'\r\n', E'\n');
  IF position('WAYONES_WITHDRAWAL_NETWORK_REGISTRY_V1' in v_definition)=0 THEN
    v_anchor_count := (
      length(v_definition)-length(replace(v_definition,v_network_anchor,'')))/length(v_network_anchor);
    IF v_anchor_count<>1 THEN
      RAISE EXCEPTION 'WITHDRAWAL_NETWORK_GATE_PATCH_FAILED: request normalization anchor changed';
    END IF;
    v_updated := replace(v_definition,v_network_anchor,v_network_anchor || E'\n' || v_network_patch);
    EXECUTE v_updated;
  END IF;

  -- Queue claims are restricted to enabled asset/network rows. The materialized
  -- CTE takes FOR SHARE locks so an admin disable cannot race the claim commit.
  v_oid := 'public.claim_pending_withdrawals(integer,text)'::regprocedure;
  v_definition := pg_get_functiondef(v_oid);
    v_definition := pg_catalog.replace(v_definition, E'\r\n', E'\n');
  IF position('WAYONES_WITHDRAWAL_CLAIM_NETWORK_REGISTRY_V1' in v_definition)=0 THEN
    v_anchor_count := (
      length(v_definition)-length(replace(v_definition,v_claim_anchor,'')))/length(v_claim_anchor);
    IF v_anchor_count<>1 THEN
      RAISE EXCEPTION 'WITHDRAWAL_NETWORK_GATE_PATCH_FAILED: queue candidate anchor changed';
    END IF;
    v_updated := replace(v_definition,v_claim_anchor,v_claim_patch);
    v_updated := replace(v_updated,'  WITH eligible_networks AS MATERIALIZED (','  -- WAYONES_WITHDRAWAL_CLAIM_NETWORK_REGISTRY_V1' || E'\n' || '  WITH eligible_networks AS MATERIALIZED (');
    EXECUTE v_updated;
  END IF;

  -- Approval cannot queue a withdrawal while global, system or exact network
  -- controls are closed. This runs after the full-admin identity lock/check.
  v_oid := 'public.approve_withdrawal(uuid,uuid)'::regprocedure;
  v_definition := pg_get_functiondef(v_oid);
    v_definition := pg_catalog.replace(v_definition, E'\r\n', E'\n');
  IF position('WAYONES_WITHDRAWAL_APPROVAL_NETWORK_GATE_V1' in v_definition)=0 THEN
    v_anchor_count := (
      length(v_definition)-length(replace(v_definition,v_approval_anchor,'')))/length(v_approval_anchor);
    IF v_anchor_count<>1 THEN
      RAISE EXCEPTION 'WITHDRAWAL_NETWORK_GATE_PATCH_FAILED: approval identity marker changed';
    END IF;
    v_updated := replace(v_definition,v_approval_anchor,v_approval_patch);
    EXECUTE v_updated;
  END IF;
END;
$apply_network_patch$;

DO $postflight$
DECLARE
  v_signature regprocedure;
  v_target record;
  v_definition text;
  v_hardened_count integer;
  v_hardened_guard text := $hardened$IF auth.role() IS DISTINCT FROM 'service_role' THEN$hardened$;
BEGIN
  FOR v_target IN
    SELECT signature
    FROM (VALUES
      ('public.request_withdrawal(uuid,text,text,numeric,numeric,text,numeric)'),
      ('public.request_withdrawal_idempotent(uuid,text,text,numeric,numeric,text,numeric,text)'),
      ('public.claim_pending_withdrawals(integer,text)'),
      ('public.approve_withdrawal(uuid,uuid)')
    ) AS targets(signature)
  LOOP
    v_signature := to_regprocedure(v_target.signature);
    v_definition := pg_get_functiondef(v_signature);
    v_hardened_count := (length(v_definition)-length(replace(v_definition,v_hardened_guard,'')))/length(v_hardened_guard);
    IF v_hardened_count <> 1
       OR position('current_setting(''role'', true)' in v_definition)>0
       OR NOT has_function_privilege('service_role',v_signature,'EXECUTE')
       OR has_function_privilege('anon',v_signature,'EXECUTE')
       OR has_function_privilege('authenticated',v_signature,'EXECUTE') THEN
      RAISE EXCEPTION 'WITHDRAWAL_NETWORK_GATE_POSTFLIGHT_FAILED: JWT/ACL mismatch: %',v_target.signature;
    END IF;
  END LOOP;

  v_signature := 'public.request_withdrawal(uuid,text,text,numeric,numeric,text,numeric)'::regprocedure;
  v_definition := pg_get_functiondef(v_signature);
  IF position('WAYONES_WITHDRAWAL_NETWORK_REGISTRY_V1' in v_definition)=0
     OR position('an.is_withdrawal_enabled IS TRUE' in v_definition)=0
     OR position('FOR SHARE' in v_definition)=0 THEN
    RAISE EXCEPTION 'WITHDRAWAL_NETWORK_GATE_POSTFLIGHT_FAILED: request-time asset/network gate missing';
  END IF;

  v_signature := 'public.claim_pending_withdrawals(integer,text)'::regprocedure;
  v_definition := pg_get_functiondef(v_signature);
  IF position('WAYONES_WITHDRAWAL_CLAIM_NETWORK_REGISTRY_V1' in v_definition)=0
     OR position('eligible_networks AS MATERIALIZED' in v_definition)=0
     OR position('an.is_withdrawal_enabled IS TRUE' in v_definition)=0 THEN
    RAISE EXCEPTION 'WITHDRAWAL_NETWORK_GATE_POSTFLIGHT_FAILED: queue network filter missing';
  END IF;

  v_signature := 'public.approve_withdrawal(uuid,uuid)'::regprocedure;
  v_definition := pg_get_functiondef(v_signature);
  IF position('WAYONES_WITHDRAWAL_APPROVAL_NETWORK_GATE_V1' in v_definition)=0
     OR position('public.is_active_full_admin_actor(p_admin_id)' in v_definition)=0
     OR position('support_admin_grants' in v_definition)=0
     OR position('an.is_withdrawal_enabled IS TRUE' in v_definition)=0 THEN
    RAISE EXCEPTION 'WITHDRAWAL_NETWORK_GATE_POSTFLIGHT_FAILED: approval gate or full-admin boundary missing';
  END IF;
END;
$postflight$;

COMMIT;
