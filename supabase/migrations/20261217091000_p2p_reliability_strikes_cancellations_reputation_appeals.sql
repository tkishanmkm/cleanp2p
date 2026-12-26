-- WAYONES P2P Phase: Evidence-based seller non-response 3-strike cooldowns,
-- buyer cancellation & unpaid-timeout controls, 30-day reputation metrics,
-- user appeals, and immutable enforcement audit logs.

BEGIN;

CREATE TABLE IF NOT EXISTS public.p2p_policy_config (
  id integer PRIMARY KEY CHECK (id = 1),
  max_active_trades integer NOT NULL DEFAULT 3 CHECK (max_active_trades BETWEEN 1 AND 3),
  seller_non_response_strike_limit integer NOT NULL DEFAULT 3 CHECK (seller_non_response_strike_limit BETWEEN 2 AND 10),
  seller_strike_window_days integer NOT NULL DEFAULT 7 CHECK (seller_strike_window_days BETWEEN 1 AND 30),
  seller_repeat_window_days integer NOT NULL DEFAULT 30 CHECK (seller_repeat_window_days BETWEEN 7 AND 90),
  seller_first_cooldown_hours integer NOT NULL DEFAULT 6 CHECK (seller_first_cooldown_hours BETWEEN 1 AND 72),
  seller_second_cooldown_hours integer NOT NULL DEFAULT 12 CHECK (seller_second_cooldown_hours BETWEEN 2 AND 168),
  seller_third_cooldown_hours integer NOT NULL DEFAULT 24 CHECK (seller_third_cooldown_hours BETWEEN 6 AND 336),
  buyer_fault_cancel_limit integer NOT NULL DEFAULT 3 CHECK (buyer_fault_cancel_limit BETWEEN 2 AND 10),
  buyer_cancel_window_hours integer NOT NULL DEFAULT 24 CHECK (buyer_cancel_window_hours BETWEEN 1 AND 168),
  buyer_first_cooldown_hours integer NOT NULL DEFAULT 24 CHECK (buyer_first_cooldown_hours BETWEEN 1 AND 168),
  buyer_consecutive_timeout_limit integer NOT NULL DEFAULT 3 CHECK (buyer_consecutive_timeout_limit BETWEEN 2 AND 10),
  max_active_ads_per_pair integer NOT NULL DEFAULT 3 CHECK (max_active_ads_per_pair BETWEEN 1 AND 10),
  max_total_active_ads integer NOT NULL DEFAULT 10 CHECK (max_total_active_ads BETWEEN 1 AND 30),
  min_completion_rate_pct numeric(5, 2) NOT NULL DEFAULT 80.00 CHECK (min_completion_rate_pct BETWEEN 50.00 AND 100.00),
  min_sample_orders integer NOT NULL DEFAULT 5 CHECK (min_sample_orders BETWEEN 1 AND 50),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid
);

INSERT INTO public.p2p_policy_config (id)
VALUES (1)
ON CONFLICT (id) DO NOTHING;

ALTER TABLE public.p2p_policy_config ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.p2p_policy_config FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.p2p_policy_config TO authenticated, service_role;
GRANT INSERT, UPDATE ON TABLE public.p2p_policy_config TO service_role;

DROP POLICY IF EXISTS p2p_policy_config_read_authenticated ON public.p2p_policy_config;
CREATE POLICY p2p_policy_config_read_authenticated
  ON public.p2p_policy_config FOR SELECT TO authenticated USING (true);
CREATE POLICY p2p_policy_config_no_client_insert
  ON public.p2p_policy_config FOR INSERT TO authenticated WITH CHECK (false);
CREATE POLICY p2p_policy_config_no_client_update
  ON public.p2p_policy_config FOR UPDATE TO authenticated USING (false) WITH CHECK (false);
CREATE POLICY p2p_policy_config_no_client_delete
  ON public.p2p_policy_config FOR DELETE TO authenticated USING (false);

