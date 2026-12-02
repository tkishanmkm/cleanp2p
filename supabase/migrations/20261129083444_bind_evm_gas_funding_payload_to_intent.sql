BEGIN;

ALTER TABLE public.gas_funding_operations
  ADD COLUMN IF NOT EXISTS signed_tx_sha256 text,
  ADD COLUMN IF NOT EXISTS funding_intent_hash text;

CREATE OR REPLACE FUNCTION public.guard_gas_funding_signed_material()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_has_signed boolean;
  v_has_hash boolean;
  v_old_has_signed boolean := false;
  v_old_has_hash boolean := false;
  v_old_has_nonce boolean := false;
  v_old_has_wallet boolean := false;
  v_is_evm boolean := upper(coalesce(NEW.network, '')) IN ('ERC20', 'BEP20');
  v_expected_signed_sha256 text;
  v_expected_intent_hash text;
BEGIN
  v_has_signed := nullif(pg_catalog.btrim(coalesce(NEW.signed_tx_hex, '')), '') IS NOT NULL;
  v_has_hash := nullif(pg_catalog.btrim(coalesce(NEW.tx_hash, '')), '') IS NOT NULL;

  IF TG_OP = 'UPDATE' THEN
    v_old_has_signed := nullif(pg_catalog.btrim(coalesce(OLD.signed_tx_hex, '')), '') IS NOT NULL;
    v_old_has_hash := nullif(pg_catalog.btrim(coalesce(OLD.tx_hash, '')), '') IS NOT NULL;
    v_old_has_nonce := OLD.nonce IS NOT NULL;
    v_old_has_wallet := nullif(pg_catalog.btrim(coalesce(OLD.funding_wallet_address, '')), '') IS NOT NULL;

    IF v_old_has_signed AND NEW.signed_tx_hex IS DISTINCT FROM OLD.signed_tx_hex THEN
      RAISE EXCEPTION 'Persisted gas-funding signed bytes are immutable' USING ERRCODE = '23505';
    END IF;
    IF v_old_has_hash AND lower(NEW.tx_hash) IS DISTINCT FROM lower(OLD.tx_hash) THEN
      RAISE EXCEPTION 'Persisted gas-funding transaction hash is immutable' USING ERRCODE = '23505';
    END IF;
    IF v_old_has_nonce AND NEW.nonce IS DISTINCT FROM OLD.nonce THEN
      RAISE EXCEPTION 'Allocated gas-funding nonce is immutable' USING ERRCODE = '23505';
    END IF;
    IF v_old_has_wallet AND lower(NEW.funding_wallet_address) IS DISTINCT FROM lower(OLD.funding_wallet_address) THEN
      RAISE EXCEPTION 'Gas-funding hot-wallet identity is immutable after nonce allocation' USING ERRCODE = '23505';
    END IF;
    IF OLD.signed_tx_sha256 IS NOT NULL AND NEW.signed_tx_sha256 IS DISTINCT FROM OLD.signed_tx_sha256 THEN
      RAISE EXCEPTION 'Persisted gas-funding signed-byte digest is immutable' USING ERRCODE = '23505';
    END IF;
    IF OLD.funding_intent_hash IS NOT NULL AND NEW.funding_intent_hash IS DISTINCT FROM OLD.funding_intent_hash THEN
      RAISE EXCEPTION 'Persisted gas-funding intent fingerprint is immutable' USING ERRCODE = '23505';
    END IF;
  END IF;

  IF v_has_signed IS DISTINCT FROM v_has_hash THEN
    RAISE EXCEPTION 'Gas-funding signed bytes and transaction hash must be stored together' USING ERRCODE = '23514';
  END IF;

  IF v_is_evm AND v_has_signed THEN
    IF NEW.nonce IS NULL OR NEW.nonce < 0
       OR nullif(pg_catalog.btrim(coalesce(NEW.funding_wallet_address, '')), '') IS NULL THEN
      RAISE EXCEPTION 'Signed EVM gas funding requires a reserved nonce and hot-wallet identity' USING ERRCODE = '23514';
    END IF;

    v_expected_signed_sha256 := pg_catalog.encode(
      extensions.digest(pg_catalog.convert_to(NEW.signed_tx_hex, 'UTF8'), 'sha256'),
      'hex'
    );
    v_expected_intent_hash := pg_catalog.encode(
      extensions.digest(
        pg_catalog.convert_to(
          pg_catalog.jsonb_build_object(
            'sweep_id', NEW.sweep_id,
            'deposit_address', pg_catalog.lower(NEW.deposit_address),
            'network', pg_catalog.upper(NEW.network),
            'amount_allocated', NEW.amount_allocated::text,
            'funding_wallet_address', pg_catalog.lower(NEW.funding_wallet_address),
            'nonce', NEW.nonce
          )::text,
          'UTF8'
        ),
        'sha256'
      ),
      'hex'
    );

    IF NEW.signed_tx_sha256 IS NOT NULL AND NEW.signed_tx_sha256 <> v_expected_signed_sha256 THEN
      RAISE EXCEPTION 'Gas-funding signed-byte digest does not match the persisted payload' USING ERRCODE = '23514';
    END IF;
    IF NEW.funding_intent_hash IS NOT NULL AND NEW.funding_intent_hash <> v_expected_intent_hash THEN
      RAISE EXCEPTION 'Gas-funding intent fingerprint does not match the operation identity' USING ERRCODE = '23514';
    END IF;

    NEW.signed_tx_sha256 := v_expected_signed_sha256;
    NEW.funding_intent_hash := v_expected_intent_hash;
  ELSE
    IF NEW.signed_tx_sha256 IS NOT NULL OR NEW.funding_intent_hash IS NOT NULL THEN
      RAISE EXCEPTION 'Only signed EVM gas-funding operations may contain signed-byte or intent fingerprints' USING ERRCODE = '23514';
    END IF;
  END IF;

  IF upper(coalesce(NEW.status, '')) = 'PENDING' AND (v_has_signed OR v_has_hash) THEN
    RAISE EXCEPTION 'PENDING gas-funding operations cannot contain signed transaction material' USING ERRCODE = '23514';
  END IF;

  IF upper(coalesce(NEW.status, '')) IN ('READY_TO_BROADCAST', 'BROADCASTED', 'CONFIRMED')
     AND NOT (v_has_signed AND v_has_hash) THEN
    RAISE EXCEPTION 'Signed gas-funding states require immutable signed bytes and a transaction hash' USING ERRCODE = '23514';
  END IF;

  IF v_is_evm AND upper(coalesce(NEW.status, '')) IN ('READY_TO_BROADCAST', 'BROADCASTED', 'CONFIRMED')
     AND (NEW.signed_tx_sha256 IS NULL OR NEW.funding_intent_hash IS NULL) THEN
    RAISE EXCEPTION 'Signed EVM gas-funding states require payload and intent fingerprints' USING ERRCODE = '23514';
  END IF;

  IF upper(coalesce(NEW.status, '')) = 'FAILED'
     AND (v_old_has_signed OR v_old_has_hash OR v_has_signed OR v_has_hash
       OR v_old_has_nonce OR NEW.nonce IS NOT NULL OR v_old_has_wallet
       OR nullif(pg_catalog.btrim(coalesce(NEW.funding_wallet_address, '')), '') IS NOT NULL) THEN
    RAISE EXCEPTION 'Gas-funding with an allocated nonce or signed transaction cannot be FAILED; use RECOVERY_REQUIRED' USING ERRCODE = '55000';
  END IF;

  RETURN NEW;
END;
$function$;

COMMENT ON COLUMN public.gas_funding_operations.signed_tx_sha256 IS
  'SHA-256 of the exact persisted signed EVM transaction text; computed and verified by the immutable signed-material trigger.';
COMMENT ON COLUMN public.gas_funding_operations.funding_intent_hash IS
  'SHA-256 fingerprint binding signed EVM gas-funding bytes to sweep, deposit address, network, amount, hot wallet and reserved nonce.';

COMMIT;
