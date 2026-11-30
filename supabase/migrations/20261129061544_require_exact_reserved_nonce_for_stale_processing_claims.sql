-- A stale PROCESSING row may be freshly signed only when its nonce is
-- absent with no reservation, or exactly matches its still-RESERVED reservation.
-- Never allocate a replacement nonce for an orphaned/mismatched canonical nonce.
BEGIN;

DO $migration$
DECLARE
  v_claim_oid regprocedure := to_regprocedure(
    'public.claim_pending_withdrawals(integer,text)'
  );
  v_allocator_oid regprocedure := to_regprocedure(
    'public.allocate_onchain_withdrawal_nonce(uuid,text,text,text,bigint)'
  );
  v_claim_definition text;
  v_allocator_definition text;
  v_claim_old text;
  v_claim_new text;
  v_allocator_wallet_old text;
  v_allocator_wallet_new text;
  v_allocator_missing_old text;
  v_allocator_missing_new text;
BEGIN
  IF v_claim_oid IS NULL OR v_allocator_oid IS NULL THEN
    RAISE EXCEPTION 'Withdrawal claim and nonce allocator functions are required for exact reservation fencing';
  END IF;

  SELECT pg_catalog.pg_get_functiondef(v_claim_oid)
    INTO v_claim_definition;
  SELECT pg_catalog.pg_get_functiondef(v_allocator_oid)
    INTO v_allocator_definition;

  IF pg_catalog.strpos(v_claim_definition, 'WITHDRAWAL_STALE_PROCESSING_NONCE_STATE_GATE') = 0
     OR pg_catalog.strpos(v_claim_definition, 'WITHDRAWAL_STALE_PROCESSING_NONCE_IDENTITY_GATE') > 0 THEN
    RAISE EXCEPTION 'Expected stale-processing nonce-state gate is missing or already patched';
  END IF;

  v_claim_old := $old$
        AND NOT EXISTS (
          SELECT 1
          FROM public.onchain_withdrawal_nonce_reservations r
          WHERE r.withdrawal_id = w.id
            AND upper(coalesce(r.status, '')) <> 'RESERVED'
        )
      ) OR (
$old$;

  v_claim_new := $new$
        AND NOT EXISTS (
          SELECT 1
          FROM public.onchain_withdrawal_nonce_reservations r
          WHERE r.withdrawal_id = w.id
            AND upper(coalesce(r.status, '')) <> 'RESERVED'
        )
        -- WITHDRAWAL_STALE_PROCESSING_NONCE_IDENTITY_GATE
        -- A persisted canonical nonce must still have its exact RESERVED row.
        -- A missing/mismatched reservation is corruption, not permission to re-sign.
        AND NOT EXISTS (
          SELECT 1
          FROM public.onchain_withdrawal_nonce_reservations r
          WHERE r.withdrawal_id = w.id
            AND (
              upper(r.network) <> upper(w.network)
              OR (w.nonce IS NOT NULL AND r.nonce IS DISTINCT FROM w.nonce)
            )
        )
        AND (
          w.nonce IS NULL
          OR EXISTS (
            SELECT 1
            FROM public.onchain_withdrawal_nonce_reservations r
            WHERE r.withdrawal_id = w.id
              AND upper(r.network) = upper(w.network)
              AND r.nonce = w.nonce
              AND upper(r.status) = 'RESERVED'
          )
        )
      ) OR (
$new$;

  IF pg_catalog.strpos(v_claim_definition, v_claim_old) = 0 THEN
    RAISE EXCEPTION 'Stale-processing nonce identity patch anchor has drifted; no changes made';
  END IF;

  v_claim_definition := pg_catalog.replace(v_claim_definition, v_claim_old, v_claim_new);

  v_allocator_wallet_old := $old$
        IF upper(v_reservation.network) IS DISTINCT FROM v_network
           OR lower(v_reservation.wallet_address) IS DISTINCT FROM v_wallet THEN
            RAISE EXCEPTION 'Existing withdrawal nonce reservation does not match the network/hot wallet'
                USING ERRCODE = '23514';
        END IF;

        IF v_reservation.status <> 'RESERVED' THEN
$old$;

  v_allocator_wallet_new := $new$
        IF upper(v_reservation.network) IS DISTINCT FROM v_network
           OR lower(v_reservation.wallet_address) IS DISTINCT FROM v_wallet THEN
            RAISE EXCEPTION 'Existing withdrawal nonce reservation does not match the network/hot wallet'
                USING ERRCODE = '23514';
        END IF;

        IF v_withdrawal.nonce IS NOT NULL
           AND v_withdrawal.nonce IS DISTINCT FROM v_reservation.nonce THEN
            RAISE EXCEPTION 'Canonical withdrawal nonce does not match its reservation; manual reconciliation is required'
                USING ERRCODE = '23514';
        END IF;

        IF v_reservation.status <> 'RESERVED' THEN
$new$;

  IF pg_catalog.strpos(v_allocator_definition, v_allocator_wallet_old) = 0 THEN
    RAISE EXCEPTION 'Nonce allocator existing-reservation identity anchor has drifted; no changes made';
  END IF;
  v_allocator_definition := pg_catalog.replace(
    v_allocator_definition, v_allocator_wallet_old, v_allocator_wallet_new
  );

  v_allocator_missing_old := $old$
        RETURN v_reservation.nonce;
    END IF;

    -- Race-safe row initialization followed by the common chain-level lock.
$old$;

  v_allocator_missing_new := $new$
        RETURN v_reservation.nonce;
    END IF;

    IF v_withdrawal.nonce IS NOT NULL THEN
        RAISE EXCEPTION 'Canonical withdrawal nonce has no matching reservation; manual reconciliation is required'
            USING ERRCODE = '23514';
    END IF;

    -- Race-safe row initialization followed by the common chain-level lock.
$new$;

  IF pg_catalog.strpos(v_allocator_definition, v_allocator_missing_old) = 0 THEN
    RAISE EXCEPTION 'Nonce allocator missing-reservation identity anchor has drifted; no changes made';
  END IF;
  v_allocator_definition := pg_catalog.replace(
    v_allocator_definition, v_allocator_missing_old, v_allocator_missing_new
  );

  IF pg_catalog.strpos(v_claim_definition, 'WITHDRAWAL_STALE_PROCESSING_NONCE_IDENTITY_GATE') = 0
     OR pg_catalog.strpos(v_allocator_definition, 'Canonical withdrawal nonce does not match its reservation') = 0
     OR pg_catalog.strpos(v_allocator_definition, 'Canonical withdrawal nonce has no matching reservation') = 0 THEN
    RAISE EXCEPTION 'Exact withdrawal nonce reservation patch verification failed';
  END IF;

  EXECUTE v_allocator_definition;
  EXECUTE v_claim_definition;
END;
$migration$;

COMMENT ON FUNCTION public.allocate_onchain_withdrawal_nonce(uuid,text,text,text,bigint) IS
  'Allocates or reuses only an exact RESERVED nonce; rejects missing or mismatched reservations when the canonical withdrawal already carries a nonce.';

COMMENT ON FUNCTION public.claim_pending_withdrawals(integer,text) IS
  'Claims dispatch and exact-byte recovery rows; stale PROCESSING retries require an absent nonce with no reservation or an exact matching RESERVED nonce.';

NOTIFY pgrst, 'reload schema';

COMMIT;