CREATE TABLE IF NOT EXISTS public.p2p_responsibility_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_dedupe_key text NOT NULL UNIQUE,
  subject_user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  trade_id uuid REFERENCES public.trades(id) ON DELETE SET NULL,
  event_kind text NOT NULL CHECK (
    event_kind IN (
      'seller_non_response',
      'buyer_fault_cancel',
      'buyer_unpaid_timeout',
      'no_fault_cancel',
      'platform_outage',
      'bank_outage',
      'kyc_mismatch',
      'seller_fault_cancel',
      'unresolved_dispute',
      'fraud_signal',
      'money_mule_flag'
    )
  ),
  fault_actor text NOT NULL CHECK (
    fault_actor IN ('seller', 'buyer', 'platform', 'external', 'unresolved', 'none')
  ),
  counts_as_strike boolean NOT NULL DEFAULT false,
  notification_delivered_at timestamptz,
  response_deadline_at timestamptz,
  evidence jsonb NOT NULL DEFAULT '{}'::jsonb,
  verified_by_actor uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT p2p_no_fault_excluded_from_strikes CHECK (
    NOT (
      counts_as_strike = true AND (
        event_kind IN ('no_fault_cancel', 'platform_outage', 'bank_outage', 'kyc_mismatch', 'unresolved_dispute')
        OR fault_actor IN ('platform', 'external', 'unresolved', 'none')
      )
    )
  )
);

CREATE INDEX IF NOT EXISTS idx_p2p_resp_subject_kind_time
  ON public.p2p_responsibility_events (subject_user_id, event_kind, created_at DESC);

ALTER TABLE public.p2p_responsibility_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.p2p_responsibility_events FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.p2p_responsibility_events TO authenticated, service_role;
GRANT INSERT ON TABLE public.p2p_responsibility_events TO service_role;

DROP POLICY IF EXISTS p2p_resp_events_select_own ON public.p2p_responsibility_events;
CREATE POLICY p2p_resp_events_select_own
  ON public.p2p_responsibility_events FOR SELECT TO authenticated USING (subject_user_id = auth.uid());
CREATE POLICY p2p_resp_events_insert_service
  ON public.p2p_responsibility_events FOR INSERT TO service_role WITH CHECK (true);
CREATE POLICY p2p_resp_events_select_service
  ON public.p2p_responsibility_events FOR SELECT TO service_role USING (true);
CREATE POLICY p2p_resp_events_no_update
  ON public.p2p_responsibility_events FOR UPDATE TO authenticated, service_role USING (false) WITH CHECK (false);
CREATE POLICY p2p_resp_events_no_delete
  ON public.p2p_responsibility_events FOR DELETE TO authenticated, service_role USING (false);

CREATE TABLE IF NOT EXISTS public.p2p_user_restrictions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restriction_dedupe_key text NOT NULL UNIQUE,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  scope text NOT NULL CHECK (scope IN ('all_p2p', 'buy_only', 'sell_only', 'ads_only')),
  reason_code text NOT NULL,
  reason_detail text NOT NULL,
  strike_count integer NOT NULL DEFAULT 0 CHECK (strike_count >= 0),
  offense_number integer NOT NULL DEFAULT 1 CHECK (offense_number >= 1),
  starts_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz,
  requires_admin_review boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'expired', 'lifted', 'appealed_reversed')),
  evidence_event_ids uuid[] NOT NULL DEFAULT '{}'::uuid[],
  lifted_by uuid,
  lifted_reason text,
  lifted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_p2p_restrictions_user_active
  ON public.p2p_user_restrictions (user_id, status, expires_at);

ALTER TABLE public.p2p_user_restrictions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.p2p_user_restrictions FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.p2p_user_restrictions TO authenticated, service_role;
GRANT INSERT, UPDATE ON TABLE public.p2p_user_restrictions TO service_role;

DROP POLICY IF EXISTS p2p_restrictions_select_own ON public.p2p_user_restrictions;
CREATE POLICY p2p_restrictions_select_own
  ON public.p2p_user_restrictions FOR SELECT TO authenticated USING (user_id = auth.uid());
CREATE POLICY p2p_restrictions_service_all
  ON public.p2p_user_restrictions FOR ALL TO service_role USING (true) WITH CHECK (true);
CREATE POLICY p2p_restrictions_no_client_write
  ON public.p2p_user_restrictions FOR INSERT TO authenticated WITH CHECK (false);
CREATE POLICY p2p_restrictions_no_client_update
  ON public.p2p_user_restrictions FOR UPDATE TO authenticated USING (false) WITH CHECK (false);
