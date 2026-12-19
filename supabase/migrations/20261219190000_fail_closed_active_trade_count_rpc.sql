BEGIN;

CREATE OR REPLACE FUNCTION public.count_user_active_trades(p_user_id uuid)
RETURNS integer
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_caller uuid := auth.uid();
  v_role text := COALESCE(
    NULLIF(auth.role(), ''),
    NULLIF(NULLIF(pg_catalog.current_setting('role', true), 'none'), ''),
    current_user
  );
  v_count integer := 0;
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'User identifier is required.'
      USING ERRCODE = '22023';
  END IF;

  IF v_role = 'authenticated' THEN
    IF v_caller IS NULL
       OR (
         v_caller IS DISTINCT FROM p_user_id
         AND pg_catalog.pg_trigger_depth() = 0
       ) THEN
      RAISE EXCEPTION 'Cannot query another user active trade count.'
        USING ERRCODE = '42501';
    END IF;
  ELSIF v_role NOT IN ('service_role', 'postgres') THEN
    RAISE EXCEPTION 'Authenticated or trusted database role required.'
      USING ERRCODE = '42501';
  END IF;

  SELECT COUNT(*)::integer
    INTO v_count
  FROM public.trades AS t
  WHERE (t.buyer_id::text = p_user_id::text OR t.seller_id::text = p_user_id::text)
    AND NOT public.p2p_is_trade_consistently_terminal(
      t.status::text,
      t.escrow_status::text,
      COALESCE(t.is_disputed, false),
      t.id
    );

  RETURN COALESCE(v_count, 0);
END;
$function$;

-- This helper is called internally by postgres-owned SECURITY DEFINER triggers.
-- Application reads use the service-role capacity endpoint; no browser RPC needs it.
REVOKE ALL ON FUNCTION public.count_user_active_trades(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.count_user_active_trades(uuid) TO service_role;

COMMIT;
