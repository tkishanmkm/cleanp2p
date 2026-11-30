-- Step 53: durable signed BTC/LTC withdrawal payload and input/output intent.
-- This does not add BTC/LTC to the withdrawal queue or broadcast any transaction.

ALTER TABLE public.onchain_withdrawal_broadcasts
  ADD COLUMN signed_utxo_intent jsonb,
  ADD COLUMN signed_utxo_intent_sha256 text;

ALTER TABLE public.onchain_withdrawal_broadcasts
  ADD CONSTRAINT onchain_withdrawal_broadcasts_utxo_intent_hash_check
    CHECK (
      (signed_utxo_intent_sha256 IS NULL OR signed_utxo_intent_sha256 ~ '^[0-9a-f]{64}$')
    ),
  ADD CONSTRAINT onchain_withdrawal_broadcasts_utxo_intent_network_check
    CHECK (
      (upper(network) IN ('BTC', 'LTC')
        AND signed_utxo_intent IS NOT NULL
        AND signed_utxo_intent_sha256 IS NOT NULL)
      OR
      (upper(network) NOT IN ('BTC', 'LTC')
        AND signed_utxo_intent IS NULL
        AND signed_utxo_intent_sha256 IS NULL)
    );

COMMENT ON COLUMN public.onchain_withdrawal_broadcasts.signed_utxo_intent IS
  'Immutable BTC/LTC transaction input/output manifest bound to the durable signed transaction bytes.';
COMMENT ON COLUMN public.onchain_withdrawal_broadcasts.signed_utxo_intent_sha256 IS
  'SHA-256 of signed_utxo_intent JSONB text; calculated by the database trigger.';