CREATE POLICY p2p_restrictions_no_client_delete
  ON public.p2p_user_restrictions FOR DELETE TO authenticated USING (false);

CREATE TABLE IF NOT EXISTS public.p2p_appeals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  restriction_id uuid REFERENCES public.p2p_user_restrictions(id) ON DELETE SET NULL,
  event_id uuid REFERENCES public.p2p_responsibility_events(id) ON DELETE SET NULL,
  trade_id uuid REFERENCES public.trades(id) ON DELETE SET NULL,
  reason text NOT NULL CHECK (pg_catalog.length(pg_catalog.btrim(reason)) BETWEEN 10 AND 4000),
  evidence_refs jsonb NOT NULL DEFAULT '[]'::jsonb,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'upheld_reversed', 'denied', 'escalated')),
  reviewed_by uuid,
  review_note text,
  reviewed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_p2p_appeals_user_status
  ON public.p2p_appeals (user_id, status, created_at DESC);

ALTER TABLE public.p2p_appeals ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.p2p_appeals FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.p2p_appeals TO authenticated, service_role;
GRANT INSERT, UPDATE ON TABLE public.p2p_appeals TO service_role;

DROP POLICY IF EXISTS p2p_appeals_select_own ON public.p2p_appeals;
CREATE POLICY p2p_appeals_select_own
  ON public.p2p_appeals FOR SELECT TO authenticated USING (user_id = auth.uid());
CREATE POLICY p2p_appeals_service_all
  ON public.p2p_appeals FOR ALL TO service_role USING (true) WITH CHECK (true);
CREATE POLICY p2p_appeals_no_client_update
  ON public.p2p_appeals FOR UPDATE TO authenticated USING (false) WITH CHECK (false);
CREATE POLICY p2p_appeals_no_client_delete
  ON public.p2p_appeals FOR DELETE TO authenticated USING (false);

CREATE TABLE IF NOT EXISTS public.p2p_enforcement_audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  target_user_id uuid NOT NULL,
  actor_id uuid,
  action text NOT NULL,
  reason text NOT NULL,
  before_state jsonb NOT NULL DEFAULT '{}'::jsonb,
  after_state jsonb NOT NULL DEFAULT '{}'::jsonb,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.p2p_enforcement_audit_logs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.p2p_enforcement_audit_logs FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON TABLE public.p2p_enforcement_audit_logs TO service_role;
CREATE POLICY p2p_audit_service_select ON public.p2p_enforcement_audit_logs FOR SELECT TO service_role USING (true);
CREATE POLICY p2p_audit_service_insert ON public.p2p_enforcement_audit_logs FOR INSERT TO service_role WITH CHECK (true);
CREATE POLICY p2p_audit_no_update ON public.p2p_enforcement_audit_logs FOR UPDATE TO authenticated, service_role USING (false) WITH CHECK (false);
CREATE POLICY p2p_audit_no_delete ON public.p2p_enforcement_audit_logs FOR DELETE TO authenticated, service_role USING (false);

