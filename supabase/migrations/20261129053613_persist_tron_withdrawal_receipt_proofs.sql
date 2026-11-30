-- Persist canonical TRON success/failure receipts before a broadcasted withdrawal
-- can be completed or refunded. The worker independently verifies finality, the exact
-- USDT Transfer event or failed execution, and the durable signed payload. Service-role
-- RPCs bind that attestation to locked database identities; settlement/refund and a
-- terminal-state trigger require the current proof before changing financial state.
BEGIN;

DO $preflight$
BEGIN
    IF pg_catalog.to_regprocedure('extensions.digest(bytea,text)') IS NULL THEN
        RAISE EXCEPTION 'pgcrypto SHA-256 digest is required to validate durable TRON transaction IDs.';
    END IF;

    IF pg_catalog.to_regclass('public.onchain_tron_withdrawal_receipt_proofs') IS NOT NULL
       OR pg_catalog.to_regprocedure(
            'public.record_tron_withdrawal_receipt_proof(uuid,text,text,bigint,text,integer,numeric,text,integer,text,text,text,text,numeric,text)'
          ) IS NOT NULL
       OR pg_catalog.to_regprocedure(
            'public.invalidate_tron_withdrawal_receipt_proof(uuid,text,text)'
          ) IS NOT NULL
       OR pg_catalog.to_regprocedure(
            'public.guard_tron_withdrawal_terminal_receipt_proof()'
          ) IS NOT NULL THEN
        RAISE EXCEPTION 'Unexpected TRON withdrawal receipt-proof object already exists; manual reconciliation is required before this migration.';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM pg_catalog.pg_trigger t
        WHERE t.tgrelid = 'public.onchain_withdrawals'::regclass
          AND t.tgname = 'trg_guard_tron_withdrawal_terminal_receipt_proof'
          AND NOT t.tgisinternal
    ) THEN
        RAISE EXCEPTION 'Unexpected TRON terminal-state proof trigger already exists; refusing replacement.';
    END IF;
END;
$preflight$;

CREATE TABLE public.onchain_tron_withdrawal_receipt_proofs (
    withdrawal_id UUID PRIMARY KEY
        REFERENCES public.onchain_withdrawals(id) ON DELETE RESTRICT,
    network TEXT NOT NULL CHECK (network = 'TRC20'),
    tx_hash TEXT NOT NULL CHECK (tx_hash ~ '^[0-9a-f]{64}$'),
    receipt_result TEXT NOT NULL CHECK (receipt_result IN (
        'SUCCESS', 'FAILED', 'REVERT', 'OUT_OF_ENERGY', 'OUT_OF_TIME',
        'OUT_OF_BANDWIDTH', 'OUT_OF_MEMORY', 'CONTRACT_VALIDATE_ERROR',
        'CONTRACT_EXE_ERROR', 'ILLEGAL_OPERATION', 'DUP_TRANSACTION_ERROR',
        'BANDWIDTH_ERROR'
    )),
    block_number BIGINT NOT NULL CHECK (block_number > 0),
    block_hash TEXT NOT NULL CHECK (block_hash ~ '^[0-9a-f]{64}$'),
    confirmations INTEGER NOT NULL CHECK (confirmations >= 19),
    actual_gas_amount NUMERIC(36,18) NOT NULL CHECK (actual_gas_amount >= 0),
    gas_asset TEXT NOT NULL CHECK (gas_asset = 'TRX'),
    raw_data_hex TEXT NOT NULL CHECK (
        raw_data_hex ~ '^[0-9a-f]+$' AND pg_catalog.length(raw_data_hex) % 2 = 0
    ),
    payout_event_index INTEGER CHECK (payout_event_index IS NULL OR payout_event_index >= 0),
    payout_token_contract_hex TEXT CHECK (
        payout_token_contract_hex IS NULL OR payout_token_contract_hex ~ '^41[0-9a-f]{40}$'
    ),
    payout_from_hex TEXT CHECK (
        payout_from_hex IS NULL OR payout_from_hex ~ '^41[0-9a-f]{40}$'
    ),
    payout_to_address TEXT,
    payout_to_hex TEXT CHECK (
        payout_to_hex IS NULL OR payout_to_hex ~ '^[0-9a-f]{40}$'
    ),
    payout_amount_units NUMERIC(78,0) CHECK (
        payout_amount_units IS NULL OR payout_amount_units > 0
    ),
    payout_call_data TEXT CHECK (
        payout_call_data IS NULL OR (
            payout_call_data ~ '^a9059cbb[0-9a-f]{128}$'
            AND pg_catalog.length(payout_call_data) = 136
        )
    ),
    CONSTRAINT ck_tron_receipt_payout_event_matches_outcome CHECK (
        (receipt_result = 'SUCCESS'
          AND payout_event_index IS NOT NULL
          AND payout_token_contract_hex IS NOT NULL
          AND payout_from_hex IS NOT NULL
          AND payout_to_address IS NOT NULL
          AND payout_to_hex IS NOT NULL
          AND payout_amount_units IS NOT NULL
          AND payout_call_data IS NOT NULL)
        OR
        (receipt_result <> 'SUCCESS'
          AND payout_event_index IS NULL
          AND payout_token_contract_hex IS NULL
          AND payout_from_hex IS NULL
          AND payout_to_address IS NULL
          AND payout_to_hex IS NULL
          AND payout_amount_units IS NULL
          AND payout_call_data IS NULL
          AND actual_gas_amount > 0)
    ),
    is_current_canonical BOOLEAN NOT NULL DEFAULT TRUE,
    invalidated_at TIMESTAMPTZ,
    invalidated_reason TEXT CHECK (
        invalidated_reason IS NULL OR pg_catalog.length(invalidated_reason) <= 1000
    ),
    verified_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
    created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
    CONSTRAINT uq_onchain_tron_withdrawal_receipt_network_hash UNIQUE (network, tx_hash)
);

