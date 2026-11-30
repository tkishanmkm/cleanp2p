-- Store and independently verify UTXO transaction inclusion using the
-- 80-byte block header and Electrum-style Merkle branch.
BEGIN;

DO $preflight$
BEGIN
  IF to_regclass('public.onchain_utxo_withdrawal_receipt_proofs') IS NULL THEN
    RAISE EXCEPTION 'UTXO receipt proof table must be installed before Merkle evidence';
  END IF;

  IF EXISTS (SELECT 1 FROM public.onchain_utxo_withdrawal_receipt_proofs) THEN
    RAISE EXCEPTION 'UTXO receipt proofs already exist; inspect and backfill Merkle evidence before enforcing NOT NULL';
  END IF;
END;
$preflight$;

ALTER TABLE public.onchain_utxo_withdrawal_receipt_proofs
  ADD COLUMN IF NOT EXISTS block_header_hex text,
  ADD COLUMN IF NOT EXISTS merkle_root text,
  ADD COLUMN IF NOT EXISTS merkle_branch jsonb,
  ADD COLUMN IF NOT EXISTS merkle_position integer;

CREATE OR REPLACE FUNCTION public.verify_utxo_merkle_inclusion_proof(
  p_tx_hash text,
  p_block_hash text,
  p_block_header_hex text,
  p_merkle_root text,
  p_merkle_branch jsonb,
  p_merkle_position integer
)
RETURNS boolean
LANGUAGE plpgsql
IMMUTABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_header bytea;
  v_header_hash text;
  v_header_merkle_root text;
  v_current_hash bytea;
  v_sibling_hash bytea;
  v_position integer;
  v_item jsonb;
  v_item_hash text;
  v_computed_root text;
  v_length integer;
  v_zero_bytea bytea;
