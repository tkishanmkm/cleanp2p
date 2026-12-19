-- Keep the public reputation RPC self-scoped for authenticated users.
-- Trusted service_role and postgres callers retain server-side aggregate access.

BEGIN;

CREATE OR REPLACE FUNCTION public.compute_user_p2p_30d_reputation(p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_caller_id uuid := (SELECT auth.uid());
  v_role text := COALESCE(
    NULLIF((SELECT auth.role()), ''),
    NULLIF(pg_catalog.current_setting('role', true), ''),
    current_user
  );
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_since timestamptz := v_now - INTERVAL '30 days';
  v_cfg public.p2p_policy_config%ROWTYPE;
  v_completed integer := 0;
  v_at_fault_cancels integer := 0;
  v_no_fault_cancels integer := 0;
  v_non_responses integer := 0;
  v_raw_appeals integer := 0;
  v_upheld_complaints integer := 0;
  v_violations integer := 0;
  v_unique_counterparties integer := 0;
  v_avg_pay_secs numeric := 0;
  v_avg_rel_secs numeric := 0;
  v_valid_orders integer := 0;
  v_completion_pct numeric := 100.00;
  v_meets_floor boolean := true;
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'User ID required' USING ERRCODE = '22023';
  END IF;

  IF v_role NOT IN ('service_role', 'postgres')
     AND (v_caller_id IS NULL OR v_caller_id IS DISTINCT FROM p_user_id) THEN
    RAISE EXCEPTION 'Cannot inspect another user P2P reputation.'
      USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_cfg FROM public.p2p_policy_config WHERE id = 1;

  SELECT
    COUNT(*) FILTER (
      WHERE pg_catalog.lower(COALESCE(t.status::text, '')) IN ('completed', 'released')
        AND pg_catalog.lower(COALESCE(t.escrow_status::text, '')) IN ('completed', 'released')
    )::integer,
    COUNT(DISTINCT CASE
      WHEN pg_catalog.lower(COALESCE(t.status::text, '')) IN ('completed', 'released') THEN
        CASE WHEN t.buyer_id::text = p_user_id::text THEN t.seller_id::text ELSE t.buyer_id::text END
      ELSE NULL
    END)::integer,
    COALESCE(ROUND(AVG(EXTRACT(EPOCH FROM (COALESCE(t.marked_paid_at, t.paid_at) - t.created_at)))
      FILTER (WHERE t.buyer_id::text = p_user_id::text AND COALESCE(t.marked_paid_at, t.paid_at) IS NOT NULL), 2), 0),
    COALESCE(ROUND(AVG(EXTRACT(EPOCH FROM (COALESCE(t.released_at, t.completed_at) - COALESCE(t.marked_paid_at, t.paid_at))))
      FILTER (WHERE t.seller_id::text = p_user_id::text AND COALESCE(t.released_at, t.completed_at) IS NOT NULL AND COALESCE(t.marked_paid_at, t.paid_at) IS NOT NULL), 2), 0)
  INTO v_completed, v_unique_counterparties, v_avg_pay_secs, v_avg_rel_secs
  FROM public.trades AS t
  WHERE (t.buyer_id::text = p_user_id::text OR t.seller_id::text = p_user_id::text)
    AND t.created_at >= v_since;

  SELECT
    COUNT(*) FILTER (WHERE e.counts_as_strike AND e.event_kind IN ('buyer_fault_cancel', 'buyer_unpaid_timeout', 'seller_fault_cancel'))::integer,
    COUNT(*) FILTER (WHERE e.event_kind IN ('no_fault_cancel', 'platform_outage', 'bank_outage', 'kyc_mismatch'))::integer,
    COUNT(*) FILTER (WHERE e.counts_as_strike AND e.event_kind = 'seller_non_response')::integer,
    COUNT(*) FILTER (WHERE e.counts_as_strike AND e.event_kind IN ('fraud_signal', 'money_mule_flag'))::integer
  INTO v_at_fault_cancels, v_no_fault_cancels, v_non_responses, v_violations
  FROM public.p2p_responsibility_events AS e
  WHERE e.subject_user_id = p_user_id
    AND e.created_at >= v_since;

  IF to_regclass('public.disputes') IS NOT NULL THEN
    SELECT
      COUNT(*)::integer,
      COUNT(*) FILTER (WHERE LOWER(COALESCE(d.status::text, '')) = 'resolved' AND d.winner_id IS NOT NULL AND d.winner_id <> p_user_id)::integer
    INTO v_raw_appeals, v_upheld_complaints
    FROM public.disputes AS d
    JOIN public.trades AS t ON t.id = d.trade_id
    WHERE (t.buyer_id::text = p_user_id::text OR t.seller_id::text = p_user_id::text)
      AND d.created_at >= v_since;
  END IF;

  v_valid_orders := v_completed + v_at_fault_cancels + v_non_responses;
  IF v_valid_orders > 0 THEN
    v_completion_pct := ROUND((v_completed::numeric * 100.0) / v_valid_orders::numeric, 2);
  ELSE
    v_completion_pct := 100.00;
  END IF;

  IF v_valid_orders >= COALESCE(v_cfg.min_sample_orders, 5)
     AND v_completion_pct < COALESCE(v_cfg.min_completion_rate_pct, 80.00) THEN
    v_meets_floor := false;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'user_id', p_user_id,
    'window_days', 30,
    'completed_orders', v_completed,
    'valid_orders', v_valid_orders,
    'completion_rate', v_completion_pct,
    'at_fault_cancellations', v_at_fault_cancels,
    'at_fault_cancellation_rate', CASE WHEN v_valid_orders > 0 THEN ROUND((v_at_fault_cancels::numeric * 100.0) / v_valid_orders::numeric, 2) ELSE 0 END,
    'seller_non_responses', v_non_responses,
    'seller_non_response_rate', CASE WHEN v_valid_orders > 0 THEN ROUND((v_non_responses::numeric * 100.0) / v_valid_orders::numeric, 2) ELSE 0 END,
    'no_fault_cancellations', v_no_fault_cancels,
    'raw_appeal_count', v_raw_appeals,
    'appeal_rate', CASE WHEN v_valid_orders > 0 THEN ROUND((v_raw_appeals::numeric * 100.0) / v_valid_orders::numeric, 2) ELSE 0 END,
    'upheld_complaint_count', v_upheld_complaints,
    'upheld_complaint_rate', CASE WHEN v_valid_orders > 0 THEN ROUND((v_upheld_complaints::numeric * 100.0) / v_valid_orders::numeric, 2) ELSE 0 END,
    'avg_payment_seconds', v_avg_pay_secs,
    'avg_release_seconds', v_avg_rel_secs,
    'unique_counterparties', v_unique_counterparties,
    'confirmed_policy_violations', v_violations,
    'min_sample_orders', COALESCE(v_cfg.min_sample_orders, 5),
    'min_completion_rate_pct', COALESCE(v_cfg.min_completion_rate_pct, 80.00),
    'meets_advertiser_floor', v_meets_floor
  );
END;
$function$;

DO $verify_reputation_scope$
DECLARE
  v_oid oid := pg_catalog.to_regprocedure('public.compute_user_p2p_30d_reputation(uuid)');
BEGIN
  IF v_oid IS NULL
     OR NOT (SELECT p.prosecdef
                AND pg_catalog.pg_get_userbyid(p.proowner) = 'postgres'
                AND p.proconfig = ARRAY['search_path=""']::text[]
             FROM pg_catalog.pg_proc p WHERE p.oid = v_oid)
     OR NOT pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE')
     OR NOT pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE')
     OR pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
     OR pg_catalog.strpos(pg_catalog.pg_get_functiondef(v_oid), 'Cannot inspect another user P2P reputation') = 0 THEN
    RAISE EXCEPTION 'P2P reputation self-scope verification failed.';
  END IF;
END;
$verify_reputation_scope$;

COMMIT;