ALTER TABLE public.onchain_tron_withdrawal_receipt_proofs ENABLE ROW LEVEL SECURITY;
CREATE POLICY deny_anon_authenticated_access
    ON public.onchain_tron_withdrawal_receipt_proofs
    FOR ALL TO anon, authenticated
    USING (false) WITH CHECK (false);

REVOKE ALL PRIVILEGES ON TABLE public.onchain_tron_withdrawal_receipt_proofs
    FROM PUBLIC, anon, authenticated, service_role, supabase_auth_admin;

CREATE FUNCTION public.record_tron_withdrawal_receipt_proof(
    p_withdrawal_id UUID,
    p_tx_hash TEXT,
    p_receipt_result TEXT,
    p_block_number BIGINT,
    p_block_hash TEXT,
    p_confirmations INTEGER,
    p_actual_gas_amount NUMERIC,
    p_gas_asset TEXT,
    p_payout_event_index INTEGER DEFAULT NULL,
    p_payout_token_contract_hex TEXT DEFAULT NULL,
    p_payout_from_hex TEXT DEFAULT NULL,
    p_payout_to_address TEXT DEFAULT NULL,
    p_payout_to_hex TEXT DEFAULT NULL,
    p_payout_amount_units NUMERIC DEFAULT NULL,
    p_payout_call_data TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_withdrawal public.onchain_withdrawals%ROWTYPE;
    v_paired public.withdrawals%ROWTYPE;
    v_broadcast public.onchain_withdrawal_broadcasts%ROWTYPE;
    v_signed JSONB;
    v_network TEXT := 'TRC20';
    v_hash TEXT := lower(pg_catalog.btrim(coalesce(p_tx_hash, '')));
    v_block_hash TEXT := lower(pg_catalog.btrim(coalesce(p_block_hash, '')));
    v_receipt_result TEXT := upper(pg_catalog.btrim(coalesce(p_receipt_result, '')));
    v_gas_asset TEXT := upper(pg_catalog.btrim(coalesce(p_gas_asset, '')));
    v_raw_data_hex TEXT;
    v_signed_call_data TEXT;
    v_signed_contract_value JSONB;
    v_rows INTEGER;
BEGIN
    IF auth.role() IS DISTINCT FROM 'service_role'
       AND current_setting('role', true) IS DISTINCT FROM 'service_role' THEN
        RAISE EXCEPTION 'Service role required to record TRON withdrawal receipt proofs'
            USING ERRCODE = '42501';
    END IF;

    IF p_withdrawal_id IS NULL
       OR v_hash !~ '^[0-9a-f]{64}$'
       OR v_receipt_result NOT IN (
           'SUCCESS', 'FAILED', 'REVERT', 'OUT_OF_ENERGY', 'OUT_OF_TIME',
           'OUT_OF_BANDWIDTH', 'OUT_OF_MEMORY', 'CONTRACT_VALIDATE_ERROR',
           'CONTRACT_EXE_ERROR', 'ILLEGAL_OPERATION', 'DUP_TRANSACTION_ERROR',
           'BANDWIDTH_ERROR'
       )
       OR p_block_number IS NULL OR p_block_number <= 0
       OR v_block_hash !~ '^[0-9a-f]{64}$'
       OR p_confirmations IS NULL OR p_confirmations < 19
       OR p_actual_gas_amount IS NULL OR p_actual_gas_amount < 0
       OR v_gas_asset IS DISTINCT FROM 'TRX'
       OR (v_receipt_result <> 'SUCCESS' AND p_actual_gas_amount <= 0)
       OR (v_receipt_result = 'SUCCESS' AND (
            p_payout_event_index IS NULL OR p_payout_event_index < 0
            OR p_payout_token_contract_hex IS NULL
            OR p_payout_from_hex IS NULL
            OR p_payout_to_address IS NULL
            OR p_payout_to_hex IS NULL
            OR p_payout_amount_units IS NULL
            OR p_payout_call_data IS NULL
          ))
       OR (v_receipt_result <> 'SUCCESS' AND (
            p_payout_event_index IS NOT NULL
            OR p_payout_token_contract_hex IS NOT NULL
            OR p_payout_from_hex IS NOT NULL
            OR p_payout_to_address IS NOT NULL
            OR p_payout_to_hex IS NOT NULL
            OR p_payout_amount_units IS NOT NULL
            OR p_payout_call_data IS NOT NULL
          )) THEN
        RAISE EXCEPTION 'Invalid finalized TRON withdrawal receipt proof payload'
            USING ERRCODE = '22023';
    END IF;

    SELECT *
      INTO v_withdrawal
    FROM public.onchain_withdrawals
    WHERE id = p_withdrawal_id
    FOR UPDATE;

    IF NOT FOUND
       OR upper(coalesce(v_withdrawal.network, '')) IS DISTINCT FROM v_network
       OR upper(coalesce(v_withdrawal.asset_symbol, '')) IS DISTINCT FROM 'USDT'
       OR lower(coalesce(v_withdrawal.tx_hash, '')) IS DISTINCT FROM v_hash
       OR upper(coalesce(v_withdrawal.status, '')) NOT IN (
           'BROADCASTED', 'PROCESSING', 'AMBIGUOUS_BROADCAST'
       ) THEN
        RAISE EXCEPTION 'TRON revert proof does not match an active canonical withdrawal'
            USING ERRCODE = '23514';
    END IF;

    SELECT *
      INTO v_paired
    FROM public.withdrawals
    WHERE id = p_withdrawal_id
    FOR UPDATE;

    IF NOT FOUND
       OR v_paired.user_id IS DISTINCT FROM v_withdrawal.user_id
       OR v_paired.amount IS DISTINCT FROM v_withdrawal.amount
       OR upper(coalesce(v_paired.asset_symbol, '')) IS DISTINCT FROM 'USDT'
       OR upper(coalesce(v_paired.network, '')) IS DISTINCT FROM 'TRC20'
       OR lower(coalesce(v_paired.tx_hash, '')) IS DISTINCT FROM v_hash
       OR lower(coalesce(v_paired.txid, '')) IS DISTINCT FROM v_hash
       OR lower(coalesce(v_paired.status, '')) NOT IN (
           'broadcasted', 'processing', 'ambiguous_broadcast'
       ) THEN
        RAISE EXCEPTION 'TRON revert proof does not match the paired withdrawal identity/hash/state'
            USING ERRCODE = '23514';
    END IF;

    SELECT *
      INTO v_broadcast
    FROM public.onchain_withdrawal_broadcasts
    WHERE withdrawal_id = p_withdrawal_id
    FOR UPDATE;

    IF NOT FOUND
       OR upper(coalesce(v_broadcast.network, '')) IS DISTINCT FROM v_network
       OR lower(coalesce(v_broadcast.tx_hash, '')) IS DISTINCT FROM v_hash
       OR nullif(pg_catalog.btrim(coalesce(v_broadcast.signed_tx, '')), '') IS NULL
       OR upper(coalesce(v_broadcast.status, '')) NOT IN (
           'READY_TO_BROADCAST', 'BROADCASTED', 'RECOVERY_REQUIRED'
       ) THEN
        RAISE EXCEPTION 'TRON revert proof is not bound to the durable signed broadcast record'
            USING ERRCODE = '23514';
    END IF;

    BEGIN
        v_signed := v_broadcast.signed_tx::jsonb;
    EXCEPTION WHEN others THEN
        RAISE EXCEPTION 'Persisted TRON signed payload is not valid JSON'
            USING ERRCODE = '23514';
    END;

    IF pg_catalog.jsonb_typeof(v_signed) IS DISTINCT FROM 'object'
       OR lower(coalesce(v_signed->>'txID', '')) IS DISTINCT FROM v_hash
       OR nullif(v_signed->>'raw_data_hex', '') IS NULL
       OR pg_catalog.jsonb_typeof(v_signed->'signature') IS DISTINCT FROM 'array' THEN
        RAISE EXCEPTION 'Persisted TRON signed payload does not match the failed transaction identity'
            USING ERRCODE = '23514';
    END IF;

    IF pg_catalog.jsonb_array_length(v_signed->'signature') < 1 THEN
        RAISE EXCEPTION 'Persisted TRON signed payload has no signature'
            USING ERRCODE = '23514';
    END IF;

    IF v_receipt_result = 'SUCCESS' THEN
        IF pg_catalog.jsonb_typeof(v_signed #> '{raw_data,contract}') IS DISTINCT FROM 'array' THEN
            RAISE EXCEPTION 'Successful TRON payout must have a durable signed contract array'
                USING ERRCODE = '23514';
        END IF;
        IF pg_catalog.jsonb_array_length(v_signed #> '{raw_data,contract}') <> 1 THEN
            RAISE EXCEPTION 'Successful TRON payout must have exactly one durable signed contract'
                USING ERRCODE = '23514';
        END IF;
        IF p_payout_amount_units > 9223372036854775807 THEN
            RAISE EXCEPTION 'TRON payout amount exceeds supported ABI verification range'
                USING ERRCODE = '22003';
        END IF;

        v_signed_contract_value := v_signed #> '{raw_data,contract,0,parameter,value}';
        v_signed_call_data := lower(pg_catalog.btrim(coalesce(v_signed_contract_value->>'data', '')));

        IF v_signed #>> '{raw_data,contract,0,type}' IS DISTINCT FROM 'TriggerSmartContract'
           OR p_payout_token_contract_hex !~ '^41[0-9a-f]{40}$'
           OR p_payout_from_hex !~ '^41[0-9a-f]{40}$'
           OR p_payout_to_hex !~ '^[0-9a-f]{40}$'
           OR p_payout_amount_units <= 0
           OR p_payout_amount_units <> pg_catalog.trunc(p_payout_amount_units)
           OR p_payout_amount_units > 9223372036854775807
           OR p_payout_amount_units IS DISTINCT FROM pg_catalog.trunc(v_withdrawal.amount * 1000000)
           OR p_payout_to_address IS DISTINCT FROM v_withdrawal.to_address
           OR lower(coalesce(v_signed_contract_value->>'contract_address', '')) IS DISTINCT FROM lower(p_payout_token_contract_hex)
           OR lower(coalesce(v_signed_contract_value->>'owner_address', '')) IS DISTINCT FROM lower(p_payout_from_hex)
           OR v_signed_call_data IS DISTINCT FROM lower(p_payout_call_data)
           OR pg_catalog.length(v_signed_call_data) <> 136
           OR pg_catalog.substr(v_signed_call_data, 1, 8) IS DISTINCT FROM 'a9059cbb'
           OR pg_catalog.substr(v_signed_call_data, 9, 64) IS DISTINCT FROM pg_catalog.lpad(lower(p_payout_to_hex), 64, '0')
           OR pg_catalog.substr(v_signed_call_data, 73, 64) IS DISTINCT FROM pg_catalog.lpad(pg_catalog.to_hex(p_payout_amount_units::bigint), 64, '0') THEN
            RAISE EXCEPTION 'TRON success payout event does not match the exact durable USDT transfer intent'
                USING ERRCODE = '23514';
        END IF;
    END IF;

    v_raw_data_hex := lower(pg_catalog.btrim(v_signed->>'raw_data_hex'));
    IF v_raw_data_hex !~ '^[0-9a-f]+$'
       OR pg_catalog.length(v_raw_data_hex) % 2 <> 0 THEN
        RAISE EXCEPTION 'Persisted TRON raw transaction data is malformed'
            USING ERRCODE = '23514';
    END IF;

    IF pg_catalog.encode(extensions.digest(pg_catalog.decode(v_raw_data_hex, 'hex'), 'sha256'), 'hex')
       IS DISTINCT FROM v_hash THEN
        RAISE EXCEPTION 'Persisted TRON raw transaction bytes do not hash to the canonical transaction ID'
            USING ERRCODE = '23514', DETAIL = 'TRON_DURABLE_RAW_DATA_HASH_MISMATCH';
    END IF;

    INSERT INTO public.onchain_tron_withdrawal_receipt_proofs (
        withdrawal_id, network, tx_hash, receipt_result,
        block_number, block_hash, confirmations, actual_gas_amount,
        gas_asset, raw_data_hex, payout_event_index, payout_token_contract_hex,
        payout_from_hex, payout_to_address, payout_to_hex, payout_amount_units,
        payout_call_data, is_current_canonical, invalidated_at,
        invalidated_reason, verified_at, updated_at
    )
    VALUES (
        p_withdrawal_id, v_network, v_hash, v_receipt_result,
        p_block_number, v_block_hash, p_confirmations, p_actual_gas_amount,
        v_gas_asset, v_raw_data_hex, p_payout_event_index,
        lower(p_payout_token_contract_hex), lower(p_payout_from_hex),
        p_payout_to_address, lower(p_payout_to_hex), p_payout_amount_units,
        lower(p_payout_call_data), TRUE, NULL, NULL,
        pg_catalog.clock_timestamp(), pg_catalog.clock_timestamp()
    )
    ON CONFLICT (withdrawal_id) DO UPDATE
    SET receipt_result = EXCLUDED.receipt_result,
        block_number = EXCLUDED.block_number,
        block_hash = EXCLUDED.block_hash,
        confirmations = EXCLUDED.confirmations,
        actual_gas_amount = EXCLUDED.actual_gas_amount,
        gas_asset = EXCLUDED.gas_asset,
        raw_data_hex = EXCLUDED.raw_data_hex,
        payout_event_index = EXCLUDED.payout_event_index,
        payout_token_contract_hex = EXCLUDED.payout_token_contract_hex,
        payout_from_hex = EXCLUDED.payout_from_hex,
        payout_to_address = EXCLUDED.payout_to_address,
        payout_to_hex = EXCLUDED.payout_to_hex,
        payout_amount_units = EXCLUDED.payout_amount_units,
        payout_call_data = EXCLUDED.payout_call_data,
        is_current_canonical = TRUE,
        invalidated_at = NULL,
        invalidated_reason = NULL,
        verified_at = pg_catalog.clock_timestamp(),
        updated_at = pg_catalog.clock_timestamp()
    WHERE public.onchain_tron_withdrawal_receipt_proofs.network = EXCLUDED.network
      AND public.onchain_tron_withdrawal_receipt_proofs.tx_hash = EXCLUDED.tx_hash
      AND public.onchain_tron_withdrawal_receipt_proofs.raw_data_hex = EXCLUDED.raw_data_hex;

    GET DIAGNOSTICS v_rows = ROW_COUNT;
    IF v_rows <> 1 THEN
        RAISE EXCEPTION 'TRON receipt proof conflicts with an existing withdrawal transaction identity'
            USING ERRCODE = '23505';
    END IF;

    RETURN pg_catalog.jsonb_build_object(
        'success', TRUE,
        'withdrawal_id', p_withdrawal_id,
        'tx_hash', v_hash,
        'receipt_result', v_receipt_result,
        'actual_gas_amount', p_actual_gas_amount,
        'gas_asset', v_gas_asset
    );
END;
$function$;

CREATE FUNCTION public.invalidate_tron_withdrawal_receipt_proof(
    p_withdrawal_id UUID,
    p_tx_hash TEXT,
    p_reason TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_withdrawal public.onchain_withdrawals%ROWTYPE;
    v_hash TEXT := lower(pg_catalog.btrim(coalesce(p_tx_hash, '')));
    v_rows INTEGER;
BEGIN
    IF auth.role() IS DISTINCT FROM 'service_role'
       AND current_setting('role', true) IS DISTINCT FROM 'service_role' THEN
        RAISE EXCEPTION 'Service role required to invalidate TRON withdrawal receipt proofs'
            USING ERRCODE = '42501';
    END IF;

    IF p_withdrawal_id IS NULL
       OR v_hash !~ '^[0-9a-f]{64}$'
       OR (p_reason IS NOT NULL AND pg_catalog.length(p_reason) > 1000) THEN
        RAISE EXCEPTION 'Invalid TRON receipt proof invalidation payload'
            USING ERRCODE = '22023';
    END IF;

    SELECT *
      INTO v_withdrawal
    FROM public.onchain_withdrawals
    WHERE id = p_withdrawal_id
    FOR UPDATE;

    IF NOT FOUND
       OR upper(coalesce(v_withdrawal.network, '')) IS DISTINCT FROM 'TRC20'
       OR lower(coalesce(v_withdrawal.tx_hash, '')) IS DISTINCT FROM v_hash
       OR upper(coalesce(v_withdrawal.status, '')) NOT IN (
           'READY_TO_BROADCAST', 'BROADCASTED', 'PROCESSING', 'AMBIGUOUS_BROADCAST'
       ) THEN
        RETURN pg_catalog.jsonb_build_object('success', TRUE, 'invalidated', FALSE);
    END IF;

    UPDATE public.onchain_tron_withdrawal_receipt_proofs
    SET is_current_canonical = FALSE,
        invalidated_at = pg_catalog.clock_timestamp(),
        invalidated_reason = left(
            coalesce(nullif(pg_catalog.btrim(p_reason), ''), 'TRON receipt proof revalidation required'),
            1000
        ),
        updated_at = pg_catalog.clock_timestamp()
    WHERE withdrawal_id = p_withdrawal_id
      AND network = 'TRC20'
      AND tx_hash = v_hash
      AND is_current_canonical IS TRUE;

    GET DIAGNOSTICS v_rows = ROW_COUNT;
    RETURN pg_catalog.jsonb_build_object('success', TRUE, 'invalidated', v_rows = 1);
END;
$function$;

REVOKE ALL ON FUNCTION public.record_tron_withdrawal_receipt_proof(
    UUID, TEXT, TEXT, BIGINT, TEXT, INTEGER, NUMERIC, TEXT,
    INTEGER, TEXT, TEXT, TEXT, TEXT, NUMERIC, TEXT
) FROM PUBLIC, anon, authenticated, supabase_auth_admin;
GRANT EXECUTE ON FUNCTION public.record_tron_withdrawal_receipt_proof(
    UUID, TEXT, TEXT, BIGINT, TEXT, INTEGER, NUMERIC, TEXT,
    INTEGER, TEXT, TEXT, TEXT, TEXT, NUMERIC, TEXT
) TO service_role, postgres;

REVOKE ALL ON FUNCTION public.invalidate_tron_withdrawal_receipt_proof(
    UUID, TEXT, TEXT
) FROM PUBLIC, anon, authenticated, supabase_auth_admin;
GRANT EXECUTE ON FUNCTION public.invalidate_tron_withdrawal_receipt_proof(
    UUID, TEXT, TEXT
) TO service_role, postgres;

-- Add the database-side guard to both the first refund and an idempotent retry.
DO $migration$
DECLARE
    v_oid regprocedure := to_regprocedure(
        'public.process_failed_withdrawal(uuid,text,numeric,text,boolean)'
    );
    v_definition TEXT;
    v_original TEXT;
    v_old TEXT;
    v_new TEXT;
BEGIN
    IF v_oid IS NULL THEN
        RAISE EXCEPTION 'Canonical five-argument process_failed_withdrawal RPC is missing.';
    END IF;

    SELECT pg_catalog.pg_get_functiondef(v_oid)
      INTO v_definition;
    v_original := v_definition;

    IF pg_catalog.strpos(v_definition, 'v_mirror public.withdrawals%ROWTYPE;') = 0
       OR pg_catalog.strpos(v_definition, 'PAIRED_WITHDRAWAL_HASH_MISMATCH') = 0
       OR pg_catalog.strpos(v_definition, 'WITHDRAWAL_DURABLE_PAYLOAD_REFUND_GUARD') = 0
       OR pg_catalog.strpos(v_definition, 'onchain_withdrawal_receipt_proofs') = 0 THEN
        RAISE EXCEPTION 'EVM receipt, paired-settlement and durable refund protections must be installed before the TRON refund proof gate.';
    END IF;

    IF pg_catalog.strpos(v_definition, 'WITHDRAWAL_TRON_RECEIPT_PROOF_REPLAY_GUARD') > 0
       OR pg_catalog.strpos(v_definition, 'WITHDRAWAL_TRON_RECEIPT_PROOF_FIRST_WRITE_GUARD') > 0 THEN
        RAISE EXCEPTION 'TRON withdrawal receipt-proof refund guards already exist; refusing ambiguous reapplication.';
    END IF;

    v_old := $failed_replay_old$
  IF v_status = 'failed' THEN
$failed_replay_old$;

    v_new := $failed_replay_new$
  IF v_status = 'failed' THEN
    -- WITHDRAWAL_TRON_RECEIPT_PROOF_REPLAY_GUARD
    IF upper(coalesce(v_w.network, '')) = 'TRC20'
       AND v_hash IS NOT NULL
       AND NOT EXISTS (
         SELECT 1
         FROM public.onchain_tron_withdrawal_receipt_proofs proof
         JOIN public.onchain_withdrawal_broadcasts b
           ON b.withdrawal_id = proof.withdrawal_id
         WHERE proof.withdrawal_id = p_withdrawal_id
           AND proof.network = 'TRC20'
           AND proof.tx_hash = v_hash
           AND proof.receipt_result IN (
             'FAILED', 'REVERT', 'OUT_OF_ENERGY', 'OUT_OF_TIME',
             'OUT_OF_BANDWIDTH', 'OUT_OF_MEMORY', 'CONTRACT_VALIDATE_ERROR',
             'CONTRACT_EXE_ERROR', 'ILLEGAL_OPERATION', 'DUP_TRANSACTION_ERROR',
             'BANDWIDTH_ERROR'
           )
           AND proof.is_current_canonical IS TRUE
           AND proof.confirmations >= 19
           AND proof.actual_gas_amount = p_actual_gas_amount
           AND proof.gas_asset = 'TRX'
           AND lower(coalesce(b.tx_hash, '')) = v_hash
           AND upper(coalesce(b.network, '')) = 'TRC20'
           AND upper(coalesce(b.status, '')) IN (
             'READY_TO_BROADCAST', 'BROADCASTED', 'RECOVERY_REQUIRED', 'FAILED'
           )
           AND lower(coalesce(b.signed_tx::jsonb->>'txID', '')) = v_hash
           AND lower(coalesce(b.signed_tx::jsonb->>'raw_data_hex', '')) = proof.raw_data_hex
       ) THEN
      RAISE EXCEPTION 'TRON failed withdrawal replay requires its current persisted canonical receipt proof'
        USING ERRCODE = 'P0001', DETAIL = 'WITHDRAWAL_TRON_RECEIPT_PROOF_REQUIRED';
    END IF;
$failed_replay_new$;

    IF pg_catalog.strpos(v_definition, v_old) = 0 THEN
        RAISE EXCEPTION 'TRON failed-state replay insertion anchor drifted; no changes made.';
    END IF;
    v_definition := pg_catalog.replace(v_definition, v_old, v_new);

    v_old := $failed_first_write_old$
    IF upper(v_w.network) IN ('ERC20', 'BEP20') THEN
      IF NOT EXISTS (
        SELECT 1
        FROM public.onchain_withdrawal_receipt_proofs proof
        WHERE proof.withdrawal_id = p_withdrawal_id
          AND proof.network = upper(v_w.network)
          AND proof.tx_hash = v_hash
          AND proof.receipt_status = 0
          AND proof.is_current_canonical IS TRUE
          AND proof.transaction_nonce = v_w.nonce
          AND proof.confirmations >= CASE WHEN upper(v_w.network) = 'ERC20' THEN 12 ELSE 15 END
          AND proof.actual_gas_amount = p_actual_gas_amount
      ) THEN
        RAISE EXCEPTION 'EVM revert refund requires a persisted canonical failed receipt proof with matching measured gas';
      END IF;
    END IF;

    v_gas_asset := upper(pg_catalog.btrim(coalesce(p_gas_asset, '')));$failed_first_write_old$;

    v_new := $failed_first_write_new$
    IF upper(v_w.network) IN ('ERC20', 'BEP20') THEN
      IF NOT EXISTS (
        SELECT 1
        FROM public.onchain_withdrawal_receipt_proofs proof
        WHERE proof.withdrawal_id = p_withdrawal_id
          AND proof.network = upper(v_w.network)
          AND proof.tx_hash = v_hash
          AND proof.receipt_status = 0
          AND proof.is_current_canonical IS TRUE
          AND proof.transaction_nonce = v_w.nonce
          AND proof.confirmations >= CASE WHEN upper(v_w.network) = 'ERC20' THEN 12 ELSE 15 END
          AND proof.actual_gas_amount = p_actual_gas_amount
      ) THEN
        RAISE EXCEPTION 'EVM revert refund requires a persisted canonical failed receipt proof with matching measured gas';
      END IF;
    END IF;

    -- WITHDRAWAL_TRON_RECEIPT_PROOF_FIRST_WRITE_GUARD
    IF upper(coalesce(v_w.network, '')) = 'TRC20'
       AND (
         coalesce(p_actual_gas_amount, 0) <= 0
         OR upper(coalesce(p_gas_asset, '')) IS DISTINCT FROM 'TRX'
         OR NOT EXISTS (
           SELECT 1
           FROM public.onchain_tron_withdrawal_receipt_proofs proof
           JOIN public.onchain_withdrawal_broadcasts b
             ON b.withdrawal_id = proof.withdrawal_id
           WHERE proof.withdrawal_id = p_withdrawal_id
             AND proof.network = 'TRC20'
             AND proof.tx_hash = v_hash
             AND proof.receipt_result IN (
               'FAILED', 'REVERT', 'OUT_OF_ENERGY', 'OUT_OF_TIME',
               'OUT_OF_BANDWIDTH', 'OUT_OF_MEMORY', 'CONTRACT_VALIDATE_ERROR',
               'CONTRACT_EXE_ERROR', 'ILLEGAL_OPERATION', 'DUP_TRANSACTION_ERROR',
               'BANDWIDTH_ERROR'
             )
             AND proof.is_current_canonical IS TRUE
             AND proof.confirmations >= 19
             AND proof.actual_gas_amount = p_actual_gas_amount
             AND proof.gas_asset = 'TRX'
             AND lower(coalesce(b.tx_hash, '')) = v_hash
             AND upper(coalesce(b.network, '')) = 'TRC20'
             AND upper(coalesce(b.status, '')) IN (
               'READY_TO_BROADCAST', 'BROADCASTED', 'RECOVERY_REQUIRED'
             )
             AND lower(coalesce(b.signed_tx::jsonb->>'txID', '')) = v_hash
             AND lower(coalesce(b.signed_tx::jsonb->>'raw_data_hex', '')) = proof.raw_data_hex
         )
       ) THEN
      RAISE EXCEPTION 'TRON revert refund requires a persisted canonical failed receipt proof with matching measured TRX burn'
        USING ERRCODE = 'P0001', DETAIL = 'WITHDRAWAL_TRON_RECEIPT_PROOF_REQUIRED';
    END IF;

    v_gas_asset := upper(pg_catalog.btrim(coalesce(p_gas_asset, '')));$failed_first_write_new$;

    IF pg_catalog.strpos(v_definition, v_old) = 0
       OR pg_catalog.strpos(
            pg_catalog.substr(v_definition, pg_catalog.strpos(v_definition, v_old) + pg_catalog.length(v_old)),
            v_old
          ) <> 0 THEN
        RAISE EXCEPTION 'TRON first-write receipt-proof insertion anchor drifted or is ambiguous; no changes made.';
    END IF;
    v_definition := pg_catalog.replace(v_definition, v_old, v_new);

    IF v_definition = v_original
       OR pg_catalog.strpos(v_definition, 'WITHDRAWAL_TRON_RECEIPT_PROOF_REPLAY_GUARD') = 0
       OR pg_catalog.strpos(v_definition, 'WITHDRAWAL_TRON_RECEIPT_PROOF_FIRST_WRITE_GUARD') = 0 THEN
        RAISE EXCEPTION 'TRON withdrawal receipt-proof patch verification failed.';
    END IF;

    EXECUTE v_definition;
END;
$migration$;

-- Require the same persisted TRON success proof for first-time settlement and replay.
DO $completion_migration$
DECLARE
    v_oid regprocedure := to_regprocedure(
        'public.complete_onchain_withdrawal(uuid,text,numeric,text)'
    );
    v_definition TEXT;
    v_old TEXT;
    v_new TEXT;
    v_position INTEGER;
BEGIN
    IF v_oid IS NULL THEN
        RAISE EXCEPTION 'Canonical complete_onchain_withdrawal RPC is missing.';
    END IF;

    SELECT pg_catalog.pg_get_functiondef(v_oid)
      INTO v_definition;

    IF pg_catalog.strpos(v_definition, 'v_mirror public.withdrawals%ROWTYPE;') = 0
       OR pg_catalog.strpos(v_definition, 'PAIRED_WITHDRAWAL_HASH_MISMATCH') = 0
       OR pg_catalog.strpos(v_definition, 'onchain_withdrawal_receipt_proofs') = 0 THEN
        RAISE EXCEPTION 'EVM receipt and paired-settlement protections must be installed before the TRON completion proof gate.';
    END IF;

    IF pg_catalog.strpos(v_definition, 'WITHDRAWAL_TRON_RECEIPT_SUCCESS_PROOF_GUARD') > 0 THEN
        RAISE EXCEPTION 'TRON success receipt-proof guard already exists; refusing ambiguous reapplication.';
    END IF;

    v_old := $complete_status_old$
  v_status := lower(coalesce(v_w.status, ''));
$complete_status_old$;

    v_new := $complete_status_new$
  -- WITHDRAWAL_TRON_RECEIPT_SUCCESS_PROOF_GUARD
  IF upper(coalesce(v_w.network, '')) = 'TRC20'
     AND NOT EXISTS (
       SELECT 1
       FROM public.onchain_tron_withdrawal_receipt_proofs proof
       JOIN public.onchain_withdrawal_broadcasts b
         ON b.withdrawal_id = proof.withdrawal_id
       WHERE proof.withdrawal_id = p_withdrawal_id
         AND proof.network = 'TRC20'
         AND proof.tx_hash = v_hash
         AND proof.receipt_result = 'SUCCESS'
         AND proof.is_current_canonical IS TRUE
         AND proof.confirmations >= 19
         AND proof.actual_gas_amount = coalesce(p_actual_gas_amount, 0)
         AND upper(coalesce(p_gas_asset, '')) = 'TRX'
         AND proof.gas_asset = 'TRX'
         AND proof.raw_data_hex = lower(coalesce(b.signed_tx::jsonb->>'raw_data_hex', ''))
         AND proof.payout_token_contract_hex =
             lower(coalesce(b.signed_tx::jsonb #>> '{raw_data,contract,0,parameter,value,contract_address}', ''))
         AND proof.payout_from_hex =
             lower(coalesce(b.signed_tx::jsonb #>> '{raw_data,contract,0,parameter,value,owner_address}', ''))
         AND proof.payout_call_data =
             lower(coalesce(b.signed_tx::jsonb #>> '{raw_data,contract,0,parameter,value,data}', ''))
         AND proof.payout_to_address = v_w.to_address
         AND proof.payout_amount_units = pg_catalog.trunc(v_w.amount * 1000000)
         AND proof.payout_to_hex = pg_catalog.substr(proof.payout_call_data, 33, 40)
         AND lower(coalesce(b.tx_hash, '')) = v_hash
         AND upper(coalesce(b.network, '')) = 'TRC20'
         AND upper(coalesce(b.status, '')) IN (
           'READY_TO_BROADCAST', 'BROADCASTED', 'RECOVERY_REQUIRED', 'CONFIRMED'
         )
     ) THEN
    RAISE EXCEPTION 'TRON completion requires its current persisted canonical successful Transfer-event proof'
      USING ERRCODE = 'P0001', DETAIL = 'WITHDRAWAL_TRON_RECEIPT_SUCCESS_PROOF_REQUIRED';
  END IF;

  v_status := lower(coalesce(v_w.status, ''));
$complete_status_new$;

    v_position := pg_catalog.strpos(v_definition, v_old);
    IF v_position = 0
       OR pg_catalog.strpos(
            pg_catalog.substr(v_definition, v_position + pg_catalog.length(v_old)),
            v_old
          ) <> 0 THEN
        RAISE EXCEPTION 'Could not uniquely locate complete_onchain_withdrawal status proof insertion point.';
    END IF;

    v_definition := pg_catalog.replace(v_definition, v_old, v_new);

    IF pg_catalog.strpos(v_definition, 'WITHDRAWAL_TRON_RECEIPT_SUCCESS_PROOF_GUARD') = 0 THEN
        RAISE EXCEPTION 'TRON successful completion proof guard postcondition failed.';
    END IF;

    EXECUTE v_definition;
END;
$completion_migration$;

-- Defense in depth for any other privileged status writer: a hashed TRON
-- withdrawal cannot become COMPLETED/CONFIRMED or FAILED without a current
-- persisted proof matching the durable signed payload.
CREATE FUNCTION public.guard_tron_withdrawal_terminal_receipt_proof()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_hash TEXT := lower(pg_catalog.btrim(coalesce(NEW.tx_hash, '')));
    v_status TEXT := upper(coalesce(NEW.status, ''));
BEGIN
    IF NEW.status IS NOT DISTINCT FROM OLD.status THEN
        RETURN NEW;
    END IF;

    IF upper(coalesce(NEW.network, '')) = 'TRC20'
       AND v_hash <> ''
       AND v_status IN ('COMPLETED', 'CONFIRMED', 'FAILED', 'CANCELLED', 'CANCELED', 'REJECTED') THEN
        IF v_status IN ('COMPLETED', 'CONFIRMED') THEN
            IF NOT EXISTS (
                SELECT 1
                FROM public.onchain_tron_withdrawal_receipt_proofs proof
                JOIN public.onchain_withdrawal_broadcasts b
                  ON b.withdrawal_id = proof.withdrawal_id
                WHERE proof.withdrawal_id = NEW.id
                  AND proof.network = 'TRC20'
                  AND proof.tx_hash = v_hash
                  AND proof.receipt_result = 'SUCCESS'
                  AND proof.is_current_canonical IS TRUE
                  AND proof.confirmations >= 19
                  AND proof.payout_to_address = NEW.to_address
                  AND proof.payout_amount_units = pg_catalog.trunc(NEW.amount * 1000000)
                  AND proof.raw_data_hex = lower(coalesce(b.signed_tx::jsonb->>'raw_data_hex', ''))
                  AND pg_catalog.encode(extensions.digest(pg_catalog.decode(proof.raw_data_hex, 'hex'), 'sha256'), 'hex') = v_hash
                  AND proof.payout_token_contract_hex = lower(coalesce(b.signed_tx::jsonb #>> '{raw_data,contract,0,parameter,value,contract_address}', ''))
                  AND proof.payout_from_hex = lower(coalesce(b.signed_tx::jsonb #>> '{raw_data,contract,0,parameter,value,owner_address}', ''))
                  AND proof.payout_call_data = lower(coalesce(b.signed_tx::jsonb #>> '{raw_data,contract,0,parameter,value,data}', ''))
                  AND proof.payout_to_hex = pg_catalog.substr(proof.payout_call_data, 33, 40)
                  AND lower(coalesce(b.tx_hash, '')) = v_hash
                  AND upper(coalesce(b.network, '')) = 'TRC20'
                  AND upper(coalesce(b.status, '')) IN (
                      'READY_TO_BROADCAST', 'BROADCASTED', 'RECOVERY_REQUIRED', 'CONFIRMED'
                  )
            ) THEN
                RAISE EXCEPTION 'TRON withdrawal cannot be completed without its current successful receipt proof'
                    USING ERRCODE = 'P0001', DETAIL = 'WITHDRAWAL_TRON_RECEIPT_SUCCESS_PROOF_REQUIRED';
            END IF;
        ELSIF v_status IN ('FAILED', 'CANCELLED', 'CANCELED', 'REJECTED') THEN
            IF NOT EXISTS (
                SELECT 1
                FROM public.onchain_tron_withdrawal_receipt_proofs proof
                JOIN public.onchain_withdrawal_broadcasts b
                  ON b.withdrawal_id = proof.withdrawal_id
                WHERE proof.withdrawal_id = NEW.id
                  AND proof.network = 'TRC20'
                  AND proof.tx_hash = v_hash
                  AND proof.receipt_result IN (
                      'FAILED', 'REVERT', 'OUT_OF_ENERGY', 'OUT_OF_TIME',
                      'OUT_OF_BANDWIDTH', 'OUT_OF_MEMORY', 'CONTRACT_VALIDATE_ERROR',
                      'CONTRACT_EXE_ERROR', 'ILLEGAL_OPERATION', 'DUP_TRANSACTION_ERROR',
                      'BANDWIDTH_ERROR'
                  )
                  AND proof.is_current_canonical IS TRUE
                  AND proof.confirmations >= 19
                  AND proof.actual_gas_amount > 0
                  AND proof.gas_asset = 'TRX'
                  AND proof.raw_data_hex = lower(coalesce(b.signed_tx::jsonb->>'raw_data_hex', ''))
                  AND pg_catalog.encode(extensions.digest(pg_catalog.decode(proof.raw_data_hex, 'hex'), 'sha256'), 'hex') = v_hash
                  AND lower(coalesce(b.tx_hash, '')) = v_hash
                  AND upper(coalesce(b.network, '')) = 'TRC20'
                  AND upper(coalesce(b.status, '')) IN (
                      'READY_TO_BROADCAST', 'BROADCASTED', 'RECOVERY_REQUIRED'
                  )
            ) THEN
                RAISE EXCEPTION 'TRON withdrawal cannot be failed, cancelled or rejected after broadcast without its current failed receipt proof'
                    USING ERRCODE = 'P0001', DETAIL = 'WITHDRAWAL_TRON_RECEIPT_PROOF_REQUIRED';
            END IF;
        END IF;
    END IF;

    RETURN NEW;
END;
$function$;

CREATE TRIGGER trg_guard_tron_withdrawal_terminal_receipt_proof
BEFORE UPDATE OF status ON public.onchain_withdrawals
FOR EACH ROW
EXECUTE FUNCTION public.guard_tron_withdrawal_terminal_receipt_proof();

REVOKE ALL ON FUNCTION public.guard_tron_withdrawal_terminal_receipt_proof()
    FROM PUBLIC, anon, authenticated, supabase_auth_admin;
GRANT EXECUTE ON FUNCTION public.guard_tron_withdrawal_terminal_receipt_proof()
    TO service_role, postgres;

COMMIT;