BEGIN
  IF p_tx_hash IS NULL OR p_tx_hash !~ '^[0-9a-f]{64}$'
     OR p_block_hash IS NULL OR p_block_hash !~ '^[0-9a-f]{64}$'
     OR p_block_header_hex IS NULL OR p_block_header_hex !~ '^[0-9a-f]{160}$'
     OR p_merkle_root IS NULL OR p_merkle_root !~ '^[0-9a-f]{64}$'
     OR p_merkle_position IS NULL OR p_merkle_position < 0
     OR p_merkle_branch IS NULL THEN
    RETURN FALSE;
  END IF;

  IF pg_catalog.jsonb_typeof(p_merkle_branch) IS DISTINCT FROM 'array' THEN
    RETURN FALSE;
  END IF;

  IF pg_catalog.jsonb_array_length(p_merkle_branch) > 32 THEN
    RETURN FALSE;
  END IF;

  v_header := pg_catalog.decode(p_block_header_hex, 'hex');
  IF pg_catalog.octet_length(v_header) <> 80 THEN
    RETURN FALSE;
  END IF;

  -- Bitcoin/Litecoin block IDs and Merkle nodes are displayed in reverse byte
  -- order from the internal wire representation.
  v_header_hash := pg_catalog.encode(
    extensions.digest(
      extensions.digest(v_header, 'sha256'),
      'sha256'
    ),
    'hex'
  );

  -- Reverse the digest bytes into display order.
  v_length := pg_catalog.length(v_header_hash);
  v_header_hash := (
    SELECT string_agg(pg_catalog.substr(v_header_hash, p, 2), '' ORDER BY p DESC)
    FROM generate_series(1, v_length, 2) AS p
  );

  IF v_header_hash IS DISTINCT FROM p_block_hash THEN
    RETURN FALSE;
  END IF;

  -- The Merkle root occupies bytes 36..67 of the serialized 80-byte header.
  v_header_merkle_root := pg_catalog.encode(
    pg_catalog.substr(v_header, 37, 32),
    'hex'
  );
  v_length := pg_catalog.length(v_header_merkle_root);
  v_header_merkle_root := (
    SELECT string_agg(pg_catalog.substr(v_header_merkle_root, p, 2), '' ORDER BY p DESC)
    FROM generate_series(1, v_length, 2) AS p
  );

  IF v_header_merkle_root IS DISTINCT FROM p_merkle_root THEN
    RETURN FALSE;
  END IF;

  v_current_hash := pg_catalog.decode(p_tx_hash, 'hex');
  v_length := pg_catalog.octet_length(v_current_hash);
  v_zero_bytea := pg_catalog.decode(pg_catalog.repeat('00', v_length), 'hex');
  FOR i IN 0..v_length - 1 LOOP
    v_zero_bytea := pg_catalog.set_byte(
      v_zero_bytea,
      i,
      pg_catalog.get_byte(v_current_hash, v_length - 1 - i)
    );
  END LOOP;
  v_current_hash := v_zero_bytea;
  v_position := p_merkle_position;

  FOR v_item IN
    SELECT value FROM pg_catalog.jsonb_array_elements(p_merkle_branch)
  LOOP
    IF pg_catalog.jsonb_typeof(v_item) IS DISTINCT FROM 'string' THEN
      RETURN FALSE;
    END IF;

    v_item_hash := v_item #>> '{}';
    IF v_item_hash !~ '^[0-9a-f]{64}$' THEN
      RETURN FALSE;
    END IF;

    v_sibling_hash := pg_catalog.decode(v_item_hash, 'hex');
    v_length := pg_catalog.octet_length(v_sibling_hash);
    v_zero_bytea := pg_catalog.decode(pg_catalog.repeat('00', v_length), 'hex');
    FOR i IN 0..v_length - 1 LOOP
      v_zero_bytea := pg_catalog.set_byte(
        v_zero_bytea,
        i,
        pg_catalog.get_byte(v_sibling_hash, v_length - 1 - i)
      );
    END LOOP;
    v_sibling_hash := v_zero_bytea;

    IF (v_position % 2) = 1 THEN
      v_current_hash := extensions.digest(
        extensions.digest(v_sibling_hash || v_current_hash, 'sha256'),
        'sha256'
      );
    ELSE
      v_current_hash := extensions.digest(
        extensions.digest(v_current_hash || v_sibling_hash, 'sha256'),
        'sha256'
      );
    END IF;

    v_position := v_position / 2;
  END LOOP;

  IF v_position <> 0 THEN
    RETURN FALSE;
  END IF;

  v_computed_root := pg_catalog.encode(v_current_hash, 'hex');
  v_length := pg_catalog.length(v_computed_root);
  v_computed_root := (
    SELECT string_agg(pg_catalog.substr(v_computed_root, p, 2), '' ORDER BY p DESC)
    FROM generate_series(1, v_length, 2) AS p
  );

  RETURN v_computed_root = p_merkle_root;
END;
$function$;

