-- Fence every withdrawal confirmation settlement/refund to a current per-row worker lease.
-- A due-row SELECT plus next-check timestamp update is not an ownership claim.
BEGIN;

ALTER TABLE public.onchain_withdrawals
  ADD COLUMN IF NOT EXISTS confirmation_worker_id text,
  ADD COLUMN IF NOT EXISTS confirmation_lease_expires_at timestamptz;

CREATE INDEX IF NOT EXISTS idx_onchain_withdrawals_confirmation_lease_due
  ON public.onchain_withdrawals (
    next_confirmation_check_at ASC,
    confirmation_lease_expires_at ASC,
    created_at ASC,
    id ASC
  )
  WHERE status IN ('BROADCASTED', 'PROCESSING', 'AMBIGUOUS_BROADCAST')
    AND tx_hash IS NOT NULL;

CREATE OR REPLACE FUNCTION public.claim_pending_withdrawal_confirmations(
  p_worker_id text,
  p_limit integer DEFAULT 10,
  p_lease_seconds integer DEFAULT 900
)
RETURNS SETOF public.onchain_withdrawals
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_limit integer := least(30, greatest(1, coalesce(p_limit, 10)));
  v_lease_seconds integer := least(900, greatest(30, coalesce(p_lease_seconds, 300)));
  v_lease_until timestamptz;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role'
     AND current_setting('role', true) IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service role required to claim withdrawal confirmations'
      USING ERRCODE = '42501';
  END IF;

  IF nullif(pg_catalog.btrim(coalesce(p_worker_id, '')), '') IS NULL
     OR length(p_worker_id) > 128 THEN
    RAISE EXCEPTION 'A valid confirmation worker ID is required'
      USING ERRCODE = '22023';
  END IF;

  v_lease_until := v_now + pg_catalog.make_interval(secs => v_lease_seconds);

  RETURN QUERY
  WITH candidates AS (
    SELECT w.id
    FROM public.onchain_withdrawals AS w
    WHERE w.status IN ('BROADCASTED', 'PROCESSING', 'AMBIGUOUS_BROADCAST')
      AND w.tx_hash IS NOT NULL
      AND w.next_confirmation_check_at <= v_now
      AND (
        w.confirmation_lease_expires_at IS NULL
        OR w.confirmation_lease_expires_at <= v_now
      )
    ORDER BY w.next_confirmation_check_at ASC, w.created_at ASC, w.id ASC
    FOR UPDATE SKIP LOCKED
    LIMIT v_limit
  ),
  claimed AS (
    UPDATE public.onchain_withdrawals AS w
    SET confirmation_worker_id = p_worker_id,
        confirmation_lease_expires_at = v_lease_until,
        next_confirmation_check_at = v_lease_until
    FROM candidates AS c
    WHERE w.id = c.id
    RETURNING w.*
  )
  SELECT claimed.*
  FROM claimed;
END;
$function$;

