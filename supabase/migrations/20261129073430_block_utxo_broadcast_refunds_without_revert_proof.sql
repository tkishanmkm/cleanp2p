-- Prevent automatic refunds for broadcast BTC/LTC withdrawals.
-- Bitcoin-like transactions have no EVM-style reverted receipt. Once a tx hash
-- exists, keep the reserved liability for manual reconciliation rather than
-- treating an unknown, orphaned, conflicted or provider-unavailable tx as failed.
BEGIN;

DO $migration$
DECLARE
  v_refund_oid oid := pg_catalog.to_regprocedure(
    'public.process_failed_withdrawal(uuid,text,numeric,text,boolean)'
  );
  v_definition text;
  v_original text;
  v_old text := $old$  IF v_status = 'failed' THEN
    -- WITHDRAWAL_TRON_RECEIPT_PROOF_REPLAY_GUARD$old$;
  v_new text := $new$  -- WITHDRAWAL_UTXO_BROADCAST_REFUND_FAIL_CLOSED
  -- BTC/LTC do not expose an execution-revert receipt. Any known transaction
  -- hash must remain reserved for reconciliation; no provider 404, mempool
  -- absence, conflict, reorg or generic status can establish a safe refund.
  IF v_hash IS NOT NULL
     AND upper(coalesce(v_w.network, '')) IN ('BTC', 'LTC') THEN
    RAISE EXCEPTION 'Broadcast BTC/LTC withdrawal has no definitive revert receipt; automatic refund is prohibited'
      USING ERRCODE = 'P0001',
            DETAIL = 'UTXO_BROADCAST_REFUND_REQUIRES_MANUAL_RECONCILIATION';
  END IF;

  IF v_status = 'failed' THEN
    -- WITHDRAWAL_TRON_RECEIPT_PROOF_REPLAY_GUARD$new$;
  v_wrapper_oid oid := pg_catalog.to_regprocedure(
    'public.process_failed_withdrawal_with_confirmation_lease(uuid,text,text,numeric,text,boolean,text)'
  );
  v_owner text;
  v_security_definer boolean;
  v_config text[];
BEGIN
  IF v_refund_oid IS NULL OR v_wrapper_oid IS NULL THEN
    RAISE EXCEPTION 'Reviewed withdrawal refund function or confirmation lease wrapper is missing.';
  END IF;

  SELECT p.proowner::regrole::text, p.prosecdef, p.proconfig
    INTO v_owner, v_security_definer, v_config
  FROM pg_catalog.pg_proc p
  WHERE p.oid = v_refund_oid;

  IF v_owner IS DISTINCT FROM 'postgres'
     OR v_security_definer IS DISTINCT FROM TRUE
     OR NOT (coalesce(v_config, ARRAY[]::text[]) @> ARRAY['search_path=""']::text[]) THEN
    RAISE EXCEPTION 'Refund RPC owner, SECURITY DEFINER mode or empty search_path differs from the audited contract.';
  END IF;

  v_definition := pg_catalog.pg_get_functiondef(v_refund_oid);
  v_original := v_definition;

  IF pg_catalog.strpos(v_definition, 'WITHDRAWAL_UTXO_BROADCAST_REFUND_FAIL_CLOSED') > 0 THEN
    RAISE EXCEPTION 'UTXO refund failure guard is already installed; refusing duplicate patch.';
  END IF;

  IF pg_catalog.strpos(v_definition, v_old) = 0 THEN
    RAISE EXCEPTION 'Refund RPC replay-guard insertion anchor is missing or ambiguous; no change applied.';
  END IF;

  v_definition := pg_catalog.replace(v_definition, v_old, v_new);

  IF v_definition = v_original
     OR pg_catalog.strpos(v_definition, 'UTXO_BROADCAST_REFUND_REQUIRES_MANUAL_RECONCILIATION') = 0
     OR pg_catalog.strpos(v_definition, 'WITHDRAWAL_TRON_RECEIPT_PROOF_REPLAY_GUARD') = 0 THEN
    RAISE EXCEPTION 'UTXO refund guard patch verification failed; no change applied.';
  END IF;

  EXECUTE v_definition;

  IF pg_catalog.has_function_privilege('anon', v_refund_oid, 'EXECUTE')
     OR pg_catalog.has_function_privilege('authenticated', v_refund_oid, 'EXECUTE')
     OR NOT pg_catalog.has_function_privilege('postgres', v_refund_oid, 'EXECUTE')
     OR NOT pg_catalog.has_function_privilege('service_role', v_wrapper_oid, 'EXECUTE')
     OR pg_catalog.has_function_privilege('anon', v_wrapper_oid, 'EXECUTE')
     OR pg_catalog.has_function_privilege('authenticated', v_wrapper_oid, 'EXECUTE') THEN
    RAISE EXCEPTION 'Withdrawal refund function grants differ from the reviewed backend-only contract.';
  END IF;
END;
$migration$;

NOTIFY pgrst, 'reload schema';
COMMIT;
