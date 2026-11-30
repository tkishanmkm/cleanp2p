-- Bind each durable signed withdrawal payload to the immutable paired payout intent.
-- Also persist an exact-byte SHA-256 digest and verify TRON txID from raw_data_hex.
BEGIN;

ALTER TABLE public.onchain_withdrawal_broadcasts
  ADD COLUMN IF NOT EXISTS signed_tx_sha256 text,
  ADD COLUMN IF NOT EXISTS payout_intent_hash text;

CREATE OR REPLACE FUNCTION public.compute_withdrawal_payout_intent_hash(
  p_withdrawal_id uuid
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_withdrawal public.onchain_withdrawals%ROWTYPE;
  v_paired public.withdrawals%ROWTYPE;
  v_intent jsonb;
BEGIN
  SELECT w.* INTO v_withdrawal
  FROM public.onchain_withdrawals AS w
  WHERE w.id = p_withdrawal_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Canonical on-chain withdrawal is missing for signed payout intent'
      USING ERRCODE = '23503';
  END IF;

  SELECT p.* INTO v_paired
  FROM public.withdrawals AS p
  WHERE p.id = p_withdrawal_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Paired customer withdrawal is missing for signed payout intent'
      USING ERRCODE = '23503';
  END IF;

  IF v_paired.user_id IS DISTINCT FROM v_withdrawal.user_id
     OR upper(coalesce(v_paired.chain, '')) IS DISTINCT FROM upper(v_withdrawal.network)
     OR upper(coalesce(v_paired.network, '')) IS DISTINCT FROM upper(v_withdrawal.network)
     OR upper(coalesce(v_paired.network_code, '')) IS DISTINCT FROM upper(v_withdrawal.network)
     OR upper(coalesce(v_paired.token_symbol, '')) IS DISTINCT FROM upper(v_withdrawal.asset_symbol)
     OR upper(coalesce(v_paired.asset_code, '')) IS DISTINCT FROM upper(v_withdrawal.asset_symbol)
     OR upper(coalesce(v_paired.asset_symbol, '')) IS DISTINCT FROM upper(v_withdrawal.asset_symbol)
     OR upper(coalesce(v_paired.asset, '')) IS DISTINCT FROM upper(v_withdrawal.asset_symbol)
     OR v_paired.to_address IS DISTINCT FROM v_withdrawal.to_address
     OR v_paired.destination_address IS DISTINCT FROM v_withdrawal.to_address
     OR v_paired.amount IS DISTINCT FROM v_withdrawal.amount
     OR v_paired.fee IS DISTINCT FROM v_withdrawal.fee
     OR v_paired.network_fee IS DISTINCT FROM v_withdrawal.fee
     OR v_paired.total_deducted IS DISTINCT FROM (v_withdrawal.amount + v_withdrawal.fee)
     OR v_paired.idempotency_key IS DISTINCT FROM v_withdrawal.idempotency_key
     OR v_paired.usd_equivalent IS NULL
     OR v_paired.usd_equivalent <= 0 THEN
    RAISE EXCEPTION 'Paired withdrawal payout intent does not match the canonical on-chain withdrawal'
      USING ERRCODE = '23514';
  END IF;

  v_intent := pg_catalog.jsonb_build_object(
    'withdrawal_id', v_withdrawal.id,
    'user_id', v_withdrawal.user_id,
    'network', upper(v_withdrawal.network),
    'asset_symbol', upper(v_withdrawal.asset_symbol),
    'to_address', v_withdrawal.to_address,
    'amount', v_withdrawal.amount::text,
    'fee', v_withdrawal.fee::text,
    'idempotency_key', v_withdrawal.idempotency_key,
    'paired_chain', upper(v_paired.chain),
    'paired_network', upper(v_paired.network),
    'paired_network_code', upper(v_paired.network_code),
    'paired_token_symbol', upper(v_paired.token_symbol),
    'paired_asset_code', upper(v_paired.asset_code),
    'paired_asset_symbol', upper(v_paired.asset_symbol),
    'paired_asset', upper(v_paired.asset),
    'paired_to_address', v_paired.to_address,
    'paired_destination_address', v_paired.destination_address,
    'paired_amount', v_paired.amount::text,
    'paired_fee', v_paired.fee::text,
    'paired_network_fee', v_paired.network_fee::text,
    'paired_total_deducted', v_paired.total_deducted::text,
    'paired_idempotency_key', v_paired.idempotency_key,
    'paired_usd_equivalent', v_paired.usd_equivalent::text
  );

  RETURN lower(pg_catalog.encode(
    extensions.digest(pg_catalog.convert_to(v_intent::text, 'UTF8'), 'sha256'),
    'hex'
  ));
END;
$function$;

-- Backfill any existing durable records before making both hashes mandatory.
UPDATE public.onchain_withdrawal_broadcasts AS b
SET signed_tx_sha256 = CASE
      WHEN upper(b.network) = 'TRC20' THEN lower(pg_catalog.encode(
        extensions.digest(pg_catalog.convert_to(b.signed_tx, 'UTF8'), 'sha256'),
        'hex'
      ))
      ELSE lower(pg_catalog.encode(
        extensions.digest(pg_catalog.decode(pg_catalog.substr(b.signed_tx, 3), 'hex'), 'sha256'),
        'hex'
      ))
    END,
    payout_intent_hash = public.compute_withdrawal_payout_intent_hash(b.withdrawal_id);

ALTER TABLE public.onchain_withdrawal_broadcasts
  ALTER COLUMN signed_tx_sha256 SET NOT NULL,
  ALTER COLUMN payout_intent_hash SET NOT NULL;

ALTER TABLE public.onchain_withdrawal_broadcasts
  DROP CONSTRAINT IF EXISTS onchain_withdrawal_broadcasts_signed_tx_sha256_check,
  ADD CONSTRAINT onchain_withdrawal_broadcasts_signed_tx_sha256_check
    CHECK (signed_tx_sha256 ~ '^[0-9a-f]{64}$'),
  DROP CONSTRAINT IF EXISTS onchain_withdrawal_broadcasts_payout_intent_hash_check,
  ADD CONSTRAINT onchain_withdrawal_broadcasts_payout_intent_hash_check
    CHECK (payout_intent_hash ~ '^[0-9a-f]{64}$');

CREATE OR REPLACE FUNCTION public.guard_onchain_withdrawal_payout_intent_immutable()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.user_id IS DISTINCT FROM OLD.user_id
     OR upper(NEW.network) IS DISTINCT FROM upper(OLD.network)
     OR NEW.to_address IS DISTINCT FROM OLD.to_address
     OR NEW.amount IS DISTINCT FROM OLD.amount
     OR NEW.fee IS DISTINCT FROM OLD.fee
     OR upper(NEW.asset_symbol) IS DISTINCT FROM upper(OLD.asset_symbol)
     OR NEW.wallet_id IS DISTINCT FROM OLD.wallet_id
     OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key THEN
    RAISE EXCEPTION 'Canonical on-chain withdrawal payout intent is immutable'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.guard_withdrawal_payout_intent_immutable()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.user_id IS DISTINCT FROM OLD.user_id
     OR upper(NEW.chain) IS DISTINCT FROM upper(OLD.chain)
     OR upper(NEW.token_symbol) IS DISTINCT FROM upper(OLD.token_symbol)
     OR NEW.amount IS DISTINCT FROM OLD.amount
     OR NEW.to_address IS DISTINCT FROM OLD.to_address
     OR NEW.fee IS DISTINCT FROM OLD.fee
     OR upper(coalesce(NEW.asset_code, '')) IS DISTINCT FROM upper(coalesce(OLD.asset_code, ''))
     OR upper(coalesce(NEW.network_code, '')) IS DISTINCT FROM upper(coalesce(OLD.network_code, ''))
     OR upper(coalesce(NEW.asset_symbol, '')) IS DISTINCT FROM upper(coalesce(OLD.asset_symbol, ''))
     OR upper(coalesce(NEW.network, '')) IS DISTINCT FROM upper(coalesce(OLD.network, ''))
     OR NEW.destination_address IS DISTINCT FROM OLD.destination_address
     OR NEW.network_fee IS DISTINCT FROM OLD.network_fee
     OR NEW.total_deducted IS DISTINCT FROM OLD.total_deducted
     OR upper(coalesce(NEW.asset, '')) IS DISTINCT FROM upper(coalesce(OLD.asset, ''))
     OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key
     OR NEW.usd_equivalent IS DISTINCT FROM OLD.usd_equivalent THEN
    RAISE EXCEPTION 'Paired customer withdrawal payout intent is immutable'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_guard_onchain_withdrawal_payout_intent_immutable
  ON public.onchain_withdrawals;
CREATE TRIGGER trg_guard_onchain_withdrawal_payout_intent_immutable
BEFORE UPDATE ON public.onchain_withdrawals
FOR EACH ROW EXECUTE FUNCTION public.guard_onchain_withdrawal_payout_intent_immutable();

DROP TRIGGER IF EXISTS trg_guard_withdrawal_payout_intent_immutable
  ON public.withdrawals;
CREATE TRIGGER trg_guard_withdrawal_payout_intent_immutable
BEFORE UPDATE ON public.withdrawals
FOR EACH ROW EXECUTE FUNCTION public.guard_withdrawal_payout_intent_immutable();

CREATE OR REPLACE FUNCTION public.guard_onchain_withdrawal_broadcast_record()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_signed jsonb;
  v_withdrawal public.onchain_withdrawals%ROWTYPE;
  v_status text := upper(coalesce(NEW.status, ''));
  v_raw_data_hex text;
  v_signed_tx_sha256 text;
  v_payout_intent_hash text;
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

  IF upper(coalesce(NEW.network, '')) NOT IN ('TRC20', 'ERC20', 'BEP20')
     OR nullif(pg_catalog.btrim(coalesce(NEW.signed_tx, '')), '') IS NULL
     OR v_status NOT IN ('READY_TO_BROADCAST', 'RECOVERY_REQUIRED', 'BROADCASTED', 'CONFIRMED', 'FAILED')
     OR (v_status = 'READY_TO_BROADCAST' AND nullif(pg_catalog.btrim(coalesce(NEW.worker_id, '')), '') IS NULL)
     OR (v_status IN ('CONFIRMED', 'FAILED') AND NEW.worker_id IS NOT NULL) THEN
    RAISE EXCEPTION 'Invalid durable signed withdrawal broadcast record or lease state'
      USING ERRCODE = '22023';
  END IF;

  IF upper(NEW.network) = 'TRC20' THEN
    IF lower(NEW.tx_hash) !~ '^[0-9a-f]{64}$' OR NEW.nonce IS NOT NULL THEN
      RAISE EXCEPTION 'TRON signed withdrawal requires a 64-character txID and no EVM nonce'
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
  ELSE
    IF lower(NEW.tx_hash) !~ '^0x[0-9a-f]{64}$'
       OR NEW.nonce IS NULL OR NEW.nonce < 0
       OR NEW.signed_tx !~* '^0x[0-9a-f]+$'
       OR pg_catalog.length(NEW.signed_tx) % 2 <> 0 THEN
      RAISE EXCEPTION 'EVM signed withdrawal requires raw hex bytes, hash and nonce'
        USING ERRCODE = '22023';
    END IF;

    v_signed_tx_sha256 := lower(pg_catalog.encode(
      extensions.digest(pg_catalog.decode(pg_catalog.substr(NEW.signed_tx, 3), 'hex'), 'sha256'),
      'hex'
    ));
  END IF;

  v_payout_intent_hash := public.compute_withdrawal_payout_intent_hash(NEW.withdrawal_id);

  IF TG_OP = 'INSERT' THEN
    IF v_status <> 'READY_TO_BROADCAST' THEN
      RAISE EXCEPTION 'New signed withdrawal records must start READY_TO_BROADCAST'
        USING ERRCODE = '55000';
    END IF;
    NEW.signed_tx_sha256 := v_signed_tx_sha256;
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
     OR OLD.signed_tx_sha256 IS DISTINCT FROM v_signed_tx_sha256
     OR OLD.payout_intent_hash IS DISTINCT FROM v_payout_intent_hash THEN
    RAISE EXCEPTION 'Signed withdrawal bytes, hashes, payout intent, nonce and creation time are immutable'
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
  NEW.payout_intent_hash := v_payout_intent_hash;
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.compute_withdrawal_payout_intent_hash(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.compute_withdrawal_payout_intent_hash(uuid)
  TO postgres;

REVOKE ALL ON FUNCTION public.guard_onchain_withdrawal_payout_intent_immutable()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.guard_onchain_withdrawal_payout_intent_immutable()
  TO postgres;

REVOKE ALL ON FUNCTION public.guard_withdrawal_payout_intent_immutable()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.guard_withdrawal_payout_intent_immutable()
  TO postgres;

REVOKE ALL ON FUNCTION public.guard_onchain_withdrawal_broadcast_record()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.guard_onchain_withdrawal_broadcast_record()
  TO postgres;

NOTIFY pgrst, 'reload schema';

COMMIT;
