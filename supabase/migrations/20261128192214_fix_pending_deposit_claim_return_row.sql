-- Return the post-update row from the lease-claim CTE.
-- Selecting onchain_deposits again in the same statement returned the MVCC
-- pre-update snapshot, so API callers observed NULL lease owner/expiry even
-- though the table had been leased. Preserve the bounded SKIP LOCKED contract.
BEGIN;

DO $preflight$
DECLARE
  v_definition text;
BEGIN
  IF to_regprocedure('public.claim_pending_deposit_confirmations(text,integer,integer)') IS NULL THEN
    RAISE EXCEPTION 'Pending deposit confirmation claim RPC is missing.';
  END IF;

  SELECT pg_catalog.pg_get_functiondef(
    'public.claim_pending_deposit_confirmations(text,integer,integer)'::regprocedure
  ) INTO v_definition;

  IF position('FOR UPDATE SKIP LOCKED' IN v_definition) = 0
     OR position('confirmation_lease_expires_at' IN v_definition) = 0
     OR position('RETURNING d.id' IN v_definition) = 0
     OR position('SELECT d.*' IN v_definition) = 0 THEN
    RAISE EXCEPTION 'Pending deposit claim RPC does not match the reviewed stale-return implementation.';
  END IF;
END;
$preflight$;

CREATE OR REPLACE FUNCTION public.claim_pending_deposit_confirmations(
  p_owner_token text,
  p_limit integer DEFAULT 10,
  p_lease_seconds integer DEFAULT 300
)
RETURNS SETOF public.onchain_deposits
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_limit integer := least(100, greatest(1, coalesce(p_limit, 10)));
  v_lease_seconds integer := least(900, greatest(30, coalesce(p_lease_seconds, 300)));
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role'
     AND current_setting('role', true) IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service role required to claim deposit confirmations'
      USING ERRCODE = '42501';
  END IF;

  IF p_owner_token IS NULL OR btrim(p_owner_token) = '' OR length(p_owner_token) > 128 THEN
    RAISE EXCEPTION 'A valid deposit confirmation worker token is required'
      USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  WITH candidates AS (
    SELECT d.id
    FROM public.onchain_deposits AS d
    WHERE d.status = 'PENDING'
      AND (
        d.confirmation_lease_expires_at IS NULL
        OR d.confirmation_lease_expires_at <= pg_catalog.clock_timestamp()
      )
    ORDER BY d.created_at ASC, d.id ASC
    LIMIT v_limit
    FOR UPDATE SKIP LOCKED
  ),
  claimed AS (
    UPDATE public.onchain_deposits AS d
    SET confirmation_worker_id = p_owner_token,
        confirmation_lease_expires_at =
          pg_catalog.clock_timestamp() + pg_catalog.make_interval(secs => v_lease_seconds),
        updated_at = pg_catalog.clock_timestamp()
    FROM candidates AS c
    WHERE d.id = c.id
    RETURNING d.*
  )
  -- RETURNING holds the post-update tuple; re-reading the base table in this
  -- statement would observe the original snapshot and return NULL lease fields.
  SELECT c.*
  FROM claimed AS c
  ORDER BY c.created_at ASC, c.id ASC;
END;
$function$;

ALTER FUNCTION public.claim_pending_deposit_confirmations(text,integer,integer)
  OWNER TO postgres;
REVOKE ALL ON FUNCTION public.claim_pending_deposit_confirmations(text,integer,integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_pending_deposit_confirmations(text,integer,integer)
  TO service_role, postgres;

COMMIT;
