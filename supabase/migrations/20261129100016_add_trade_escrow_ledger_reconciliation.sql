-- Restored local source for the already-applied Supabase migration
-- version 20261129100016 (add_trade_escrow_ledger_reconciliation).
-- Function body and ACL are taken from read-only pg_get_functiondef/pg_proc
-- inspection of paxonesflow. This file restores repository source only; it
-- must not be reapplied to the production database.

CREATE OR REPLACE FUNCTION public.reconcile_trade_escrow_ledger(p_trade_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = ''
AS $function$
DECLARE
  v_trade public.trades%ROWTYPE;
  v_total numeric;
  v_lock_count integer := 0;
  v_release_seller_count integer := 0;
  v_release_buyer_count integer := 0;
  v_cancel_refund_count integer := 0;
  v_expiry_refund_count integer := 0;
  v_open_dispute_count integer := 0;
  v_state text;
  v_escrow_state text;
  v_issues text[] := ARRAY[]::text[];
BEGIN
  IF p_trade_id IS NULL THEN
    RAISE EXCEPTION 'Trade ID is required.' USING ERRCODE = '22004';
  END IF;

  SELECT * INTO v_trade
  FROM public.trades
  WHERE id = p_trade_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Trade % was not found.', p_trade_id USING ERRCODE = 'P0002';
  END IF;

  v_state := lower(coalesce(v_trade.status::text, ''));
  v_escrow_state := lower(coalesce(v_trade.escrow_status::text, ''));
  v_total := v_trade.crypto_amount + coalesce(v_trade.escrow_fee, 0);

  IF v_trade.seller_id IS NULL OR v_trade.buyer_id IS NULL
     OR v_trade.seller_id = v_trade.buyer_id
     OR v_trade.crypto IS NULL OR v_trade.crypto <> upper(btrim(v_trade.crypto))
     OR v_trade.crypto NOT IN ('USDT', 'BTC', 'ETH', 'LTC')
     OR v_trade.asset IS DISTINCT FROM v_trade.crypto
     OR v_trade.asset_code IS DISTINCT FROM v_trade.crypto
     OR v_trade.crypto_currency IS DISTINCT FROM v_trade.crypto
     OR v_trade.crypto_amount IS NULL OR v_trade.crypto_amount <= 0
     OR COALESCE(v_trade.escrow_fee, 0) < 0
     OR v_total IS NULL OR v_total <= 0
     OR v_total::text IN ('NaN', 'Infinity', '-Infinity') THEN
    v_issues := array_append(v_issues, 'TRADE_IDENTITY_OR_AMOUNT_INVALID');
  END IF;

  SELECT count(*)::integer INTO v_lock_count
  FROM public.ledger_entries le
  WHERE le.idempotency_key = 'trade_escrow_lock:' || p_trade_id::text
    AND le.reference_id = 'trade:' || p_trade_id::text
    AND le.user_id::text = v_trade.seller_id::text
    AND le.crypto = v_trade.crypto AND le.asset = v_trade.crypto
    AND le.amount = -v_total AND le.status = 'completed';

  SELECT count(*)::integer INTO v_release_seller_count
  FROM public.ledger_entries le
  WHERE le.idempotency_key = 'trade_release_seller:' || p_trade_id::text
    AND le.reference_id = 'trade_rel_seller:' || p_trade_id::text
    AND le.user_id::text = v_trade.seller_id::text
    AND le.crypto = v_trade.crypto AND le.asset = v_trade.crypto
    AND le.amount = 0 AND le.status = 'completed';

  SELECT count(*)::integer INTO v_release_buyer_count
  FROM public.ledger_entries le
  WHERE le.idempotency_key = 'trade_release_buyer:' || p_trade_id::text
    AND le.reference_id = 'trade_rel_buyer:' || p_trade_id::text
    AND le.user_id::text = v_trade.buyer_id::text
    AND le.crypto = v_trade.crypto AND le.asset = v_trade.crypto
    AND le.amount = v_trade.crypto_amount AND le.status = 'completed';

  SELECT count(*)::integer INTO v_cancel_refund_count
  FROM public.ledger_entries le
  WHERE le.idempotency_key = 'trade_cancel_refund:' || p_trade_id::text
    AND le.reference_id = 'trade_can:' || p_trade_id::text
    AND le.user_id::text = v_trade.seller_id::text
    AND le.crypto = v_trade.crypto AND le.asset = v_trade.crypto
    AND le.amount = v_total AND le.status = 'completed';

  SELECT count(*)::integer INTO v_expiry_refund_count
  FROM public.ledger_entries le
  WHERE (
      (le.idempotency_key = 'trade_expire:' || p_trade_id::text
       AND le.reference_id = 'trade_exp:' || p_trade_id::text)
      OR le.reference_id = 'trade_expiry_refund:' || p_trade_id::text
    )
    AND le.user_id::text = v_trade.seller_id::text
    AND le.crypto = v_trade.crypto AND le.asset = v_trade.crypto
    AND le.amount = v_total AND le.status = 'completed';

  SELECT count(*)::integer INTO v_open_dispute_count
  FROM public.disputes d
  WHERE d.trade_id = p_trade_id AND lower(d.status::text) = 'open';

  IF v_lock_count <> 1 THEN
    v_issues := array_append(v_issues, 'ESCROW_LOCK_LEDGER_MISSING_OR_DUPLICATED');
  END IF;

  IF v_state IN ('completed', 'released') AND v_escrow_state = 'released' THEN
    IF v_release_seller_count <> 1 OR v_release_buyer_count <> 1 THEN
      v_issues := array_append(v_issues, 'RELEASE_LEDGER_PAIR_MISSING_OR_DUPLICATED');
    END IF;
    IF v_cancel_refund_count <> 0 OR v_expiry_refund_count <> 0 THEN
      v_issues := array_append(v_issues, 'CONFLICTING_REFUND_LEDGER_EXISTS');
    END IF;
  ELSIF v_state = 'cancelled' AND v_escrow_state = 'cancelled' THEN
    IF v_cancel_refund_count + v_expiry_refund_count <> 1 THEN
      v_issues := array_append(v_issues, 'CANCEL_REFUND_LEDGER_MISSING_OR_DUPLICATED');
    END IF;
    IF v_release_seller_count <> 0 OR v_release_buyer_count <> 0 THEN
      v_issues := array_append(v_issues, 'CONFLICTING_RELEASE_LEDGER_EXISTS');
    END IF;
  ELSIF v_state = 'expired' AND v_escrow_state IN ('expired', 'cancelled') THEN
    IF v_expiry_refund_count <> 1 THEN
      v_issues := array_append(v_issues, 'EXPIRY_REFUND_LEDGER_MISSING_OR_DUPLICATED');
    END IF;
    IF v_release_seller_count <> 0 OR v_release_buyer_count <> 0 OR v_cancel_refund_count <> 0 THEN
      v_issues := array_append(v_issues, 'CONFLICTING_TERMINAL_LEDGER_EXISTS');
    END IF;
  ELSIF v_state IN ('disputed', 'dispute') OR v_escrow_state IN ('disputed', 'dispute') THEN
    IF v_open_dispute_count <> 1 THEN
      v_issues := array_append(v_issues, 'OPEN_DISPUTE_RECORD_MISSING_OR_DUPLICATED');
    END IF;
    IF v_release_seller_count <> 0 OR v_release_buyer_count <> 0
       OR v_cancel_refund_count <> 0 OR v_expiry_refund_count <> 0 THEN
      v_issues := array_append(v_issues, 'DISPUTED_TRADE_ALREADY_HAS_TERMINAL_SETTLEMENT');
    END IF;
  ELSIF v_state IN ('created', 'pending', 'active', 'escrow_locked', 'payment_sent', 'paid', 'buyer_marked_paid')
     AND v_escrow_state IN ('pending', 'escrow_locked', 'locked', 'paid') THEN
    IF v_release_seller_count <> 0 OR v_release_buyer_count <> 0
       OR v_cancel_refund_count <> 0 OR v_expiry_refund_count <> 0 THEN
      v_issues := array_append(v_issues, 'ACTIVE_TRADE_HAS_TERMINAL_SETTLEMENT');
    END IF;
  ELSE
    v_issues := array_append(v_issues, 'TRADE_AND_ESCROW_STATES_INCONSISTENT');
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'trade_id', p_trade_id,
    'status', v_state,
    'escrow_status', v_escrow_state,
    'asset', v_trade.crypto,
    'crypto_amount', v_trade.crypto_amount,
    'escrow_fee', v_trade.escrow_fee,
    'total_escrow', v_total,
    'ledger_counts', pg_catalog.jsonb_build_object(
      'lock', v_lock_count,
      'release_seller', v_release_seller_count,
      'release_buyer', v_release_buyer_count,
      'cancel_refund', v_cancel_refund_count,
      'expiry_refund', v_expiry_refund_count,
      'open_disputes', v_open_dispute_count
    ),
    'consistent', pg_catalog.cardinality(v_issues) = 0,
    'issues', to_jsonb(v_issues)
  );
END;
$function$;

ALTER FUNCTION public.reconcile_trade_escrow_ledger(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.reconcile_trade_escrow_ledger(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reconcile_trade_escrow_ledger(UUID) TO service_role, postgres;
