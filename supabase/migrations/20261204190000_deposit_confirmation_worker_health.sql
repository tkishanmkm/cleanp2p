BEGIN;

DO $preflight$
BEGIN
  IF pg_catalog.to_regclass('public.onchain_deposits') IS NULL THEN
    RAISE EXCEPTION
      'public.onchain_deposits is missing; apply the deposit confirmation contract migration first.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public'
       AND table_name = 'onchain_deposits'
       AND column_name = 'confirmation_worker_id'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public'
       AND table_name = 'onchain_deposits'
       AND column_name = 'confirmation_lease_expires_at'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public'
       AND table_name = 'onchain_deposits'
       AND column_name = 'created_at'
  ) THEN
    RAISE EXCEPTION
      'Deposit confirmation monitoring columns are missing; refusing to install a partial health contract.';
  END IF;
END;
$preflight$;

-- Aggregate-only operational telemetry. This function deliberately returns no
-- deposit IDs, hashes, addresses, amounts, or customer identifiers.
CREATE OR REPLACE FUNCTION public.get_deposit_confirmation_worker_health()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_pending_count BIGINT := 0;
  v_unleased_pending_count BIGINT := 0;
  v_active_lease_count BIGINT := 0;
  v_expired_lease_count BIGINT := 0;
  v_pending_over_15m_count BIGINT := 0;
  v_pending_over_1h_count BIGINT := 0;
  v_oldest_pending_age_seconds BIGINT := 0;
  v_pending_by_network JSONB := '{}'::JSONB;
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role'
     AND current_setting('role', true) IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service role required' USING ERRCODE = '42501';
  END IF;

  SELECT
    pg_catalog.count(*),
    pg_catalog.count(*) FILTER (
      WHERE confirmation_worker_id IS NULL
        AND confirmation_lease_expires_at IS NULL
    ),
    pg_catalog.count(*) FILTER (
      WHERE confirmation_worker_id IS NOT NULL
        AND confirmation_lease_expires_at > v_now
    ),
    pg_catalog.count(*) FILTER (
      WHERE confirmation_worker_id IS NOT NULL
        AND confirmation_lease_expires_at <= v_now
    ),
    pg_catalog.count(*) FILTER (WHERE created_at <= v_now - INTERVAL '15 minutes'),
    pg_catalog.count(*) FILTER (WHERE created_at <= v_now - INTERVAL '1 hour'),
    COALESCE(
      GREATEST(
        0,
        FLOOR(
          EXTRACT(epoch FROM (v_now - pg_catalog.min(created_at)))
        )::BIGINT
      ),
      0
    )
  INTO
    v_pending_count,
    v_unleased_pending_count,
    v_active_lease_count,
    v_expired_lease_count,
    v_pending_over_15m_count,
    v_pending_over_1h_count,
    v_oldest_pending_age_seconds
  FROM public.onchain_deposits
  WHERE status = 'PENDING';

  SELECT COALESCE(
    pg_catalog.jsonb_object_agg(network, pending_count),
    '{}'::JSONB
  )
  INTO v_pending_by_network
  FROM (
    SELECT COALESCE(pg_catalog.upper(network), 'UNKNOWN') AS network, pg_catalog.count(*) AS pending_count
    FROM public.onchain_deposits
    WHERE status = 'PENDING'
    GROUP BY COALESCE(pg_catalog.upper(network), 'UNKNOWN')
  ) AS grouped_pending;

  RETURN pg_catalog.jsonb_build_object(
    'sampled_at', v_now,
    'pending_count', v_pending_count,
    'unleased_pending_count', v_unleased_pending_count,
    'active_lease_count', v_active_lease_count,
    'expired_lease_count', v_expired_lease_count,
    'pending_over_15m_count', v_pending_over_15m_count,
    'pending_over_1h_count', v_pending_over_1h_count,
    'oldest_pending_age_seconds', v_oldest_pending_age_seconds,
    'pending_by_network', v_pending_by_network,
    'expired_leases_need_reclaim', v_expired_lease_count > 0,
    'long_pending_deposits_need_review', v_pending_over_1h_count > 0,
    'financial_mutations', 0
  );
END;
$function$;

ALTER FUNCTION public.get_deposit_confirmation_worker_health() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.get_deposit_confirmation_worker_health()
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_deposit_confirmation_worker_health()
  TO service_role, postgres;

COMMENT ON FUNCTION public.get_deposit_confirmation_worker_health() IS
  'Service-role-only aggregate monitoring for pending deposit confirmations, active/expired leases and backlog age. Read-only; returns no customer or transaction identifiers.';

COMMIT;
