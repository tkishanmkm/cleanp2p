BEGIN;

CREATE OR REPLACE FUNCTION public.support_admin_submit_dispute_recommendation(p_support_admin_id uuid, p_emergency_session_id uuid, p_dispute_id uuid, p_buyer_percent numeric, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_reason text := pg_catalog.btrim(coalesce(p_reason, ''));
  v_dispute public.disputes%ROWTYPE;
  v_trade public.trades%ROWTYPE;
  v_email text;
  v_recommendation_id uuid;
  v_seller_percent numeric(5,2);
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role'
     AND current_setting('role', true) IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Trusted backend execution required.' USING ERRCODE = '42501';
  END IF;

  IF p_support_admin_id IS NULL OR p_emergency_session_id IS NULL OR p_dispute_id IS NULL
     OR p_buyer_percent IS NULL
     OR p_buyer_percent::text IN ('NaN','Infinity','-Infinity')
     OR p_buyer_percent < 0 OR p_buyer_percent > 100 OR p_buyer_percent <> pg_catalog.round(p_buyer_percent, 2)
     OR pg_catalog.length(v_reason) < 10 OR pg_catalog.length(v_reason) > 2000 THEN
    RAISE EXCEPTION 'A valid dispute, 0-100 buyer percentage, and 10-2000 character reason are required.'
      USING ERRCODE = '22023';
  END IF;

  PERFORM 1 FROM public.support_admin_grants g
   WHERE g.user_id = p_support_admin_id AND g.is_enabled IS TRUE
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'An enabled Support Admin grant is required.' USING ERRCODE = '42501';
  END IF;

  PERFORM 1 FROM public.profiles p
   WHERE p.id = p_support_admin_id
     AND pg_catalog.lower(coalesce(p.status::text,'')) = 'active'
     AND (nullif(pg_catalog.btrim(coalesce(p.account_status::text,'')), '') IS NULL
          OR pg_catalog.lower(p.account_status::text) IN ('active','verified'))
     AND NOT coalesce(p.is_admin,false)
     AND NOT coalesce(p.is_admin_account,false)
     AND pg_catalog.lower(coalesce(p.role::text,'')) NOT IN ('admin','superadmin')
     AND NOT coalesce(p.is_banned,false)
     AND NOT coalesce(p.is_suspended,false)
     AND NOT coalesce(p.is_restricted,false)
     AND NOT coalesce(p.is_on_hold,false)
     AND NOT coalesce(p.is_emergency_frozen,false)
     AND NOT coalesce(p.is_minor_restricted,false)
     AND (coalesce(p.admin_2fa_enabled,false) OR coalesce(p.is_2fa_enabled,false))
     AND NOT EXISTS (SELECT 1 FROM public.app_admins aa WHERE aa.user_id = p_support_admin_id)
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'An active, 2FA-enrolled Support Admin profile is required.' USING ERRCODE = '42501';
  END IF;

  PERFORM 1 FROM public.support_admin_emergency_sessions s
   WHERE s.id = p_emergency_session_id
     AND s.support_admin_id = p_support_admin_id
     AND s.revoked_at IS NULL
     AND s.expires_at > v_now
     AND s.two_factor_verified_at IS NOT NULL
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'An active emergency session with verified 2FA is required.' USING ERRCODE = '42501';
  END IF;

  SELECT d.* INTO v_dispute
    FROM public.disputes d
   WHERE d.id = p_dispute_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Dispute not found.' USING ERRCODE = 'P0002';
  END IF;
  IF pg_catalog.lower(coalesce(v_dispute.status::text,'')) <> 'open' THEN
    RAISE EXCEPTION 'Only an open dispute can receive a Support Admin recommendation.' USING ERRCODE = '55000';
  END IF;

  SELECT t.* INTO v_trade
    FROM public.trades t
   WHERE t.id = v_dispute.trade_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Dispute trade not found.' USING ERRCODE = 'P0002';
  END IF;
  IF NOT (
    pg_catalog.lower(coalesce(v_trade.status::text,'')) IN ('disputed','dispute')
    OR pg_catalog.lower(coalesce(v_trade.escrow_status,'')) = 'disputed'
    OR coalesce(v_trade.is_disputed,false)
  ) THEN
    RAISE EXCEPTION 'The associated trade is not in a disputed state.' USING ERRCODE = '55000';
  END IF;
  IF v_trade.buyer_id::text = v_trade.seller_id::text THEN
    RAISE EXCEPTION 'Trade participant identity is inconsistent.' USING ERRCODE = '55000';
  END IF;

  v_seller_percent := (100 - p_buyer_percent)::numeric(5,2);

  INSERT INTO public.support_admin_dispute_recommendations (
    dispute_id, trade_id, support_admin_id, emergency_session_id,
    buyer_percent, seller_percent, reason, status, created_at, updated_at
  ) VALUES (
    p_dispute_id, v_dispute.trade_id, p_support_admin_id, p_emergency_session_id,
    p_buyer_percent::numeric(5,2), v_seller_percent, v_reason, 'pending', v_now, v_now
  )
  RETURNING id INTO v_recommendation_id;

  SELECT nullif(pg_catalog.btrim(u.email),'') INTO v_email
    FROM auth.users u WHERE u.id = p_support_admin_id;

  INSERT INTO public.support_admin_activity (
    support_admin_id, emergency_session_id, action, target_type, target_id, outcome, details, created_at
  ) VALUES (
    p_support_admin_id, p_emergency_session_id, 'SUBMIT_DISPUTE_RECOMMENDATION',
    'dispute', p_dispute_id::text, 'success',
    pg_catalog.jsonb_build_object(
      'recommendation_id', v_recommendation_id,
      'trade_id', v_dispute.trade_id,
      'buyer_percent', p_buyer_percent::numeric(5,2),
      'seller_percent', v_seller_percent,
      'reason', v_reason,
      'visibility', 'admin_private',
      'created_at', v_now
    ), v_now
  );

  INSERT INTO public.admin_audit_logs (
    admin_id, admin_email, action, target_id, details, created_at
  ) VALUES (
    p_support_admin_id, v_email, 'SUPPORT_ADMIN_DISPUTE_RECOMMENDATION_SUBMITTED',
    p_dispute_id::text,
    pg_catalog.jsonb_build_object(
      'recommendation_id', v_recommendation_id,
      'trade_id', v_dispute.trade_id,
      'buyer_percent', p_buyer_percent::numeric(5,2),
      'seller_percent', v_seller_percent,
      'reason', v_reason,
      'visibility', 'admin_private',
      'emergency_session_id', p_emergency_session_id,
      'created_at', v_now
    ), v_now
  );

  RETURN pg_catalog.jsonb_build_object(
    'success', true,
    'recommendation_id', v_recommendation_id,
    'dispute_id', p_dispute_id,
    'trade_id', v_dispute.trade_id,
    'buyer_percent', p_buyer_percent::numeric(5,2),
    'seller_percent', v_seller_percent,
    'status', 'pending'
  );
END;
$function$
;
REVOKE ALL ON FUNCTION public.support_admin_submit_dispute_recommendation(uuid,uuid,uuid,numeric,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.support_admin_submit_dispute_recommendation(uuid,uuid,uuid,numeric,text) TO service_role;
ALTER FUNCTION public.support_admin_submit_dispute_recommendation(uuid,uuid,uuid,numeric,text) OWNER TO postgres;

CREATE OR REPLACE FUNCTION public.admin_review_support_dispute_recommendation(p_superadmin_id uuid, p_recommendation_id uuid, p_decision text, p_buyer_percent numeric, p_review_note text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_decision text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_decision,'')));
  v_note text := pg_catalog.btrim(coalesce(p_review_note,''));
  v_recommendation public.support_admin_dispute_recommendations%ROWTYPE;
  v_dispute public.disputes%ROWTYPE;
  v_trade public.trades%ROWTYPE;
  v_email text;
  v_buyer_percent numeric(5,2);
  v_seller_percent numeric(5,2);
  v_new_status text;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role'
     AND current_setting('role', true) IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Trusted backend execution required.' USING ERRCODE = '42501';
  END IF;
  IF p_superadmin_id IS NULL OR p_recommendation_id IS NULL
     OR v_decision NOT IN ('APPROVE','REJECT')
     OR pg_catalog.length(v_note) < 10 OR pg_catalog.length(v_note) > 2000 THEN
    RAISE EXCEPTION 'A Superadmin, recommendation, decision and 10-2000 character review note are required.'
      USING ERRCODE = '22023';
  END IF;
  IF NOT public.is_active_superadmin_identity(p_superadmin_id) THEN
    RAISE EXCEPTION 'An active Superadmin identity is required.' USING ERRCODE = '42501';
  END IF;

  SELECT r.* INTO v_recommendation
    FROM public.support_admin_dispute_recommendations r
   WHERE r.id = p_recommendation_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Support Admin recommendation not found.' USING ERRCODE = 'P0002';
  END IF;
  IF v_recommendation.status <> 'pending' THEN
    RAISE EXCEPTION 'Only pending recommendations can be reviewed.' USING ERRCODE = '55000';
  END IF;

  SELECT d.* INTO v_dispute
    FROM public.disputes d
   WHERE d.id = v_recommendation.dispute_id
   FOR UPDATE;
  IF NOT FOUND OR pg_catalog.lower(coalesce(v_dispute.status::text,'')) <> 'open' THEN
    RAISE EXCEPTION 'The dispute is no longer open.' USING ERRCODE = '55000';
  END IF;

  SELECT t.* INTO v_trade
    FROM public.trades t
   WHERE t.id = v_recommendation.trade_id
   FOR UPDATE;
  IF NOT FOUND OR NOT (
    pg_catalog.lower(coalesce(v_trade.status::text,'')) IN ('disputed','dispute')
    OR pg_catalog.lower(coalesce(v_trade.escrow_status,'')) = 'disputed'
    OR coalesce(v_trade.is_disputed,false)
  ) THEN
    RAISE EXCEPTION 'The associated trade is not in a disputed state.' USING ERRCODE = '55000';
  END IF;

  IF v_decision = 'APPROVE' THEN
    IF p_buyer_percent IS NULL OR p_buyer_percent::text IN ('NaN','Infinity','-Infinity')
       OR p_buyer_percent < 0 OR p_buyer_percent > 100 OR p_buyer_percent <> pg_catalog.round(p_buyer_percent, 2) THEN
      RAISE EXCEPTION 'Approved buyer share must be between 0 and 100.' USING ERRCODE = '22023';
    END IF;
    v_buyer_percent := p_buyer_percent::numeric(5,2);
    v_seller_percent := (100 - v_buyer_percent)::numeric(5,2);
    v_new_status := 'approved_pending_settlement';
  ELSE
    v_buyer_percent := v_recommendation.buyer_percent;
    v_seller_percent := v_recommendation.seller_percent;
    v_new_status := 'rejected';
  END IF;

  UPDATE public.support_admin_dispute_recommendations
     SET buyer_percent = v_buyer_percent,
         seller_percent = v_seller_percent,
         status = v_new_status,
         reviewed_by = p_superadmin_id,
         reviewed_at = v_now,
         review_note = v_note,
         updated_at = v_now
   WHERE id = p_recommendation_id;

  SELECT nullif(pg_catalog.btrim(u.email),'') INTO v_email
    FROM auth.users u WHERE u.id = p_superadmin_id;

  INSERT INTO public.admin_audit_logs (
    admin_id, admin_email, action, target_id, target_user_id, details, created_at
  ) VALUES (
    p_superadmin_id, v_email,
    CASE WHEN v_decision = 'APPROVE' THEN 'SUPERADMIN_APPROVED_SUPPORT_DISPUTE_RECOMMENDATION'
         ELSE 'SUPERADMIN_REJECTED_SUPPORT_DISPUTE_RECOMMENDATION' END,
    v_recommendation.dispute_id::text, v_recommendation.support_admin_id,
    pg_catalog.jsonb_build_object(
      'recommendation_id', p_recommendation_id,
      'trade_id', v_recommendation.trade_id,
      'decision', v_decision,
      'buyer_percent', v_buyer_percent,
      'seller_percent', v_seller_percent,
      'review_note', v_note,
      'status', v_new_status,
      'financial_settlement_executed', false,
      'reviewed_at', v_now
    ), v_now
  );

  RETURN pg_catalog.jsonb_build_object(
    'success', true,
    'recommendation_id', p_recommendation_id,
    'status', v_new_status,
    'buyer_percent', v_buyer_percent,
    'seller_percent', v_seller_percent,
    'financial_settlement_executed', false,
    'reviewed_at', v_now
  );
END;
$function$
;
REVOKE ALL ON FUNCTION public.admin_review_support_dispute_recommendation(uuid,uuid,text,numeric,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_review_support_dispute_recommendation(uuid,uuid,text,numeric,text) TO service_role;
ALTER FUNCTION public.admin_review_support_dispute_recommendation(uuid,uuid,text,numeric,text) OWNER TO postgres;

COMMIT;
