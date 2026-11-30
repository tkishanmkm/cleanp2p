-- Persist exact EVM payout event evidence and require it at the database
-- settlement boundary, not only in the confirmation worker.
BEGIN;

ALTER TABLE public.onchain_withdrawal_receipt_proofs
  ADD COLUMN IF NOT EXISTS payout_kind text,
  ADD COLUMN IF NOT EXISTS payout_from_address text,
  ADD COLUMN IF NOT EXISTS payout_to_address text,
  ADD COLUMN IF NOT EXISTS payout_amount_units numeric(78,0),
  ADD COLUMN IF NOT EXISTS payout_token_contract_address text,
  ADD COLUMN IF NOT EXISTS payout_event_index integer;

ALTER TABLE public.onchain_withdrawal_receipt_proofs
  DROP CONSTRAINT IF EXISTS onchain_withdrawal_receipt_proofs_payout_evidence_check,
  ADD CONSTRAINT onchain_withdrawal_receipt_proofs_payout_evidence_check
  CHECK (
    (
      payout_kind IS NULL
      AND payout_from_address IS NULL
      AND payout_to_address IS NULL
      AND payout_amount_units IS NULL
      AND payout_token_contract_address IS NULL
      AND payout_event_index IS NULL
    )
    OR
    (
      payout_kind IS NOT NULL
      AND payout_from_address IS NOT NULL
      AND payout_to_address IS NOT NULL
      AND payout_amount_units IS NOT NULL
      AND payout_kind IN ('native', 'erc20_transfer')
      AND payout_from_address ~ '^0x[0-9a-f]{40}$'
      AND payout_to_address ~ '^0x[0-9a-f]{40}$'
      AND payout_amount_units > 0
      AND (
        (
          payout_kind = 'native'
          AND payout_token_contract_address IS NULL
          AND payout_event_index IS NULL
        )
        OR
        (
          payout_kind = 'erc20_transfer'
          AND payout_token_contract_address IS NOT NULL
          AND payout_token_contract_address ~ '^0x[0-9a-f]{40}$'
          AND payout_event_index IS NOT NULL
          AND payout_event_index >= 0
        )
      )
    )
  );

