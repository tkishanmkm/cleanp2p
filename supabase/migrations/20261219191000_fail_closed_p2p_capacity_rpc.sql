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
  v_definition text := pg_catalog.pg_get_functiondef(v_signature);
  v_old text := $old$
  IF v_role NOT IN ('service_role', 'postgres')
     AND (v_caller_id IS NULL OR v_caller_id IS DISTINCT FROM p_user_id) THEN
    RAISE EXCEPTION 'Cannot inspect another user P2P reputation.'
      USING ERRCODE = '42501';
  END IF;
$old$;
  v_new text := $new$
  IF v_role NOT IN ('service_role', 'postgres')
     AND (
       v_caller_id IS NULL
       OR (
         v_caller_id IS DISTINCT FROM p_user_id
         AND pg_catalog.pg_trigger_depth() = 0
       )
     ) THEN
    RAISE EXCEPTION 'Cannot inspect another user P2P reputation.'
      USING ERRCODE = '42501';
  END IF;
$new$;
BEGIN
  IF pg_catalog.strpos(v_definition, v_old) > 0 THEN
    v_definition := pg_catalog.replace(v_definition, v_old, v_new);
    EXECUTE v_definition;
  ELSIF pg_catalog.strpos(v_definition, 'pg_catalog.pg_trigger_depth() = 0') = 0 THEN
    RAISE EXCEPTION 'Unexpected compute_user_p2p_30d_reputation definition; refusing unsafe patch.';
  END IF;
END;
$migration$;

-- Reputation is consumed by the authenticated safety-status API through its
-- service-role client and by postgres-owned trigger functions. Do not expose
-- a separately callable SECURITY DEFINER reputation oracle to browser roles.
REVOKE ALL ON FUNCTION public.compute_user_p2p_30d_reputation(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.compute_user_p2p_30d_reputation(uuid) TO service_role;

COMMIT;
