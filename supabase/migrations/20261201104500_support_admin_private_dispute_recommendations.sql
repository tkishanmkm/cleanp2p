BEGIN;

CREATE TABLE IF NOT EXISTS public.support_admin_dispute_recommendations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  dispute_id uuid NOT NULL REFERENCES public.disputes(id) ON DELETE RESTRICT,
  trade_id uuid NOT NULL REFERENCES public.trades(id) ON DELETE RESTRICT,
  support_admin_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  emergency_session_id uuid NOT NULL REFERENCES public.support_admin_emergency_sessions(id) ON DELETE RESTRICT,
  buyer_percent numeric(5,2) NOT NULL CHECK (buyer_percent >= 0 AND buyer_percent <= 100),
  seller_percent numeric(5,2) NOT NULL CHECK (seller_percent >= 0 AND seller_percent <= 100),
  reason text NOT NULL CHECK (char_length(btrim(reason)) BETWEEN 10 AND 2000),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved_pending_settlement','rejected','settled')),
  reviewed_by uuid REFERENCES auth.users(id) ON DELETE RESTRICT,
  reviewed_at timestamptz,
  review_note text,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT support_admin_dispute_recommendation_percent_sum CHECK (buyer_percent + seller_percent = 100)
);

CREATE UNIQUE INDEX IF NOT EXISTS support_admin_one_pending_dispute_recommendation
  ON public.support_admin_dispute_recommendations(dispute_id)
  WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS support_admin_dispute_recommendations_status_created_idx
  ON public.support_admin_dispute_recommendations(status, created_at DESC);

ALTER TABLE public.support_admin_dispute_recommendations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.support_admin_dispute_recommendations FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.support_admin_dispute_recommendations TO service_role;

CREATE OR REPLACE FUNCTION public.support_admin_submit_dispute_recommendation(
  p_support_admin_id uuid,
  p_emergency_session_id uuid,
  p_dispute_id uuid,
  p_buyer_percent numeric,
  p_reason text
) RETURNS jsonb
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
     OR p_buyer_percent < 0 OR p_buyer_percent > 100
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
$function$;

REVOKE ALL ON FUNCTION public.support_admin_submit_dispute_recommendation(uuid,uuid,uuid,numeric,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.support_admin_submit_dispute_recommendation(uuid,uuid,uuid,numeric,text) TO service_role;
ALTER FUNCTION public.support_admin_submit_dispute_recommendation(uuid,uuid,uuid,numeric,text) OWNER TO postgres;

COMMIT;