CREATE OR REPLACE FUNCTION public.record_evm_withdrawal_receipt_proof_with_confirmation_lease(
  p_withdrawal_id uuid,
  p_network text,
  p_tx_hash text,
  p_receipt_status smallint,
  p_chain_id integer,
  p_transaction_nonce bigint,
  p_signer_address text,
  p_block_number bigint,
  p_block_hash text,
  p_confirmations integer,
  p_gas_used numeric,
  p_effective_gas_price numeric,
  p_confirmation_worker_id text,
  p_payout_kind text,
  p_payout_from_address text,
  p_payout_to_address text,
  p_payout_amount_units numeric,
  p_payout_token_contract_address text,
  p_payout_event_index integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_withdrawal public.onchain_withdrawals%ROWTYPE;
  v_network text := upper(pg_catalog.btrim(coalesce(p_network, '')));
  v_asset text;
  v_signer text := lower(pg_catalog.btrim(coalesce(p_signer_address, '')));
  v_payout_from text := lower(pg_catalog.btrim(coalesce(p_payout_from_address, '')));
  v_payout_to text := lower(pg_catalog.btrim(coalesce(p_payout_to_address, '')));
  v_token_contract text := lower(pg_catalog.btrim(coalesce(p_payout_token_contract_address, '')));
  v_expected_units numeric;
  v_result jsonb;
  v_rows integer;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role'
     AND current_setting('role', true) IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service role required to persist EVM payout receipt evidence'
      USING ERRCODE = '42501';
  END IF;

  SELECT w.* INTO v_withdrawal
  FROM public.onchain_withdrawals AS w
  WHERE w.id = p_withdrawal_id
  FOR UPDATE;

  IF NOT FOUND
     OR v_withdrawal.confirmation_worker_id IS DISTINCT FROM p_confirmation_worker_id
     OR v_withdrawal.confirmation_lease_expires_at IS NULL
     OR v_withdrawal.confirmation_lease_expires_at <= pg_catalog.clock_timestamp()
     OR lower(coalesce(v_withdrawal.tx_hash, '')) <> lower(pg_catalog.btrim(coalesce(p_tx_hash, '')))
     OR upper(coalesce(v_withdrawal.network, '')) <> v_network THEN
    RAISE EXCEPTION 'Active confirmation lease, exact EVM network and transaction hash are required for payout evidence'
      USING ERRCODE = '42501';
  END IF;

  v_asset := upper(pg_catalog.btrim(coalesce(v_withdrawal.asset_symbol, '')));

  IF p_receipt_status = 0 THEN
    IF p_payout_kind IS NOT NULL
       OR p_payout_from_address IS NOT NULL
       OR p_payout_to_address IS NOT NULL
       OR p_payout_amount_units IS NOT NULL
       OR p_payout_token_contract_address IS NOT NULL
       OR p_payout_event_index IS NOT NULL THEN
      RAISE EXCEPTION 'Reverted EVM transactions must not carry successful payout-event evidence'
        USING ERRCODE = '22023';
    END IF;
  ELSIF p_receipt_status = 1 THEN
    IF p_payout_kind IS NULL
       OR v_payout_from !~ '^0x[0-9a-f]{40}$'
       OR v_payout_to !~ '^0x[0-9a-f]{40}$'
       OR p_payout_amount_units IS NULL
       OR p_payout_amount_units <= 0
       OR pg_catalog.trunc(p_payout_amount_units) <> p_payout_amount_units
       OR v_payout_from <> v_signer
       OR v_payout_to <> lower(coalesce(v_withdrawal.to_address, '')) THEN
      RAISE EXCEPTION 'Successful EVM receipt requires exact hot-wallet sender, destination and positive integer payout units'
        USING ERRCODE = '23514';
    END IF;

    IF v_network = 'ERC20' AND v_asset = 'ETH' THEN
      v_expected_units := v_withdrawal.amount * 1000000000000000000::numeric;
      IF p_payout_kind IS DISTINCT FROM 'native'
         OR v_token_contract <> ''
         OR p_payout_token_contract_address IS NOT NULL
         OR p_payout_event_index IS NOT NULL THEN
        RAISE EXCEPTION 'ETH payout evidence must be an exact native transfer'
          USING ERRCODE = '23514';
      END IF;
    ELSIF v_network = 'BEP20' AND v_asset = 'BNB' THEN
      v_expected_units := v_withdrawal.amount * 1000000000000000000::numeric;
      IF p_payout_kind IS DISTINCT FROM 'native'
         OR p_payout_token_contract_address IS NOT NULL
         OR p_payout_event_index IS NOT NULL THEN
        RAISE EXCEPTION 'BNB payout evidence must be an exact native transfer'
          USING ERRCODE = '23514';
      END IF;
    ELSIF v_network = 'ERC20' AND v_asset = 'USDT' THEN
      v_expected_units := v_withdrawal.amount * 1000000::numeric;
      IF p_payout_kind IS DISTINCT FROM 'erc20_transfer'
         OR v_token_contract <> '0xdac17f958d2ee523a2206206994597c13d831ec7'
         OR p_payout_event_index IS NULL OR p_payout_event_index < 0 THEN
        RAISE EXCEPTION 'ERC20 USDT payout evidence must identify the canonical token Transfer event'
          USING ERRCODE = '23514';
      END IF;
    ELSIF v_network = 'BEP20' AND v_asset = 'USDT' THEN
      v_expected_units := v_withdrawal.amount * 1000000000000000000::numeric;
      IF p_payout_kind IS DISTINCT FROM 'erc20_transfer'
         OR v_token_contract <> '0x55d398326f99059ff775485246999027b3197955'
         OR p_payout_event_index IS NULL OR p_payout_event_index < 0 THEN
        RAISE EXCEPTION 'BEP20 USDT payout evidence must identify the canonical token Transfer event'
          USING ERRCODE = '23514';
      END IF;
    ELSE
      RAISE EXCEPTION 'Unsupported EVM withdrawal asset/network payout evidence combination'
        USING ERRCODE = '23514';
    END IF;

    IF v_expected_units IS NULL
       OR pg_catalog.trunc(v_expected_units) <> v_expected_units
       OR p_payout_amount_units IS DISTINCT FROM v_expected_units THEN
      RAISE EXCEPTION 'Persisted EVM payout amount units do not match the reserved withdrawal amount'
        USING ERRCODE = '23514';
    END IF;
  ELSE
    RAISE EXCEPTION 'EVM receipt status must be success or revert'
      USING ERRCODE = '22023';
  END IF;

  v_result := public.record_evm_withdrawal_receipt_proof(
    p_withdrawal_id,
    p_network,
    p_tx_hash,
    p_receipt_status,
    p_chain_id,
    p_transaction_nonce,
    p_signer_address,
    p_block_number,
    p_block_hash,
    p_confirmations,
    p_gas_used,
    p_effective_gas_price
  );

  IF coalesce((v_result->>'success')::boolean, false) IS DISTINCT FROM TRUE THEN
    RAISE EXCEPTION 'Base EVM receipt proof recorder did not confirm success'
      USING ERRCODE = 'P0001';
  END IF;

  UPDATE public.onchain_withdrawal_receipt_proofs
  SET payout_kind = p_payout_kind,
      payout_from_address = CASE WHEN p_payout_from_address IS NULL THEN NULL ELSE v_payout_from END,
      payout_to_address = CASE WHEN p_payout_to_address IS NULL THEN NULL ELSE v_payout_to END,
      payout_amount_units = p_payout_amount_units,
      payout_token_contract_address = CASE WHEN p_payout_token_contract_address IS NULL THEN NULL ELSE v_token_contract END,
      payout_event_index = p_payout_event_index,
      updated_at = pg_catalog.clock_timestamp()
  WHERE withdrawal_id = p_withdrawal_id
    AND network = v_network
    AND tx_hash = lower(pg_catalog.btrim(p_tx_hash))
    AND receipt_status = p_receipt_status
    AND is_current_canonical IS TRUE;

  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows <> 1 THEN
    RAISE EXCEPTION 'Exact canonical EVM payout receipt evidence row was not persisted'
      USING ERRCODE = 'P0001';
  END IF;

  RETURN v_result || pg_catalog.jsonb_build_object(
    'payout_kind', p_payout_kind,
    'payout_amount_units', p_payout_amount_units
  );
END;
$function$;

-- Remove the old lease wrapper: it could persist a success receipt without
-- supplying destination/amount/token-event evidence.
REVOKE ALL ON FUNCTION public.record_evm_withdrawal_receipt_proof_with_confirmation_lease(
  uuid,text,text,smallint,integer,bigint,text,bigint,text,integer,numeric,numeric,text
) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.record_evm_withdrawal_receipt_proof_with_confirmation_lease(
  uuid,text,text,smallint,integer,bigint,text,bigint,text,integer,numeric,numeric,text
) TO postgres;

DROP FUNCTION public.record_evm_withdrawal_receipt_proof_with_confirmation_lease(
  uuid,text,text,smallint,integer,bigint,text,bigint,text,integer,numeric,numeric,text
);

REVOKE ALL ON FUNCTION public.record_evm_withdrawal_receipt_proof_with_confirmation_lease(
  uuid,text,text,smallint,integer,bigint,text,bigint,text,integer,numeric,numeric,text,
  text,text,text,numeric,text,integer
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_evm_withdrawal_receipt_proof_with_confirmation_lease(
  uuid,text,text,smallint,integer,bigint,text,bigint,text,integer,numeric,numeric,text,
  text,text,text,numeric,text,integer
) TO service_role, postgres;

-- A successful EVM proof is not settlement evidence unless the exact native
-- transfer or canonical USDT Transfer event matches the reserved payout.
DO $migration$
DECLARE
  v_definition text;
  v_old text := $old$        AND proof.receipt_status = 1
        AND proof.is_current_canonical IS TRUE
        AND proof.transaction_nonce = v_w.nonce
        AND proof.confirmations >= CASE WHEN upper(v_w.network) = 'ERC20' THEN 12 ELSE 15 END
        AND proof.actual_gas_amount = coalesce(p_actual_gas_amount, 0)$old$;
  v_new text := $new$        AND proof.receipt_status = 1
        AND proof.is_current_canonical IS TRUE
        AND proof.transaction_nonce = v_w.nonce
        AND proof.confirmations >= CASE WHEN upper(v_w.network) = 'ERC20' THEN 12 ELSE 15 END
        AND proof.actual_gas_amount = coalesce(p_actual_gas_amount, 0)
        AND proof.payout_from_address = lower(proof.signer_address)
        AND proof.payout_to_address = lower(v_w.to_address)
        AND proof.payout_amount_units = v_w.amount * CASE
          WHEN upper(v_w.network) = 'ERC20' AND upper(v_w.asset_symbol) = 'USDT' THEN 1000000::numeric
          ELSE 1000000000000000000::numeric
        END
        AND (
          (
            upper(v_w.network) = 'ERC20'
            AND upper(v_w.asset_symbol) = 'ETH'
            AND proof.payout_kind = 'native'
            AND proof.payout_token_contract_address IS NULL
            AND proof.payout_event_index IS NULL
          )
          OR
          (
            upper(v_w.network) = 'BEP20'
            AND upper(v_w.asset_symbol) = 'BNB'
            AND proof.payout_kind = 'native'
            AND proof.payout_token_contract_address IS NULL
            AND proof.payout_event_index IS NULL
          )
          OR
          (
            upper(v_w.network) = 'ERC20'
            AND upper(v_w.asset_symbol) = 'USDT'
            AND proof.payout_kind = 'erc20_transfer'
            AND proof.payout_token_contract_address = '0xdac17f958d2ee523a2206206994597c13d831ec7'
            AND proof.payout_event_index >= 0
          )
          OR
          (
            upper(v_w.network) = 'BEP20'
            AND upper(v_w.asset_symbol) = 'USDT'
            AND proof.payout_kind = 'erc20_transfer'
            AND proof.payout_token_contract_address = '0x55d398326f99059ff775485246999027b3197955'
            AND proof.payout_event_index >= 0
          )
        )$new$;
  v_count integer;
BEGIN
  SELECT pg_catalog.pg_get_functiondef(
    'public.complete_onchain_withdrawal(uuid,text,numeric,text)'::regprocedure
  ) INTO v_definition;

  v_count := (
    pg_catalog.length(v_definition)
    - pg_catalog.length(pg_catalog.replace(v_definition, v_old, ''))
  ) / pg_catalog.length(v_old);

  IF v_count <> 2 THEN
    RAISE EXCEPTION 'Expected exactly two EVM success-proof gas guards in completion RPC; found %', v_count;
  END IF;

  v_definition := pg_catalog.replace(v_definition, v_old, v_new);

  IF pg_catalog.strpos(v_definition, 'proof.payout_token_contract_address') = 0 THEN
    RAISE EXCEPTION 'EVM payout-evidence settlement guard was not injected';
  END IF;

  EXECUTE v_definition;
END;
$migration$;

COMMENT ON TABLE public.onchain_withdrawal_receipt_proofs IS
  'Canonical EVM receipt proofs; successful receipts additionally require exact persisted native-transfer or ERC20 Transfer-event evidence matching the reserved withdrawal.';

COMMENT ON FUNCTION public.record_evm_withdrawal_receipt_proof_with_confirmation_lease(
  uuid,text,text,smallint,integer,bigint,text,bigint,text,integer,numeric,numeric,text,
  text,text,text,numeric,text,integer
) IS
  'Persists a canonical EVM receipt only for the active confirmation lease and binds successful receipt proofs to the exact payout sender, recipient, amount, token contract and Transfer event index.';

NOTIFY pgrst, 'reload schema';

COMMIT;
