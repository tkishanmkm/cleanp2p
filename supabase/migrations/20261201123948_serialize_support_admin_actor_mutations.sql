-- Serialize all Support Admin lifecycle and emergency actions per actor.
-- The RPCs historically used different row-lock orders (profile -> grant and grant -> profile).
-- A single transaction-scoped advisory lock is acquired before those row locks so concurrent
-- actions by one Support Admin cannot form a lock-order cycle with activation/configuration.

CREATE OR REPLACE FUNCTION public.acquire_support_admin_actor_lock(p_actor_id uuid)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SET search_path TO ''
AS $function$
BEGIN
  IF p_actor_id IS NULL THEN
    RAISE EXCEPTION 'Support Admin actor is required.' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(p_actor_id::text, 20261201)
  );
END;
$function$;

ALTER FUNCTION public.acquire_support_admin_actor_lock(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.acquire_support_admin_actor_lock(uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.acquire_support_admin_actor_lock(uuid)
  TO service_role, postgres;

DO $migration$
DECLARE
  v_target record;
  v_definition text;
  v_rewritten text;
BEGIN
  FOR v_target IN
    SELECT f.signature, f.actor_parameter
    FROM (VALUES
      ('public.activate_support_admin_emergency(uuid,timestamp with time zone)'::regprocedure, 'p_support_admin_id'),
      ('public.configure_support_admin(uuid,uuid,boolean,integer)'::regprocedure, 'p_user_id'),
      ('public.grant_support_admin_kyc_retries(uuid,uuid,uuid,uuid,text)'::regprocedure, 'p_support_admin_id'),
      ('public.revoke_support_admin_emergency(uuid,uuid,uuid,text)'::regprocedure, 'p_support_admin_id'),
      ('public.support_admin_restrict_user(uuid,uuid,uuid,text)'::regprocedure, 'p_support_admin_id'),
      ('public.support_admin_set_global_withdrawals(uuid,uuid,boolean,text)'::regprocedure, 'p_support_admin_id'),
      ('public.support_admin_submit_dispute_recommendation(uuid,uuid,uuid,numeric,text)'::regprocedure, 'p_support_admin_id')
    ) AS f(signature, actor_parameter)
    ORDER BY f.signature::text
  LOOP
    v_definition := pg_catalog.pg_get_functiondef(v_target.signature);

    IF pg_catalog.strpos(v_definition, 'public.acquire_support_admin_actor_lock(') > 0 THEN
      CONTINUE;
    END IF;

    v_rewritten := pg_catalog.replace(
      v_definition,
      E'\nBEGIN\n',
      E'\nBEGIN\n  PERFORM public.acquire_support_admin_actor_lock('
        || v_target.actor_parameter || E');\n'
    );

    IF v_rewritten = v_definition THEN
      RAISE EXCEPTION 'Could not locate the executable BEGIN block for %.', v_target.signature;
    END IF;

    EXECUTE v_rewritten;
  END LOOP;
END;
$migration$;

COMMENT ON FUNCTION public.acquire_support_admin_actor_lock(uuid)
  IS 'Transaction-scoped per-actor mutex used before Support Admin profile, grant, and emergency-session row locks.';
