BEGIN;

CREATE OR REPLACE FUNCTION public.get_user_p2p_trade_capacity(p_user_id uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_auth_uid uuid := auth.uid();
  v_role text := COALESCE(
    NULLIF(auth.role(), ''),
    NULLIF(NULLIF(pg_catalog.current_setting('role', true), 'none'), ''),
    current_user
  );
  v_target uuid := COALESCE(p_user_id, v_auth_uid);
  v_max integer := 3;
  v_active_ids text[] := '{}'::text[];
  v_count integer := 0;
BEGIN
  IF v_target IS NULL THEN
    RAISE EXCEPTION 'Authentication or target user identifier required.'
      USING ERRCODE = '42501';
  END IF;

  IF v_role = 'authenticated' THEN
    IF v_auth_uid IS NULL OR v_target IS DISTINCT FROM v_auth_uid THEN
      RAISE EXCEPTION 'Unauthorized: cannot inspect another user trade capacity.'
        USING ERRCODE = '42501';
    END IF;
  ELSIF v_role NOT IN ('service_role', 'postgres') THEN
    RAISE EXCEPTION 'Authenticated or trusted database role required.'
      USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(
    array_agg(
      COALESCE(NULLIF(t.public_id, ''), t.id::text)
      ORDER BY t.created_at DESC
    ),
    '{}'::text[]
  )
    INTO v_active_ids
  FROM public.trades AS t
  WHERE (t.buyer_id::text = v_target::text OR t.seller_id::text = v_target::text)
    AND NOT public.p2p_is_trade_consistently_terminal(
      t.status::text,
      t.escrow_status::text,
      COALESCE(t.is_disputed, false),
      t.id
    );

  v_count := COALESCE(pg_catalog.cardinality(v_active_ids), 0);

  RETURN pg_catalog.jsonb_build_object(
    'user_id', v_target,
    'active_count', v_count,
    'max_active_trades', v_max,
    'remaining_slots', GREATEST(0, v_max - v_count),
    'capacity_reached', v_count >= v_max,
    'active_trade_ids', pg_catalog.to_jsonb(v_active_ids)
  );
END;
$function$;

-- Capacity and reputation are read through authenticated server routes using
-- the service-role client. The browser does not need arbitrary RPC execution.
REVOKE ALL ON FUNCTION public.get_user_p2p_trade_capacity(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_user_p2p_trade_capacity(uuid) TO service_role;

-- The 30-day reputation RPC is directly callable only for the caller's own
-- identity (or trusted service/database roles). Its internal trigger caller
-- must also evaluate the counterparty, but only while a database trigger is
-- on-stack. Preserve that narrowly scoped internal path.
DO $migration$
DECLARE
  v_signature regprocedure := 'public.compute_user_p2p_30d_reputation(uuid)'::regprocedure;
  v_definition text;
  -- Support the two reviewed definitions: the original local P2P function
  -- and the production self-scoped version introduced after that migration.
  -- Exactly one declaration anchor and the exact old identity guard must match.
  v_legacy_declare_anchor text := $anchor$DECLARE
  v_now timestamptz := pg_catalog.clock_timestamp();$anchor$;
  v_legacy_declare_patch text := $patch$DECLARE
  v_caller_id uuid := auth.uid();
  v_role text := COALESCE(
    NULLIF(auth.role(), ''),
    NULLIF(NULLIF(pg_catalog.current_setting('role', true), 'none'), ''),
    current_user
  );
  v_now timestamptz := pg_catalog.clock_timestamp();$patch$;
  v_production_declare_anchor text := $anchor$DECLARE
  v_caller_id uuid := (SELECT auth.uid());
  v_role text := COALESCE(
    NULLIF((SELECT auth.role()), ''),
    NULLIF(pg_catalog.current_setting('role', true), ''),
    current_user
  );
  v_now timestamptz := pg_catalog.clock_timestamp();$anchor$;
  v_production_declare_patch text := $patch$DECLARE
  v_caller_id uuid := (SELECT auth.uid());
  v_role text := COALESCE(
    NULLIF((SELECT auth.role()), ''),
    NULLIF(NULLIF(pg_catalog.current_setting('role', true), 'none'), ''),
    current_user
  );
  v_now timestamptz := pg_catalog.clock_timestamp();$patch$;
  -- The legacy function has only the null-ID guard. The deployed
  -- self-scoped generation also has a second role/UID guard; replace both
  -- blocks together so its old self-only predicate cannot survive.
  v_legacy_identity_anchor text := $anchor$  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'User ID required' USING ERRCODE = '22023';
  END IF;$anchor$;
  v_legacy_identity_patch text := $patch$  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'User ID required' USING ERRCODE = '22023';
  END IF;

  -- WAYONES_P2P_REPUTATION_CALLER_BOUNDARY_V1
  IF v_role = 'authenticated' THEN
    IF v_caller_id IS NULL
       OR (
         v_caller_id IS DISTINCT FROM p_user_id
         AND pg_catalog.pg_trigger_depth() = 0
       ) THEN
      RAISE EXCEPTION 'Cannot inspect another user P2P reputation.'
        USING ERRCODE = '42501';
    END IF;
  ELSIF v_role NOT IN ('service_role', 'postgres') THEN
    RAISE EXCEPTION 'Authenticated or trusted database role required.'
      USING ERRCODE = '42501';
  END IF;$patch$;
  v_production_identity_anchor text := $anchor$  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'User ID required' USING ERRCODE = '22023';
  END IF;

  IF v_role NOT IN ('service_role', 'postgres')
     AND (v_caller_id IS NULL OR v_caller_id IS DISTINCT FROM p_user_id) THEN
    RAISE EXCEPTION 'Cannot inspect another user P2P reputation.'
      USING ERRCODE = '42501';
  END IF;$anchor$;
  v_production_identity_patch text := $patch$  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'User ID required' USING ERRCODE = '22023';
  END IF;

  -- WAYONES_P2P_REPUTATION_CALLER_BOUNDARY_V1
  IF v_role = 'authenticated' THEN
    IF v_caller_id IS NULL
       OR (
         v_caller_id IS DISTINCT FROM p_user_id
         AND pg_catalog.pg_trigger_depth() = 0
       ) THEN
      RAISE EXCEPTION 'Cannot inspect another user P2P reputation.'
        USING ERRCODE = '42501';
    END IF;
  ELSIF v_role NOT IN ('service_role', 'postgres') THEN
    RAISE EXCEPTION 'Authenticated or trusted database role required.'
      USING ERRCODE = '42501';
  END IF;$patch$;
  v_legacy_declare_count integer;
  v_production_declare_count integer;
  v_legacy_identity_count integer;
  v_production_identity_count integer;
BEGIN
  SELECT pg_catalog.pg_get_functiondef(v_signature)
    INTO v_definition;
  v_definition := pg_catalog.replace(v_definition, E'\r\n', E'\n');
  v_legacy_declare_anchor := pg_catalog.replace(v_legacy_declare_anchor, E'\r\n', E'\n');
  v_legacy_declare_patch := pg_catalog.replace(v_legacy_declare_patch, E'\r\n', E'\n');
  v_production_declare_anchor := pg_catalog.replace(v_production_declare_anchor, E'\r\n', E'\n');
  v_production_declare_patch := pg_catalog.replace(v_production_declare_patch, E'\r\n', E'\n');
  v_legacy_identity_anchor := pg_catalog.replace(v_legacy_identity_anchor, E'\r\n', E'\n');
  v_legacy_identity_patch := pg_catalog.replace(v_legacy_identity_patch, E'\r\n', E'\n');
  v_production_identity_anchor := pg_catalog.replace(v_production_identity_anchor, E'\r\n', E'\n');
  v_production_identity_patch := pg_catalog.replace(v_production_identity_patch, E'\r\n', E'\n');

  IF pg_catalog.strpos(v_definition, 'WAYONES_P2P_REPUTATION_CALLER_BOUNDARY_V1') > 0 THEN
    NULL;
  ELSE
    v_legacy_declare_count := (
      pg_catalog.length(v_definition)
      - pg_catalog.length(pg_catalog.replace(v_definition, v_legacy_declare_anchor, ''))
    ) / pg_catalog.length(v_legacy_declare_anchor);
    v_production_declare_count := (
      pg_catalog.length(v_definition)
      - pg_catalog.length(pg_catalog.replace(v_definition, v_production_declare_anchor, ''))
    ) / pg_catalog.length(v_production_declare_anchor);
    v_legacy_identity_count := (
      pg_catalog.length(v_definition)
      - pg_catalog.length(pg_catalog.replace(v_definition, v_legacy_identity_anchor, ''))
    ) / pg_catalog.length(v_legacy_identity_anchor);
    v_production_identity_count := (
      pg_catalog.length(v_definition)
      - pg_catalog.length(pg_catalog.replace(v_definition, v_production_identity_anchor, ''))
    ) / pg_catalog.length(v_production_identity_anchor);

    IF v_legacy_declare_count + v_production_declare_count <> 1
       OR (
         v_legacy_declare_count = 1
         AND (v_legacy_identity_count <> 1 OR v_production_identity_count <> 0)
       )
       OR (
         v_production_declare_count = 1
         AND (v_production_identity_count <> 1 OR v_legacy_identity_count <> 1)
       ) THEN
      RAISE EXCEPTION 'P2P_REPUTATION_CALLER_BOUNDARY_PREFLIGHT_FAILED: declaration/identity anchor counts legacy declaration %, production declaration %, legacy identity %, production identity %', v_legacy_declare_count, v_production_declare_count, v_legacy_identity_count, v_production_identity_count;
    END IF;

    IF v_legacy_declare_count = 1 THEN
      v_definition := pg_catalog.replace(v_definition, v_legacy_declare_anchor, v_legacy_declare_patch);
      v_definition := pg_catalog.replace(v_definition, v_legacy_identity_anchor, v_legacy_identity_patch);
    ELSE
      v_definition := pg_catalog.replace(v_definition, v_production_declare_anchor, v_production_declare_patch);
      v_definition := pg_catalog.replace(v_definition, v_production_identity_anchor, v_production_identity_patch);
    END IF;
    EXECUTE v_definition;
  END IF;
END;
$migration$;

-- Reputation is consumed by the authenticated safety-status API through its
-- service-role client and by postgres-owned trigger functions. Do not expose
-- a separately callable SECURITY DEFINER reputation oracle to browser roles.
REVOKE ALL ON FUNCTION public.compute_user_p2p_30d_reputation(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.compute_user_p2p_30d_reputation(uuid) TO service_role;

-- Verify the browser-facing RPC boundary and preserved trusted trigger helpers.
DO $postflight$
DECLARE
  v_rep_definition text;
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_proc p
    WHERE p.oid = pg_catalog.to_regprocedure('public.get_user_p2p_trade_capacity(uuid)')
      AND pg_catalog.pg_get_userbyid(p.proowner) = 'postgres'
      AND p.prosecdef IS TRUE
      AND COALESCE(p.proconfig, ARRAY[]::text[]) @> ARRAY['search_path=""']
      AND pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE')
      AND NOT pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE')
      AND NOT pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE')
  ) THEN
    RAISE EXCEPTION 'P2P_CAPACITY_RPC_POSTFLIGHT_OWNER_PATH_OR_ACL_FAILED';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_proc p
    WHERE p.oid = pg_catalog.to_regprocedure('public.compute_user_p2p_30d_reputation(uuid)')
      AND pg_catalog.pg_get_userbyid(p.proowner) = 'postgres'
      AND p.prosecdef IS TRUE
      AND COALESCE(p.proconfig, ARRAY[]::text[]) @> ARRAY['search_path=""']
      AND pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE')
      AND NOT pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE')
      AND NOT pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE')
  ) THEN
    RAISE EXCEPTION 'P2P_REPUTATION_RPC_POSTFLIGHT_OWNER_PATH_OR_ACL_FAILED';
  END IF;

  SELECT pg_catalog.pg_get_functiondef(p.oid)
    INTO v_rep_definition
  FROM pg_catalog.pg_proc p
  WHERE p.oid = pg_catalog.to_regprocedure('public.compute_user_p2p_30d_reputation(uuid)');

  IF pg_catalog.strpos(v_rep_definition, 'WAYONES_P2P_REPUTATION_CALLER_BOUNDARY_V1') = 0
     OR pg_catalog.strpos(v_rep_definition, 'v_caller_id IS NULL') = 0
     OR pg_catalog.strpos(v_rep_definition, 'pg_trigger_depth() = 0') = 0
     OR pg_catalog.strpos(v_rep_definition, E'\n  IF v_role NOT IN (''service_role'', ''postgres'')') > 0 THEN
    RAISE EXCEPTION 'P2P_REPUTATION_RPC_POSTFLIGHT_CALLER_BOUNDARY_MISSING';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_proc p
    WHERE p.oid = pg_catalog.to_regprocedure('public.enforce_p2p_ad_spam_and_pair_limits()')
      AND pg_catalog.pg_get_userbyid(p.proowner) = 'postgres'
      AND p.prosecdef IS TRUE
      AND pg_catalog.has_function_privilege('postgres', 'public.compute_user_p2p_30d_reputation(uuid)', 'EXECUTE')
  ) THEN
    RAISE EXCEPTION 'P2P_REPUTATION_TRIGGER_CALLER_POSTFLIGHT_FAILED';
  END IF;
END;
$postflight$;

COMMIT;