CREATE OR REPLACE FUNCTION public.compute_user_p2p_30d_reputation(p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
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

  IF v_valid_orders >= COALESCE(v_cfg.min_sample_orders, 5) AND v_completion_pct < COALESCE(v_cfg.min_completion_rate_pct, 80.00) THEN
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

REVOKE ALL ON FUNCTION public.compute_user_p2p_30d_reputation(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.compute_user_p2p_30d_reputation(uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.record_p2p_responsibility_event(
  p_event_dedupe_key text,
  p_subject_user_id uuid,
  p_trade_id uuid,
  p_event_kind text,
  p_fault_actor text,
  p_counts_as_strike boolean,
  p_notification_delivered_at timestamptz,
  p_response_deadline_at timestamptz,
  p_evidence jsonb DEFAULT '{}'::jsonb,
  p_verified_by_actor uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_cfg public.p2p_policy_config%ROWTYPE;
  v_trade RECORD;
  v_event_id uuid;
  v_existing public.p2p_responsibility_events%ROWTYPE;
  v_strike_count integer := 0;
  v_prior_enforcements integer := 0;
  v_offense integer := 0;
  v_cooldown_hours integer := 0;
  v_requires_review boolean := false;
  v_restriction_id uuid := NULL;
  v_expires_at timestamptz := NULL;
  v_scope text := NULL;
  v_reason_code text := NULL;
  v_reason_detail text := NULL;
  v_consecutive_timeouts integer := 0;
BEGIN
  IF COALESCE(auth.role(), pg_catalog.current_setting('role', true), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Trusted service execution required.' USING ERRCODE = '42501';
  END IF;

  IF NULLIF(pg_catalog.btrim(COALESCE(p_event_dedupe_key, '')), '') IS NULL
     OR p_subject_user_id IS NULL THEN
    RAISE EXCEPTION 'Event dedupe key and subject user are required.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_cfg FROM public.p2p_policy_config WHERE id = 1;

  -- Serialize enforcement decisions for this user.
  PERFORM 1 FROM public.profiles WHERE id = p_subject_user_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Subject user profile not found.' USING ERRCODE = 'P0002';
  END IF;

  -- Idempotent duplicate delivery check.
  SELECT * INTO v_existing
  FROM public.p2p_responsibility_events
  WHERE event_dedupe_key = p_event_dedupe_key;
  IF FOUND THEN
    RETURN pg_catalog.jsonb_build_object(
      'success', true,
      'idempotent_replay', true,
      'event_id', v_existing.id,
      'counts_as_strike', v_existing.counts_as_strike
    );
  END IF;

  -- Objective evidence check for seller_non_response strikes:
  IF p_event_kind = 'seller_non_response' AND p_counts_as_strike = true THEN
    IF p_trade_id IS NULL OR p_notification_delivered_at IS NULL OR p_response_deadline_at IS NULL OR p_response_deadline_at > v_now THEN
      RAISE EXCEPTION 'Seller non-response requires an actual trade, notification timestamp, and elapsed deadline.'
        USING ERRCODE = '22023', DETAIL = 'SELLER_NON_RESPONSE_PREREQUISITES_UNMET';
    END IF;
    SELECT * INTO v_trade FROM public.trades WHERE id = p_trade_id;
    IF NOT FOUND OR v_trade.seller_id::text <> p_subject_user_id::text THEN
      RAISE EXCEPTION 'Seller non-response trade must belong to the subject seller.'
        USING ERRCODE = '22023', DETAIL = 'SELLER_NON_RESPONSE_TRADE_MISMATCH';
    END IF;
  END IF;

  INSERT INTO public.p2p_responsibility_events (
    event_dedupe_key, subject_user_id, trade_id, event_kind, fault_actor,
    counts_as_strike, notification_delivered_at, response_deadline_at,
    evidence, verified_by_actor, created_at
  ) VALUES (
    pg_catalog.btrim(p_event_dedupe_key), p_subject_user_id, p_trade_id, p_event_kind, p_fault_actor,
    p_counts_as_strike, p_notification_delivered_at, p_response_deadline_at,
    COALESCE(p_evidence, '{}'::jsonb), p_verified_by_actor, v_now
  )
  RETURNING id INTO v_event_id;

  -- Three-strike verified seller non-response within rolling 7-day window.
  IF p_event_kind = 'seller_non_response' AND p_counts_as_strike = true THEN
    SELECT COUNT(*)::integer INTO v_strike_count
    FROM public.p2p_responsibility_events
    WHERE subject_user_id = p_subject_user_id
      AND event_kind = 'seller_non_response'
      AND counts_as_strike = true
      AND created_at >= v_now - (COALESCE(v_cfg.seller_strike_window_days, 7) || ' days')::interval;

    IF v_strike_count >= COALESCE(v_cfg.seller_non_response_strike_limit, 3) THEN
      SELECT COUNT(*)::integer INTO v_prior_enforcements
      FROM public.p2p_user_restrictions
      WHERE user_id = p_subject_user_id
        AND reason_code = 'SELLER_NON_RESPONSE_3_STRIKE'
        AND status IN ('active', 'expired')
        AND created_at >= v_now - (COALESCE(v_cfg.seller_repeat_window_days, 30) || ' days')::interval;

      v_offense := v_prior_enforcements + 1;
      IF v_offense = 1 THEN
        v_cooldown_hours := COALESCE(v_cfg.seller_first_cooldown_hours, 6);
      ELSIF v_offense = 2 THEN
        v_cooldown_hours := COALESCE(v_cfg.seller_second_cooldown_hours, 12);
      ELSE
        v_cooldown_hours := COALESCE(v_cfg.seller_third_cooldown_hours, 24);
        v_requires_review := true;
      END IF;

      v_scope := 'all_p2p';
      v_reason_code := 'SELLER_NON_RESPONSE_3_STRIKE';
      v_expires_at := v_now + (v_cooldown_hours || ' hours')::interval;
      v_reason_detail := pg_catalog.format(
        'Paused advertisements and new trades for %s hours after %s confirmed seller non-response incidents within %s days (offense #%s in 30 days).',
        v_cooldown_hours, v_strike_count, COALESCE(v_cfg.seller_strike_window_days, 7), v_offense
      );

      INSERT INTO public.p2p_user_restrictions (
        restriction_dedupe_key, user_id, scope, reason_code, reason_detail,
        strike_count, offense_number, starts_at, expires_at, requires_admin_review, status,
        evidence_event_ids
      ) VALUES (
        'seller_3strike:' || p_subject_user_id::text || ':' || v_event_id::text,
        p_subject_user_id, v_scope, v_reason_code, v_reason_detail,
        v_strike_count, v_offense, v_now, v_expires_at, v_requires_review, 'active',
        ARRAY[v_event_id]
      )
      RETURNING id INTO v_restriction_id;

      UPDATE public.ads
         SET active = false, is_active = false, status = 'paused',
             pause_reason = 'non_response_cooldown', paused_by_system = true,
             paused_at = v_now, auto_restore_eligible = false, updated_at = v_now
       WHERE user_id = p_subject_user_id
         AND COALESCE(is_deleted, false) = false
         AND pg_catalog.upper(COALESCE(status::text, '')) <> 'DELETED';

      UPDATE public.p2p_ads
         SET active = false, is_active = false, status = 'PAUSED',
             pause_reason = 'non_response_cooldown', paused_by_system = true,
             paused_at = v_now, auto_restore_eligible = false
       WHERE user_id = p_subject_user_id
         AND COALESCE(is_deleted, false) = false
         AND pg_catalog.upper(COALESCE(status::text, '')) <> 'DELETED';

      INSERT INTO public.p2p_enforcement_audit_logs (target_user_id, actor_id, action, reason, after_state)
      VALUES (
        p_subject_user_id, p_verified_by_actor, 'SELLER_3_STRIKE_COOLDOWN_APPLIED', v_reason_detail,
        pg_catalog.jsonb_build_object('restriction_id', v_restriction_id, 'cooldown_hours', v_cooldown_hours, 'expires_at', v_expires_at, 'requires_admin_review', v_requires_review)
      );

      IF to_regclass('public.notifications') IS NOT NULL THEN
        INSERT INTO public.notifications (user_id, title, message, type, read, is_read, dedupe_key, metadata)
        VALUES (
          p_subject_user_id,
          'P2P Advertiser Cooldown Applied',
          v_reason_detail || ' Existing active trades stay open for completion or dispute resolution. You may submit an appeal if any incident was attributed in error.',
          'warning', false, false,
          'p2p:restriction:' || v_restriction_id::text,
          pg_catalog.jsonb_build_object('code', v_reason_code, 'restriction_id', v_restriction_id, 'expires_at', v_expires_at, 'requires_admin_review', v_requires_review)
        )
        ON CONFLICT (user_id, dedupe_key) DO NOTHING;
      END IF;
    END IF;
  END IF;

  -- Buyer rolling 24h at-fault cancellations & consecutive unpaid timeouts.
  IF p_event_kind IN ('buyer_fault_cancel', 'buyer_unpaid_timeout') AND p_counts_as_strike = true THEN
    SELECT COUNT(*)::integer INTO v_strike_count
    FROM public.p2p_responsibility_events
    WHERE subject_user_id = p_subject_user_id
      AND event_kind IN ('buyer_fault_cancel', 'buyer_unpaid_timeout')
      AND counts_as_strike = true
      AND created_at >= v_now - (COALESCE(v_cfg.buyer_cancel_window_hours, 24) || ' hours')::interval;

    -- Consecutive failure-to-pay timeouts check (no completed buyer order since prior timeouts)
    SELECT COUNT(*)::integer INTO v_consecutive_timeouts
    FROM (
      SELECT e.event_kind
      FROM public.p2p_responsibility_events e
      WHERE e.subject_user_id = p_subject_user_id
        AND e.counts_as_strike = true
      ORDER BY e.created_at DESC
      LIMIT COALESCE(v_cfg.buyer_consecutive_timeout_limit, 3)
    ) recent
    WHERE recent.event_kind = 'buyer_unpaid_timeout';

    IF v_strike_count >= COALESCE(v_cfg.buyer_fault_cancel_limit, 3)
       OR v_consecutive_timeouts >= COALESCE(v_cfg.buyer_consecutive_timeout_limit, 3) THEN
      SELECT COUNT(*)::integer INTO v_prior_enforcements
      FROM public.p2p_user_restrictions
      WHERE user_id = p_subject_user_id
        AND reason_code IN ('BUYER_CANCEL_ABUSE_24H', 'BUYER_CONSECUTIVE_UNPAID_TIMEOUT')
        AND status IN ('active', 'expired')
        AND created_at >= v_now - INTERVAL '30 days';

      v_offense := v_prior_enforcements + 1;
      v_cooldown_hours := COALESCE(v_cfg.buyer_first_cooldown_hours, 24) * LEAST(v_offense, 2);
      v_requires_review := v_offense >= 2 OR v_consecutive_timeouts >= COALESCE(v_cfg.buyer_consecutive_timeout_limit, 3);
      v_scope := 'buy_only';
      v_reason_code := CASE
        WHEN v_consecutive_timeouts >= COALESCE(v_cfg.buyer_consecutive_timeout_limit, 3) THEN 'BUYER_CONSECUTIVE_UNPAID_TIMEOUT'
        ELSE 'BUYER_CANCEL_ABUSE_24H'
      END;
      v_expires_at := v_now + (v_cooldown_hours || ' hours')::interval;
      v_reason_detail := pg_catalog.format(
        'Buy-side P2P order creation restricted for %s hours (%s at-fault cancellations / unpaid timeouts).',
        v_cooldown_hours, GREATEST(v_strike_count, v_consecutive_timeouts)
      );

      INSERT INTO public.p2p_user_restrictions (
        restriction_dedupe_key, user_id, scope, reason_code, reason_detail,
        strike_count, offense_number, starts_at, expires_at, requires_admin_review, status,
        evidence_event_ids
      ) VALUES (
        'buyer_abuse:' || p_subject_user_id::text || ':' || v_event_id::text,
        p_subject_user_id, v_scope, v_reason_code, v_reason_detail,
        GREATEST(v_strike_count, v_consecutive_timeouts), v_offense, v_now, v_expires_at, v_requires_review, 'active',
        ARRAY[v_event_id]
      )
      RETURNING id INTO v_restriction_id;

      INSERT INTO public.p2p_enforcement_audit_logs (target_user_id, actor_id, action, reason, after_state)
      VALUES (
        p_subject_user_id, p_verified_by_actor, 'BUYER_COOLDOWN_APPLIED', v_reason_detail,
        pg_catalog.jsonb_build_object('restriction_id', v_restriction_id, 'cooldown_hours', v_cooldown_hours, 'expires_at', v_expires_at, 'requires_admin_review', v_requires_review)
      );

      IF to_regclass('public.notifications') IS NOT NULL THEN
        INSERT INTO public.notifications (user_id, title, message, type, read, is_read, dedupe_key, metadata)
        VALUES (
          p_subject_user_id,
          'Buy-Side P2P Cooldown Active',
          v_reason_detail || ' Existing trades remain open. Submit an appeal if any cancellation was caused by platform or counterparty fault.',
          'warning', false, false,
          'p2p:restriction:' || v_restriction_id::text,
          pg_catalog.jsonb_build_object('code', v_reason_code, 'restriction_id', v_restriction_id, 'expires_at', v_expires_at, 'requires_admin_review', v_requires_review)
        )
        ON CONFLICT (user_id, dedupe_key) DO NOTHING;
      END IF;
    END IF;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'success', true,
    'idempotent_replay', false,
    'event_id', v_event_id,
    'strike_count', v_strike_count,
    'restriction_id', v_restriction_id,
    'expires_at', v_expires_at,
    'requires_admin_review', v_requires_review
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.record_p2p_responsibility_event(text, uuid, uuid, text, text, boolean, timestamptz, timestamptz, jsonb, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_p2p_responsibility_event(text, uuid, uuid, text, text, boolean, timestamptz, timestamptz, jsonb, uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.expire_and_restore_eligible_p2p_restrictions(p_user_id uuid DEFAULT NULL)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_updated integer := 0;
  v_uid uuid;
BEGIN
  IF COALESCE(auth.role(), pg_catalog.current_setting('role', true), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Trusted service execution required.' USING ERRCODE = '42501';
  END IF;

  WITH expired_rows AS (
    UPDATE public.p2p_user_restrictions
       SET status = 'expired'
     WHERE status = 'active'
       AND expires_at IS NOT NULL
       AND expires_at <= v_now
       AND requires_admin_review = false
       AND (p_user_id IS NULL OR user_id = p_user_id)
    RETURNING user_id
  )
  SELECT COUNT(*)::integer INTO v_updated FROM expired_rows;

  FOR v_uid IN
    SELECT DISTINCT r.user_id
    FROM public.p2p_user_restrictions r
    WHERE (p_user_id IS NULL OR r.user_id = p_user_id)
      AND r.status = 'expired'
      AND r.expires_at <= v_now
  LOOP
    IF to_regprocedure('public.sync_user_ad_capacity_visibility_for_user(uuid)') IS NOT NULL THEN
      PERFORM public.sync_user_ad_capacity_visibility_for_user(v_uid);
    END IF;
  END LOOP;

  RETURN COALESCE(v_updated, 0);
END;
$function$;

REVOKE ALL ON FUNCTION public.expire_and_restore_eligible_p2p_restrictions(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.expire_and_restore_eligible_p2p_restrictions(uuid) TO service_role;

COMMIT;


-- Authenticated user appeal submission & verified admin P2P restriction console RPCs.
CREATE OR REPLACE FUNCTION public.submit_p2p_appeal(
  p_restriction_id uuid,
  p_event_id uuid,
  p_trade_id uuid,
  p_reason text,
  p_evidence_refs jsonb DEFAULT '[]'::jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_role text := COALESCE(auth.role(), pg_catalog.current_setting('role', true), '');
  v_clean_reason text := pg_catalog.btrim(COALESCE(p_reason, ''));
  v_appeal_id uuid;
  v_owner uuid;
BEGIN
  IF v_role IS DISTINCT FROM 'authenticated' OR v_uid IS NULL THEN
    RAISE EXCEPTION 'Authenticated session required to submit an appeal.' USING ERRCODE = '42501';
  END IF;

  IF pg_catalog.length(v_clean_reason) < 10 OR pg_catalog.length(v_clean_reason) > 4000 THEN
    RAISE EXCEPTION 'Appeal reason must be between 10 and 4000 characters.' USING ERRCODE = '22023';
  END IF;

  IF p_restriction_id IS NOT NULL THEN
    SELECT user_id INTO v_owner FROM public.p2p_user_restrictions WHERE id = p_restriction_id;
    IF NOT FOUND OR v_owner <> v_uid THEN
      RAISE EXCEPTION 'Cannot appeal another user restriction.' USING ERRCODE = '42501';
    END IF;
  END IF;

  INSERT INTO public.p2p_appeals (user_id, restriction_id, event_id, trade_id, reason, evidence_refs, status)
  VALUES (v_uid, p_restriction_id, p_event_id, p_trade_id, v_clean_reason, COALESCE(p_evidence_refs, '[]'::jsonb), 'pending')
  RETURNING id INTO v_appeal_id;

  RETURN pg_catalog.jsonb_build_object('success', true, 'appeal_id', v_appeal_id, 'status', 'pending');
END;
$function$;

REVOKE ALL ON FUNCTION public.submit_p2p_appeal(uuid, uuid, uuid, text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_p2p_appeal(uuid, uuid, uuid, text, jsonb) TO authenticated, service_role;