CREATE OR REPLACE FUNCTION public.guard_onchain_withdrawal_broadcast_record()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_signed jsonb;
  v_intent jsonb;
  v_withdrawal public.onchain_withdrawals%ROWTYPE;
  v_status text := upper(coalesce(NEW.status, ''));
  v_raw_data_hex text;
  v_signed_tx_sha256 text;
  v_signed_utxo_intent_sha256 text;
  v_payout_intent_hash text;
  v_input_count integer;
  v_unique_input_count integer;
  v_reserved_count integer;
  v_matched_input_count integer;
  v_output_count integer;
  v_unique_output_index_count integer;
  v_payout_count integer;
  v_change_count integer;
  v_input_total numeric;
  v_output_total numeric;
  v_manifest_input_total numeric;
  v_manifest_output_total numeric;
  v_manifest_fee numeric;
  v_payout_amount numeric;
  v_payout_output_amount numeric;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Durable signed withdrawal payloads cannot be deleted'
      USING ERRCODE = '55000';
  END IF;

  SELECT w.* INTO v_withdrawal
  FROM public.onchain_withdrawals AS w
  WHERE w.id = NEW.withdrawal_id;

  IF NOT FOUND
     OR upper(coalesce(v_withdrawal.network, '')) <> upper(coalesce(NEW.network, ''))
     OR (v_withdrawal.tx_hash IS NOT NULL AND lower(v_withdrawal.tx_hash) <> lower(NEW.tx_hash))
     OR (v_withdrawal.nonce IS NOT NULL AND v_withdrawal.nonce IS DISTINCT FROM NEW.nonce) THEN
    RAISE EXCEPTION 'Durable signed payload does not match its canonical withdrawal identity'
      USING ERRCODE = '23514';
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF upper(coalesce(v_withdrawal.status, '')) <> 'PROCESSING'
       OR v_withdrawal.worker_id IS DISTINCT FROM NEW.worker_id
       OR v_withdrawal.lease_expires_at IS NULL
       OR v_withdrawal.lease_expires_at <= pg_catalog.clock_timestamp() THEN
      RAISE EXCEPTION 'A current dispatch worker lease is required to persist signed bytes'
        USING ERRCODE = '42501';
    END IF;
  ELSE
    IF v_withdrawal.tx_hash IS NULL
       OR lower(v_withdrawal.tx_hash) <> lower(NEW.tx_hash)
       OR v_withdrawal.nonce IS DISTINCT FROM NEW.nonce THEN
      RAISE EXCEPTION 'Updated broadcast record does not match the persisted withdrawal hash and nonce'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  IF upper(coalesce(NEW.network, '')) NOT IN ('TRC20', 'ERC20', 'BEP20', 'BTC', 'LTC')
     OR nullif(pg_catalog.btrim(coalesce(NEW.signed_tx, '')), '') IS NULL
     OR v_status NOT IN ('READY_TO_BROADCAST', 'RECOVERY_REQUIRED', 'BROADCASTED', 'CONFIRMED', 'FAILED')
     OR (v_status = 'READY_TO_BROADCAST' AND nullif(pg_catalog.btrim(coalesce(NEW.worker_id, '')), '') IS NULL)
     OR (v_status IN ('CONFIRMED', 'FAILED') AND NEW.worker_id IS NOT NULL) THEN
    RAISE EXCEPTION 'Invalid durable signed withdrawal broadcast record or lease state'
      USING ERRCODE = '22023';
  END IF;

  IF upper(NEW.network) = 'TRC20' THEN
    IF lower(NEW.tx_hash) !~ '^[0-9a-f]{64}$' OR NEW.nonce IS NOT NULL
       OR NEW.signed_utxo_intent IS NOT NULL
       OR NEW.signed_utxo_intent_sha256 IS NOT NULL THEN
      RAISE EXCEPTION 'TRON signed withdrawal requires a 64-character txID, no nonce and no UTXO manifest'
        USING ERRCODE = '22023';
    END IF;

    BEGIN
      v_signed := NEW.signed_tx::jsonb;
    EXCEPTION WHEN others THEN
      RAISE EXCEPTION 'Signed TRON withdrawal payload is not valid JSON'
        USING ERRCODE = '22023';
    END;

    v_raw_data_hex := lower(coalesce(v_signed->>'raw_data_hex', ''));
    IF left(v_raw_data_hex, 2) = '0x' THEN
      v_raw_data_hex := pg_catalog.substr(v_raw_data_hex, 3);
    END IF;

    IF pg_catalog.jsonb_typeof(v_signed) IS DISTINCT FROM 'object'
       OR lower(coalesce(v_signed->>'txID', '')) IS DISTINCT FROM lower(NEW.tx_hash)
       OR v_raw_data_hex !~ '^[0-9a-f]+$'
       OR pg_catalog.length(v_raw_data_hex) % 2 <> 0
       OR pg_catalog.jsonb_typeof(v_signed->'signature') IS DISTINCT FROM 'array'
       OR pg_catalog.jsonb_array_length(v_signed->'signature') < 1
       OR lower(pg_catalog.encode(
            extensions.digest(pg_catalog.decode(v_raw_data_hex, 'hex'), 'sha256'),
            'hex'
          )) <> lower(NEW.tx_hash) THEN
      RAISE EXCEPTION 'TRON signed withdrawal raw_data_hex, txID or signature integrity check failed'
        USING ERRCODE = '23514';
    END IF;

    v_signed_tx_sha256 := lower(pg_catalog.encode(
      extensions.digest(pg_catalog.convert_to(NEW.signed_tx, 'UTF8'), 'sha256'),
      'hex'
    ));

  ELSIF upper(NEW.network) IN ('BTC', 'LTC') THEN
    IF lower(NEW.tx_hash) !~ '^[0-9a-f]{64}$'
       OR NEW.nonce IS NOT NULL
       OR NEW.signed_tx !~ '^[0-9a-f]+$'
       OR pg_catalog.length(NEW.signed_tx) % 2 <> 0
       OR pg_catalog.length(NEW.signed_tx) < 20
       OR pg_catalog.length(NEW.signed_tx) > 8000000
       OR pg_catalog.jsonb_typeof(NEW.signed_utxo_intent) IS DISTINCT FROM 'object'
       OR NEW.signed_utxo_intent_sha256 IS NOT NULL THEN
      RAISE EXCEPTION 'BTC/LTC signed withdrawal requires lowercase raw bytes, a txid, no nonce and a UTXO manifest'
        USING ERRCODE = '22023';
    END IF;

    v_intent := NEW.signed_utxo_intent;

    IF (v_intent->>'format_version') IS DISTINCT FROM '1'
       OR upper(coalesce(v_intent->>'network', '')) IS DISTINCT FROM upper(NEW.network)
       OR v_intent->>'destination_address' IS DISTINCT FROM v_withdrawal.to_address
       OR pg_catalog.jsonb_typeof(v_intent->'inputs') IS DISTINCT FROM 'array'
       OR pg_catalog.jsonb_typeof(v_intent->'outputs') IS DISTINCT FROM 'array' THEN
      RAISE EXCEPTION 'UTXO signed intent version, network, destination or arrays do not match the canonical withdrawal'
        USING ERRCODE = '23514';
    END IF;

    v_input_count := pg_catalog.jsonb_array_length(v_intent->'inputs');
    v_output_count := pg_catalog.jsonb_array_length(v_intent->'outputs');
    IF v_input_count < 1 OR v_input_count > 100 OR v_output_count < 1 OR v_output_count > 2 THEN
      RAISE EXCEPTION 'UTXO signed intent input/output count is outside supported limits'
        USING ERRCODE = '22023';
    END IF;

    IF EXISTS (
      SELECT 1
      FROM pg_catalog.jsonb_array_elements(v_intent->'inputs') AS i(value)
      WHERE pg_catalog.jsonb_typeof(i.value) IS DISTINCT FROM 'object'
         OR coalesce(i.value->>'txid', '') !~ '^[0-9a-f]{64}$'
         OR coalesce(i.value->>'vout', '') !~ '^(0|[1-9][0-9]{0,9})$'
         OR (i.value->>'vout')::numeric > 2147483647
         OR coalesce(i.value->>'value_sat', '') !~ '^[1-9][0-9]{0,15}$'
         OR (i.value->>'value_sat')::numeric > 8400000000000000
    ) THEN
      RAISE EXCEPTION 'UTXO signed intent contains a malformed input outpoint or value'
        USING ERRCODE = '22023';
    END IF;

    SELECT pg_catalog.count(DISTINCT
      pg_catalog.lower(i.value->>'txid') || ':' || (i.value->>'vout')
    ) INTO v_unique_input_count
    FROM pg_catalog.jsonb_array_elements(v_intent->'inputs') AS i(value);

    IF v_unique_input_count <> v_input_count THEN
      RAISE EXCEPTION 'UTXO signed intent contains duplicate input outpoints'
        USING ERRCODE = '22023';
    END IF;

    IF EXISTS (
      SELECT 1
      FROM pg_catalog.jsonb_array_elements(v_intent->'outputs') AS o(value)
      WHERE pg_catalog.jsonb_typeof(o.value) IS DISTINCT FROM 'object'
         OR coalesce(o.value->>'role', '') NOT IN ('payout', 'change')
         OR coalesce(o.value->>'index', '') !~ '^(0|[1-9][0-9]{0,9})$'
         OR (o.value->>'index')::numeric > 2147483647
         OR coalesce(o.value->>'address', '') = ''
         OR pg_catalog.length(o.value->>'address') > 128
         OR coalesce(o.value->>'script_hex', '') !~ '^[0-9a-f]+$'
         OR pg_catalog.length(o.value->>'script_hex') % 2 <> 0
         OR pg_catalog.length(o.value->>'script_hex') > 20000
         OR coalesce(o.value->>'value_sat', '') !~ '^[1-9][0-9]{0,15}$'
         OR (o.value->>'value_sat')::numeric > 8400000000000000
    ) THEN
      RAISE EXCEPTION 'UTXO signed intent contains a malformed output script, address, index or value'
        USING ERRCODE = '22023';
    END IF;

    SELECT
      pg_catalog.count(*) FILTER (WHERE o.value->>'role' = 'payout'),
      pg_catalog.count(*) FILTER (WHERE o.value->>'role' = 'change'),
      pg_catalog.count(DISTINCT o.value->>'index'),
      coalesce(pg_catalog.sum((o.value->>'value_sat')::numeric), 0),
      coalesce(pg_catalog.sum((o.value->>'value_sat')::numeric) FILTER (WHERE o.value->>'role' = 'payout'), 0)
    INTO v_payout_count, v_change_count, v_unique_output_index_count, v_output_total, v_payout_output_amount
    FROM pg_catalog.jsonb_array_elements(v_intent->'outputs') AS o(value);

    IF v_payout_count <> 1
       OR v_change_count > 1
       OR v_unique_output_index_count <> v_output_count
       OR EXISTS (
         SELECT 1 FROM pg_catalog.jsonb_array_elements(v_intent->'outputs') AS o(value)
         WHERE o.value->>'role' = 'payout'
           AND o.value->>'address' IS DISTINCT FROM v_withdrawal.to_address
       )
       OR EXISTS (
         SELECT 1 FROM pg_catalog.jsonb_array_elements(v_intent->'outputs') AS o(value)
         WHERE o.value->>'role' = 'change'
           AND o.value->>'address' = v_withdrawal.to_address
       ) THEN
      RAISE EXCEPTION 'UTXO payout/change outputs do not uniquely match the withdrawal destination'
        USING ERRCODE = '23514';
    END IF;

    v_payout_amount := v_withdrawal.amount * 100000000::numeric;
    IF pg_catalog.trunc(v_payout_amount) <> v_payout_amount
       OR v_payout_output_amount <> v_payout_amount THEN
      RAISE EXCEPTION 'UTXO payout output does not equal the exact canonical withdrawal amount'
        USING ERRCODE = '23514';
    END IF;

    IF coalesce(v_intent->>'input_total_sat', '') !~ '^[1-9][0-9]{0,17}$'
       OR coalesce(v_intent->>'output_total_sat', '') !~ '^[1-9][0-9]{0,17}$'
       OR coalesce(v_intent->>'fee_sat', '') !~ '^[1-9][0-9]{0,17}$' THEN
      RAISE EXCEPTION 'UTXO signed intent totals and fee must be positive integer satoshi strings'
        USING ERRCODE = '22023';
    END IF;

    SELECT coalesce(pg_catalog.sum((i.value->>'value_sat')::numeric), 0)
      INTO v_input_total
    FROM pg_catalog.jsonb_array_elements(v_intent->'inputs') AS i(value);

    v_manifest_input_total := (v_intent->>'input_total_sat')::numeric;
    v_manifest_output_total := (v_intent->>'output_total_sat')::numeric;
    v_manifest_fee := (v_intent->>'fee_sat')::numeric;

    IF v_manifest_input_total <> v_input_total
       OR v_manifest_output_total <> v_output_total
       OR v_input_total <> v_output_total + v_manifest_fee THEN
      RAISE EXCEPTION 'UTXO signed intent input/output/fee totals do not balance'
        USING ERRCODE = '23514';
    END IF;

    SELECT pg_catalog.count(*) INTO v_reserved_count
    FROM public.utxo_reservations AS r
    WHERE r.withdrawal_id = NEW.withdrawal_id
      AND r.network = upper(NEW.network)
      AND r.status = 'RESERVED'
      AND r.reserved_until > pg_catalog.clock_timestamp();

    SELECT pg_catalog.count(*) INTO v_matched_input_count
    FROM public.utxo_reservations AS r
    JOIN LATERAL pg_catalog.jsonb_array_elements(v_intent->'inputs') AS i(value)
      ON r.txid = i.value->>'txid'
     AND r.vout = (i.value->>'vout')::integer
     AND r.value_sat = (i.value->>'value_sat')::bigint
    WHERE r.withdrawal_id = NEW.withdrawal_id
      AND r.network = upper(NEW.network)
      AND r.status = 'RESERVED'
      AND r.reserved_until > pg_catalog.clock_timestamp();

    IF v_reserved_count <> v_input_count OR v_matched_input_count <> v_input_count THEN
      RAISE EXCEPTION 'Signed UTXO inputs must exactly match all active withdrawal-owned reservations and values'
        USING ERRCODE = '23514';
    END IF;

    v_signed_tx_sha256 := lower(pg_catalog.encode(
      extensions.digest(pg_catalog.decode(NEW.signed_tx, 'hex'), 'sha256'),
      'hex'
    ));
    v_signed_utxo_intent_sha256 := lower(pg_catalog.encode(
      extensions.digest(pg_catalog.convert_to(v_intent::text, 'UTF8'), 'sha256'),
      'hex'
    ));

  ELSE
    IF NEW.signed_utxo_intent IS NOT NULL
       OR NEW.signed_utxo_intent_sha256 IS NOT NULL
       OR lower(NEW.tx_hash) !~ '^0x[0-9a-f]{64}$'
       OR NEW.nonce IS NULL OR NEW.nonce < 0
       OR NEW.signed_tx !~* '^0x[0-9a-f]+$'
       OR pg_catalog.length(NEW.signed_tx) % 2 <> 0 THEN
      RAISE EXCEPTION 'EVM signed withdrawal requires raw hex bytes, hash and nonce without a UTXO manifest'
        USING ERRCODE = '22023';
    END IF;

    v_signed_tx_sha256 := lower(pg_catalog.encode(
      extensions.digest(pg_catalog.decode(pg_catalog.substr(NEW.signed_tx, 3), 'hex'), 'sha256'),
      'hex'
    ));
    v_signed_utxo_intent_sha256 := NULL;
  END IF;

  v_payout_intent_hash := public.compute_withdrawal_payout_intent_hash(NEW.withdrawal_id);

  IF TG_OP = 'INSERT' THEN
    IF v_status <> 'READY_TO_BROADCAST' THEN
      RAISE EXCEPTION 'New signed withdrawal records must start READY_TO_BROADCAST'
        USING ERRCODE = '55000';
    END IF;
    NEW.signed_tx_sha256 := v_signed_tx_sha256;
    NEW.signed_utxo_intent_sha256 := v_signed_utxo_intent_sha256;
    NEW.payout_intent_hash := v_payout_intent_hash;
    RETURN NEW;
  END IF;

  IF NEW.withdrawal_id IS DISTINCT FROM OLD.withdrawal_id
     OR upper(NEW.network) IS DISTINCT FROM upper(OLD.network)
     OR NEW.signed_tx IS DISTINCT FROM OLD.signed_tx
     OR lower(NEW.tx_hash) IS DISTINCT FROM lower(OLD.tx_hash)
     OR NEW.nonce IS DISTINCT FROM OLD.nonce
     OR NEW.created_at IS DISTINCT FROM OLD.created_at
     OR NEW.signed_tx_sha256 IS DISTINCT FROM OLD.signed_tx_sha256
     OR NEW.payout_intent_hash IS DISTINCT FROM OLD.payout_intent_hash
     OR NEW.signed_utxo_intent IS DISTINCT FROM OLD.signed_utxo_intent
     OR NEW.signed_utxo_intent_sha256 IS DISTINCT FROM OLD.signed_utxo_intent_sha256
     OR OLD.signed_tx_sha256 IS DISTINCT FROM v_signed_tx_sha256
     OR OLD.payout_intent_hash IS DISTINCT FROM v_payout_intent_hash
     OR OLD.signed_utxo_intent_sha256 IS DISTINCT FROM v_signed_utxo_intent_sha256 THEN
    RAISE EXCEPTION 'Signed withdrawal bytes, hashes, UTXO manifest, payout intent and creation time are immutable'
      USING ERRCODE = '23505';
  END IF;

  IF NOT (
    OLD.status = NEW.status
    OR (OLD.status = 'READY_TO_BROADCAST' AND NEW.status IN ('BROADCASTED', 'RECOVERY_REQUIRED', 'CONFIRMED', 'FAILED'))
    OR (OLD.status = 'RECOVERY_REQUIRED' AND NEW.status IN ('BROADCASTED', 'CONFIRMED', 'FAILED'))
    OR (OLD.status = 'BROADCASTED' AND NEW.status IN ('RECOVERY_REQUIRED', 'CONFIRMED', 'FAILED'))
  ) THEN
    RAISE EXCEPTION 'Invalid durable withdrawal broadcast transition: % -> %', OLD.status, NEW.status
      USING ERRCODE = '55000';
  END IF;

  NEW.signed_tx_sha256 := v_signed_tx_sha256;
  NEW.signed_utxo_intent_sha256 := v_signed_utxo_intent_sha256;
  NEW.payout_intent_hash := v_payout_intent_hash;
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.persist_signed_utxo_withdrawal(
  p_withdrawal_id uuid,
  p_worker_id text,
  p_network text,
  p_signed_tx text,
  p_tx_hash text,
  p_signed_utxo_intent jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_withdrawal public.onchain_withdrawals%ROWTYPE;
  v_existing public.onchain_withdrawal_broadcasts%ROWTYPE;
  v_network text := upper(pg_catalog.btrim(coalesce(p_network, '')));
  v_hash text := lower(pg_catalog.btrim(coalesce(p_tx_hash, '')));
  v_rows integer;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role'
     AND current_setting('role', true) IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service role required to persist signed UTXO withdrawals'
      USING ERRCODE = '42501';
  END IF;

  IF p_withdrawal_id IS NULL
     OR p_worker_id IS NULL OR pg_catalog.btrim(p_worker_id) = ''
     OR pg_catalog.length(p_worker_id) > 128
     OR v_network NOT IN ('BTC', 'LTC')
     OR p_signed_tx IS NULL
     OR pg_catalog.length(p_signed_tx) < 20
     OR pg_catalog.length(p_signed_tx) > 8000000
     OR p_signed_tx !~ '^[0-9a-f]+$'
     OR pg_catalog.length(p_signed_tx) % 2 <> 0
     OR v_hash !~ '^[0-9a-f]{64}$'
     OR pg_catalog.jsonb_typeof(p_signed_utxo_intent) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'Invalid signed UTXO withdrawal payload'
      USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_withdrawal
  FROM public.onchain_withdrawals
  WHERE id = p_withdrawal_id
  FOR UPDATE;

  IF NOT FOUND
     OR v_withdrawal.worker_id IS DISTINCT FROM p_worker_id
     OR v_withdrawal.lease_expires_at IS NULL
     OR v_withdrawal.lease_expires_at <= pg_catalog.clock_timestamp()
     OR upper(coalesce(v_withdrawal.status, '')) <> 'PROCESSING'
     OR upper(coalesce(v_withdrawal.network, '')) IS DISTINCT FROM v_network
     OR upper(coalesce(v_withdrawal.asset_symbol, '')) IS DISTINCT FROM v_network
     OR nullif(pg_catalog.btrim(coalesce(v_withdrawal.tx_hash, '')), '') IS NOT NULL THEN
    RAISE EXCEPTION 'Active unsigned PROCESSING BTC/LTC withdrawal worker lease is required'
      USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_existing
  FROM public.onchain_withdrawal_broadcasts
  WHERE withdrawal_id = p_withdrawal_id
  FOR UPDATE;

  IF FOUND THEN
    RAISE EXCEPTION 'A durable signed withdrawal already exists; use exact-byte broadcast recovery instead of signing again'
      USING ERRCODE = '55000';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.onchain_withdrawal_broadcasts b
    WHERE lower(b.tx_hash) = v_hash AND b.withdrawal_id <> p_withdrawal_id
  ) OR EXISTS (
    SELECT 1 FROM public.onchain_withdrawals w
    WHERE lower(coalesce(w.tx_hash, '')) = v_hash AND w.id <> p_withdrawal_id
  ) THEN
    RAISE EXCEPTION 'Signed UTXO transaction hash is already assigned to another withdrawal'
      USING ERRCODE = '23505';
  END IF;

  INSERT INTO public.onchain_withdrawal_broadcasts (
    withdrawal_id, network, signed_tx, tx_hash, nonce, worker_id, status, signed_utxo_intent
  ) VALUES (
    p_withdrawal_id, v_network, p_signed_tx, v_hash, NULL, p_worker_id, 'READY_TO_BROADCAST', p_signed_utxo_intent
  );

  UPDATE public.onchain_withdrawals
  SET status = 'READY_TO_BROADCAST',
      tx_hash = v_hash,
      nonce = NULL,
      lease_expires_at = pg_catalog.clock_timestamp() + interval '5 minutes',
      error_message = NULL,
      updated_at = pg_catalog.clock_timestamp()
  WHERE id = p_withdrawal_id
    AND worker_id = p_worker_id
    AND status = 'PROCESSING'
    AND lease_expires_at > pg_catalog.clock_timestamp();

  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows <> 1 THEN
    RAISE EXCEPTION 'Signed UTXO withdrawal was not durably attached to its active worker lease';
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'success', true,
    'idempotent', false,
    'withdrawal_id', p_withdrawal_id,
    'network', v_network,
    'status', 'READY_TO_BROADCAST',
    'tx_hash', v_hash
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.persist_signed_utxo_withdrawal(uuid,text,text,text,text,jsonb)
  FROM PUBLIC, anon, authenticated, supabase_auth_admin;
GRANT EXECUTE ON FUNCTION public.persist_signed_utxo_withdrawal(uuid,text,text,text,text,jsonb)
  TO service_role, postgres;
