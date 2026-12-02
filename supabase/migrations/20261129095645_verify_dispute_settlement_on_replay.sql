-- A resolved dispute is replayable only when its exact settlement and admin audit are present.
BEGIN;
DO $harden_resolved_dispute_replay$
DECLARE
  v_definition text;
  v_start integer;
  v_end integer;
  v_anchor text := '    -- 5. LOCK ASSOCIATED TRADE';
  v_replay text := $replay$
    IF LOWER(COALESCE(v_dispute.status::TEXT, '')) = 'resolved' THEN
        SELECT * INTO v_trade
        FROM public.trades
        WHERE id = v_dispute.trade_id
        FOR UPDATE;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'Resolved dispute has no associated trade; manual reconciliation required.'
              USING ERRCODE = 'P0001', DETAIL = 'RESOLVED_DISPUTE_TRADE_MISSING';
        END IF;
        IF v_dispute.winner_id IS NULL OR v_dispute.resolved_by IS NULL
           OR v_dispute.resolved_at IS NULL THEN
            RAISE EXCEPTION 'Resolved dispute is missing winner or resolver identity.'
              USING ERRCODE = 'P0001', DETAIL = 'RESOLVED_DISPUTE_IDENTITY_MISSING';
        END IF;

        IF v_dispute.winner_id::text = v_trade.buyer_id::text THEN
            IF LOWER(COALESCE(v_trade.status::text, '')) <> 'completed'
               OR LOWER(COALESCE(v_trade.escrow_status::text, '')) <> 'released'
               OR NOT EXISTS (
                 SELECT 1 FROM public.ledger_entries le
                 WHERE le.idempotency_key = 'trade_release_buyer:' || v_trade.id::text
                   AND le.user_id::text = v_trade.buyer_id::text
                   AND le.crypto = v_trade.crypto AND le.asset = v_trade.crypto
                   AND le.amount = v_trade.crypto_amount
               )
               OR NOT EXISTS (
                 SELECT 1 FROM public.ledger_entries le
                 WHERE le.idempotency_key = 'trade_release_seller:' || v_trade.id::text
                   AND le.user_id::text = v_trade.seller_id::text
                   AND le.crypto = v_trade.crypto AND le.asset = v_trade.crypto
                   AND le.amount = 0
               ) THEN
                RAISE EXCEPTION 'Buyer-winner dispute is not backed by exact escrow release ledgers.'
                  USING ERRCODE = 'P0001', DETAIL = 'DISPUTE_BUYER_SETTLEMENT_MISSING';
            END IF;
        ELSIF v_dispute.winner_id::text = v_trade.seller_id::text THEN
            IF LOWER(COALESCE(v_trade.status::text, '')) <> 'cancelled'
               OR LOWER(COALESCE(v_trade.escrow_status::text, '')) <> 'cancelled'
               OR NOT EXISTS (
                 SELECT 1 FROM public.ledger_entries le
                 WHERE le.idempotency_key = 'trade_cancel_refund:' || v_trade.id::text
                   AND le.reference_id = 'trade_can:' || v_trade.id::text
                   AND le.user_id::text = v_trade.seller_id::text
                   AND le.crypto = v_trade.crypto AND le.asset = v_trade.crypto
                   AND le.amount = v_trade.crypto_amount + COALESCE(v_trade.escrow_fee, 0)
               ) THEN
                RAISE EXCEPTION 'Seller-winner dispute is not backed by exact escrow refund ledger.'
                  USING ERRCODE = 'P0001', DETAIL = 'DISPUTE_SELLER_SETTLEMENT_MISSING';
            END IF;
        ELSE
            RAISE EXCEPTION 'Resolved dispute winner is not a trade participant.'
              USING ERRCODE = 'P0001', DETAIL = 'DISPUTE_WINNER_IDENTITY_MISMATCH';
        END IF;

        IF NOT EXISTS (
          SELECT 1 FROM public.admin_audit_logs al
          WHERE al.action = 'RESOLVE_TRADE_DISPUTE'
            AND al.target_id = v_trade.id::text
            AND al.details->>'dispute_id' = p_dispute_id::text
            AND al.target_user_id = v_dispute.winner_id
        ) THEN
            RAISE EXCEPTION 'Resolved dispute has no matching immutable admin audit record.'
              USING ERRCODE = 'P0001', DETAIL = 'DISPUTE_RESOLUTION_AUDIT_MISSING';
        END IF;

        RETURN jsonb_build_object(
            'success', true,
            'idempotent', true,
            'message', 'Dispute already resolved; settlement and audit verified.',
            'dispute_id', p_dispute_id,
            'trade_id', v_dispute.trade_id,
            'status', v_dispute.status,
            'resolution', v_dispute.resolution,
            'winner_id', v_dispute.winner_id,
            'resolved_by', v_dispute.resolved_by,
            'resolved_at', v_dispute.resolved_at
        );
    END IF;

$replay$;
BEGIN
  SELECT pg_catalog.pg_get_functiondef(
    'public.resolve_trade_dispute(uuid,text,uuid,uuid)'::regprocedure
  ) INTO v_definition;
  v_start := pg_catalog.strpos(v_definition,
    '    IF LOWER(COALESCE(v_dispute.status::TEXT, '''')) = ''resolved'' THEN');
  v_end := pg_catalog.strpos(v_definition, v_anchor);
  IF v_start = 0 OR v_end = 0 OR v_end <= v_start THEN
    RAISE EXCEPTION 'resolve_trade_dispute replay block boundaries not found';
  END IF;
  v_definition := pg_catalog.substr(v_definition, 1, v_start - 1)
    || v_replay
    || pg_catalog.substr(v_definition, v_end);
  EXECUTE v_definition;
END;
$harden_resolved_dispute_replay$;

ALTER FUNCTION public.resolve_trade_dispute(UUID, TEXT, UUID, UUID) SET search_path = '';
COMMIT;