CREATE OR REPLACE FUNCTION public.complete_onchain_withdrawal_with_confirmation_lease(
  p_withdrawal_id uuid,
  p_tx_hash text,
  p_actual_gas_amount numeric,
  p_gas_asset text,
  p_confirmation_worker_id text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_withdrawal public.onchain_withdrawals%ROWTYPE;
  v_result jsonb;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role'
     AND current_setting('role', true) IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service role required for confirmation settlement'
      USING ERRCODE = '42501';
  END IF;

  SELECT w.*
  INTO v_withdrawal
  FROM public.onchain_withdrawals AS w
  WHERE w.id = p_withdrawal_id
  FOR UPDATE;

  IF NOT FOUND
     OR v_withdrawal.confirmation_worker_id IS DISTINCT FROM p_confirmation_worker_id
     OR v_withdrawal.confirmation_lease_expires_at IS NULL
     OR v_withdrawal.confirmation_lease_expires_at <= pg_catalog.clock_timestamp()
     OR lower(coalesce(v_withdrawal.tx_hash, '')) <> lower(pg_catalog.btrim(coalesce(p_tx_hash, ''))) THEN
    RAISE EXCEPTION 'Active withdrawal confirmation lease and exact transaction hash are required'
      USING ERRCODE = '42501';
  END IF;

  v_result := public.complete_onchain_withdrawal(
    p_withdrawal_id,
    p_tx_hash,
    p_actual_gas_amount,
    p_gas_asset
  );

  IF coalesce((v_result ->> 'success')::boolean, false) THEN
    UPDATE public.onchain_withdrawals
    SET confirmation_worker_id = NULL,
        confirmation_lease_expires_at = NULL
    WHERE id = p_withdrawal_id
      AND confirmation_worker_id = p_confirmation_worker_id;
  END IF;

  RETURN v_result;
END;
$function$;

CREATE OR REPLACE FUNCTION public.process_failed_withdrawal_with_confirmation_lease(
  p_withdrawal_id uuid,
  p_tx_hash text,
  p_error_reason text,
  p_actual_gas_amount numeric,
  p_gas_asset text,
  p_is_verified_unbroadcast boolean,
  p_confirmation_worker_id text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_withdrawal public.onchain_withdrawals%ROWTYPE;
  v_result jsonb;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role'
     AND current_setting('role', true) IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service role required for confirmation refund'
      USING ERRCODE = '42501';
  END IF;

  IF p_is_verified_unbroadcast IS DISTINCT FROM TRUE THEN
    RAISE EXCEPTION 'Confirmation refund requires the canonical proof-gated worker path'
      USING ERRCODE = '42501';
  END IF;

  SELECT w.*
  INTO v_withdrawal
  FROM public.onchain_withdrawals AS w
  WHERE w.id = p_withdrawal_id
  FOR UPDATE;

  IF NOT FOUND
     OR v_withdrawal.confirmation_worker_id IS DISTINCT FROM p_confirmation_worker_id
     OR v_withdrawal.confirmation_lease_expires_at IS NULL
     OR v_withdrawal.confirmation_lease_expires_at <= pg_catalog.clock_timestamp()
     OR lower(coalesce(v_withdrawal.tx_hash, '')) <> lower(pg_catalog.btrim(coalesce(p_tx_hash, ''))) THEN
    RAISE EXCEPTION 'Active withdrawal confirmation lease and exact failed transaction hash are required'
      USING ERRCODE = '42501';
  END IF;

  v_result := public.process_failed_withdrawal(
    p_withdrawal_id,
    p_error_reason,
    p_actual_gas_amount,
    p_gas_asset,
    p_is_verified_unbroadcast
  );

  IF coalesce((v_result ->> 'success')::boolean, false) THEN
    UPDATE public.onchain_withdrawals
    SET confirmation_worker_id = NULL,
        confirmation_lease_expires_at = NULL
    WHERE id = p_withdrawal_id
      AND confirmation_worker_id = p_confirmation_worker_id;
  END IF;

  RETURN v_result;
END;
$function$;

CREATE OR REPLACE FUNCTION public.process_failed_withdrawal_with_dispatch_lease(
  p_withdrawal_id uuid,
  p_worker_id text,
  p_error_reason text,
  p_actual_gas_amount numeric,
  p_gas_asset text,
  p_is_verified_unbroadcast boolean
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_withdrawal public.onchain_withdrawals%ROWTYPE;
  v_result jsonb;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role'
     AND current_setting('role', true) IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service role required for dispatch refund'
      USING ERRCODE = '42501';
  END IF;

  IF p_is_verified_unbroadcast IS DISTINCT FROM TRUE THEN
    RAISE EXCEPTION 'Dispatch refund requires verified pre-broadcast failure'
      USING ERRCODE = '42501';
  END IF;

  SELECT w.*
  INTO v_withdrawal
  FROM public.onchain_withdrawals AS w
  WHERE w.id = p_withdrawal_id
  FOR UPDATE;

  IF NOT FOUND
     OR v_withdrawal.worker_id IS DISTINCT FROM p_worker_id
     OR v_withdrawal.lease_expires_at IS NULL
     OR v_withdrawal.lease_expires_at <= pg_catalog.clock_timestamp()
     OR v_withdrawal.status <> 'PROCESSING' THEN
    RAISE EXCEPTION 'Active dispatch worker lease is required for a pre-broadcast refund'
      USING ERRCODE = '42501';
  END IF;

  v_result := public.process_failed_withdrawal(
    p_withdrawal_id,
    p_error_reason,
    p_actual_gas_amount,
    p_gas_asset,
    p_is_verified_unbroadcast
  );

  IF coalesce((v_result ->> 'success')::boolean, false) THEN
    UPDATE public.onchain_withdrawals
    SET worker_id = NULL,
        lease_expires_at = NULL
    WHERE id = p_withdrawal_id
      AND worker_id = p_worker_id;
  END IF;

  RETURN v_result;
END;
$function$;

-- Old settlement RPCs are internal primitives. Public server paths must use
-- the lease-bound wrappers above; nested SECURITY DEFINER callers remain valid.
REVOKE ALL ON FUNCTION public.complete_onchain_withdrawal(uuid, text, numeric, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.complete_onchain_withdrawal(uuid, text, numeric, text)
  TO postgres;

REVOKE ALL ON FUNCTION public.process_failed_withdrawal(uuid, text, numeric, text, boolean)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.process_failed_withdrawal(uuid, text, numeric, text, boolean)
  TO postgres;

REVOKE ALL ON FUNCTION public.schedule_withdrawal_confirmation_check(uuid, text, timestamptz)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.schedule_withdrawal_confirmation_check(uuid, text, timestamptz)
  TO postgres;

REVOKE ALL ON FUNCTION public.claim_pending_withdrawal_confirmations(text, integer, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_pending_withdrawal_confirmations(text, integer, integer)
  TO service_role, postgres;

REVOKE ALL ON FUNCTION public.complete_onchain_withdrawal_with_confirmation_lease(uuid, text, numeric, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.complete_onchain_withdrawal_with_confirmation_lease(uuid, text, numeric, text, text)
  TO service_role, postgres;

REVOKE ALL ON FUNCTION public.process_failed_withdrawal_with_confirmation_lease(uuid, text, text, numeric, text, boolean, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.process_failed_withdrawal_with_confirmation_lease(uuid, text, text, numeric, text, boolean, text)
  TO service_role, postgres;

REVOKE ALL ON FUNCTION public.process_failed_withdrawal_with_dispatch_lease(uuid, text, text, numeric, text, boolean)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.process_failed_withdrawal_with_dispatch_lease(uuid, text, text, numeric, text, boolean)
  TO service_role, postgres;

COMMENT ON FUNCTION public.claim_pending_withdrawal_confirmations(text, integer, integer) IS
  'Claims due withdrawal confirmations using per-row worker ID and bounded expiry; concurrent workers skip locked rows.';

COMMENT ON FUNCTION public.complete_onchain_withdrawal_with_confirmation_lease(uuid, text, numeric, text, text) IS
  'Settles a withdrawal only while the exact confirmation worker owns an unexpired row lease and transaction hash.';

COMMENT ON FUNCTION public.process_failed_withdrawal_with_confirmation_lease(uuid, text, text, numeric, text, boolean, text) IS
  'Refunds a reverted withdrawal only while the exact confirmation worker owns an unexpired row lease and transaction hash.';

COMMENT ON FUNCTION public.process_failed_withdrawal_with_dispatch_lease(uuid, text, text, numeric, text, boolean) IS
  'Refunds a pre-broadcast failure only while the exact dispatch worker owns an unexpired row lease.';

NOTIFY pgrst, 'reload schema';

COMMIT;