REVOKE ALL ON FUNCTION public.verify_utxo_merkle_inclusion_proof(text,text,text,text,jsonb,integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.verify_utxo_merkle_inclusion_proof(text,text,text,text,jsonb,integer)
  TO postgres;

ALTER TABLE public.onchain_utxo_withdrawal_receipt_proofs
  ALTER COLUMN block_header_hex SET NOT NULL,
  ALTER COLUMN merkle_root SET NOT NULL,
  ALTER COLUMN merkle_branch SET NOT NULL,
  ALTER COLUMN merkle_position SET NOT NULL;

ALTER TABLE public.onchain_utxo_withdrawal_receipt_proofs
  ADD CONSTRAINT onchain_utxo_withdrawal_proof_header_hex_check
    CHECK (block_header_hex ~ '^[0-9a-f]{160}$'),
  ADD CONSTRAINT onchain_utxo_withdrawal_proof_merkle_root_check
    CHECK (merkle_root ~ '^[0-9a-f]{64}$'),
  ADD CONSTRAINT onchain_utxo_withdrawal_proof_merkle_position_check
    CHECK (merkle_position >= 0),
  ADD CONSTRAINT onchain_utxo_withdrawal_proof_merkle_branch_check
    CHECK (pg_catalog.jsonb_typeof(merkle_branch) = 'array'),
  ADD CONSTRAINT onchain_utxo_withdrawal_proof_merkle_valid_check
    CHECK (
      public.verify_utxo_merkle_inclusion_proof(
        tx_hash, block_hash, block_header_hex, merkle_root, merkle_branch, merkle_position
      )
    );

CREATE OR REPLACE FUNCTION public.record_utxo_withdrawal_receipt_proof_lease(
  p_withdrawal_id uuid,
  p_network text,
  p_tx_hash text,
  p_block_height bigint,
  p_block_hash text,
  p_confirmations integer,
  p_destination_address text,
  p_output_index integer,
  p_amount_units numeric,
  p_fee_units numeric,
  p_confirmation_worker_id text,
  p_block_header_hex text,
  p_merkle_root text,
  p_merkle_branch jsonb,
  p_merkle_position integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_withdrawal public.onchain_withdrawals%ROWTYPE;
  v_network text := upper(pg_catalog.btrim(coalesce(p_network, '')));
  v_hash text := lower(pg_catalog.btrim(coalesce(p_tx_hash, '')));
  v_block_hash text := lower(pg_catalog.btrim(coalesce(p_block_hash, '')));
  v_required_confirmations integer;
  v_expected_units numeric;
  v_actual_fee_amount numeric(36,8);
  v_rows integer;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role'
     AND current_setting('role', true) IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service role required to persist UTXO withdrawal proof'
      USING ERRCODE = '42501';
  END IF;

  IF p_withdrawal_id IS NULL
     OR v_network NOT IN ('BTC', 'LTC')
     OR v_hash !~ '^[0-9a-f]{64}$'
     OR p_block_height IS NULL OR p_block_height <= 0
     OR v_block_hash !~ '^[0-9a-f]{64}$'
     OR p_confirmations IS NULL
     OR p_destination_address IS NULL
     OR p_output_index IS NULL OR p_output_index < 0
     OR p_amount_units IS NULL OR p_amount_units <= 0 OR pg_catalog.trunc(p_amount_units) <> p_amount_units
     OR p_fee_units IS NULL OR p_fee_units < 0 OR pg_catalog.trunc(p_fee_units) <> p_fee_units
     OR nullif(pg_catalog.btrim(coalesce(p_confirmation_worker_id, '')), '') IS NULL
     OR pg_catalog.length(p_confirmation_worker_id) > 128
     OR public.verify_utxo_merkle_inclusion_proof(
       v_hash, v_block_hash, p_block_header_hex, p_merkle_root, p_merkle_branch, p_merkle_position
     ) IS NOT TRUE THEN
    RAISE EXCEPTION 'Invalid UTXO withdrawal Merkle receipt proof payload'
      USING ERRCODE = '22023';
  END IF;

  v_required_confirmations := CASE WHEN v_network = 'BTC' THEN 3 ELSE 6 END;
  IF p_confirmations < v_required_confirmations THEN
    RAISE EXCEPTION 'UTXO withdrawal receipt does not meet configured finality'
      USING ERRCODE = '23514';
  END IF;

  SELECT w.* INTO v_withdrawal
  FROM public.onchain_withdrawals AS w
  WHERE w.id = p_withdrawal_id
  FOR UPDATE;

  IF NOT FOUND
     OR v_withdrawal.confirmation_worker_id IS DISTINCT FROM p_confirmation_worker_id
     OR v_withdrawal.confirmation_lease_expires_at IS NULL
     OR v_withdrawal.confirmation_lease_expires_at <= pg_catalog.clock_timestamp()
     OR upper(coalesce(v_withdrawal.network, '')) <> v_network
     OR upper(coalesce(v_withdrawal.asset_symbol, '')) <> v_network
     OR lower(coalesce(v_withdrawal.tx_hash, '')) <> v_hash
     OR upper(coalesce(v_withdrawal.status, '')) NOT IN ('BROADCASTED', 'PROCESSING', 'AMBIGUOUS_BROADCAST')
     OR v_withdrawal.to_address IS DISTINCT FROM p_destination_address THEN
    RAISE EXCEPTION 'UTXO receipt proof does not match the current withdrawal confirmation lease and payout identity'
      USING ERRCODE = '23514';
  END IF;

  v_expected_units := v_withdrawal.amount * 100000000::numeric;
  IF pg_catalog.trunc(v_expected_units) <> v_expected_units
     OR p_amount_units IS DISTINCT FROM v_expected_units THEN
    RAISE EXCEPTION 'UTXO receipt output amount does not match the exact reserved withdrawal amount'
      USING ERRCODE = '23514';
  END IF;

  v_actual_fee_amount := p_fee_units / 100000000::numeric;

  INSERT INTO public.onchain_utxo_withdrawal_receipt_proofs (
    withdrawal_id, network, tx_hash, block_height, block_hash, confirmations,
    destination_address, output_index, amount_units, fee_units, actual_fee_amount,
    block_header_hex, merkle_root, merkle_branch, merkle_position,
    is_current_canonical, invalidated_at, invalidated_reason, verified_at, updated_at
  )
  VALUES (
    p_withdrawal_id, v_network, v_hash, p_block_height, v_block_hash, p_confirmations,
    p_destination_address, p_output_index, p_amount_units, p_fee_units, v_actual_fee_amount,
    lower(p_block_header_hex), lower(p_merkle_root), p_merkle_branch, p_merkle_position,
    TRUE, NULL, NULL, pg_catalog.clock_timestamp(), pg_catalog.clock_timestamp()
  )
  ON CONFLICT (withdrawal_id) DO UPDATE
  SET block_height = EXCLUDED.block_height,
      block_hash = EXCLUDED.block_hash,
      confirmations = EXCLUDED.confirmations,
      fee_units = EXCLUDED.fee_units,
      actual_fee_amount = EXCLUDED.actual_fee_amount,
      block_header_hex = EXCLUDED.block_header_hex,
      merkle_root = EXCLUDED.merkle_root,
      merkle_branch = EXCLUDED.merkle_branch,
      merkle_position = EXCLUDED.merkle_position,
      is_current_canonical = TRUE,
      invalidated_at = NULL,
      invalidated_reason = NULL,
      verified_at = pg_catalog.clock_timestamp(),
      updated_at = pg_catalog.clock_timestamp()
  WHERE public.onchain_utxo_withdrawal_receipt_proofs.network = EXCLUDED.network
    AND public.onchain_utxo_withdrawal_receipt_proofs.tx_hash = EXCLUDED.tx_hash
    AND public.onchain_utxo_withdrawal_receipt_proofs.destination_address = EXCLUDED.destination_address
    AND public.onchain_utxo_withdrawal_receipt_proofs.output_index = EXCLUDED.output_index
    AND public.onchain_utxo_withdrawal_receipt_proofs.amount_units = EXCLUDED.amount_units;

  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows <> 1 THEN
    RAISE EXCEPTION 'UTXO receipt proof conflicts with an existing immutable payout identity'
      USING ERRCODE = '23505';
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'success', true,
    'withdrawal_id', p_withdrawal_id,
    'tx_hash', v_hash,
    'block_height', p_block_height,
    'block_hash', v_block_hash,
    'confirmations', p_confirmations,
    'output_index', p_output_index,
    'amount_units', p_amount_units,
    'fee_units', p_fee_units,
    'actual_fee_amount', v_actual_fee_amount,
    'merkle_root', p_merkle_root,
    'merkle_position', p_merkle_position
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.record_utxo_withdrawal_receipt_proof_lease(
  uuid,text,text,bigint,text,integer,text,integer,numeric,numeric,text
) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.record_utxo_withdrawal_receipt_proof_lease(
  uuid,text,text,bigint,text,integer,text,integer,numeric,numeric,text
) TO postgres;

DROP FUNCTION public.record_utxo_withdrawal_receipt_proof_lease(
  uuid,text,text,bigint,text,integer,text,integer,numeric,numeric,text
);

REVOKE ALL ON FUNCTION public.record_utxo_withdrawal_receipt_proof_lease(
  uuid,text,text,bigint,text,integer,text,integer,numeric,numeric,text,text,text,jsonb,integer
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_utxo_withdrawal_receipt_proof_lease(
  uuid,text,text,bigint,text,integer,text,integer,numeric,numeric,text,text,text,jsonb,integer
) TO service_role, postgres;

COMMENT ON TABLE public.onchain_utxo_withdrawal_receipt_proofs IS
  'Canonical BTC/LTC receipt proofs with exact payout output, actual fee, 80-byte block header and verified transaction Merkle branch.';

NOTIFY pgrst, 'reload schema';

COMMIT;
