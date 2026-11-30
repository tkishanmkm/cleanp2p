-- Persist canonical BTC/LTC confirmation and exact output evidence before settlement.
BEGIN;

CREATE TABLE IF NOT EXISTS public.onchain_utxo_withdrawal_receipt_proofs (
  withdrawal_id uuid PRIMARY KEY
    REFERENCES public.onchain_withdrawals(id) ON DELETE RESTRICT,
  network text NOT NULL CHECK (network IN ('BTC', 'LTC')),
  tx_hash text NOT NULL CHECK (tx_hash ~ '^[0-9a-f]{64}$'),
  block_height bigint NOT NULL CHECK (block_height > 0),
  block_hash text NOT NULL CHECK (block_hash ~ '^[0-9a-f]{64}$'),
  confirmations integer NOT NULL CHECK (confirmations > 0),
  destination_address text NOT NULL CHECK (pg_catalog.length(destination_address) BETWEEN 14 AND 128),
  output_index integer NOT NULL CHECK (output_index >= 0),
  amount_units numeric(78,0) NOT NULL CHECK (amount_units > 0 AND pg_catalog.trunc(amount_units) = amount_units),
  fee_units numeric(78,0) NOT NULL CHECK (fee_units >= 0 AND pg_catalog.trunc(fee_units) = fee_units),
  actual_fee_amount numeric(36,8) NOT NULL CHECK (actual_fee_amount >= 0),
  is_current_canonical boolean NOT NULL DEFAULT true,
  invalidated_at timestamptz,
  invalidated_reason text CHECK (invalidated_reason IS NULL OR pg_catalog.length(invalidated_reason) <= 1000),
  verified_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  created_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  CONSTRAINT uq_onchain_utxo_withdrawal_receipt_network_hash UNIQUE (network, tx_hash),
  CONSTRAINT onchain_utxo_withdrawal_fee_units_match_check
    CHECK (actual_fee_amount = fee_units / 100000000::numeric)
);

ALTER TABLE public.onchain_utxo_withdrawal_receipt_proofs ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS deny_anon_authenticated_access
  ON public.onchain_utxo_withdrawal_receipt_proofs;
CREATE POLICY deny_anon_authenticated_access
  ON public.onchain_utxo_withdrawal_receipt_proofs
  FOR ALL TO anon, authenticated
  USING (false) WITH CHECK (false);

REVOKE ALL PRIVILEGES ON TABLE public.onchain_utxo_withdrawal_receipt_proofs
  FROM PUBLIC, anon, authenticated, service_role, supabase_auth_admin;

CREATE OR REPLACE FUNCTION public.invalidate_utxo_withdrawal_receipt_proof_lease(
  p_withdrawal_id uuid,
  p_network text,
  p_tx_hash text,
  p_reason text,
  p_confirmation_worker_id text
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
  v_rows integer;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role'
     AND current_setting('role', true) IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service role required to invalidate UTXO withdrawal proof'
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
     OR upper(coalesce(v_withdrawal.network, '')) <> v_network
     OR lower(coalesce(v_withdrawal.tx_hash, '')) <> v_hash
     OR v_network NOT IN ('BTC', 'LTC')
     OR v_hash !~ '^[0-9a-f]{64}$'
     OR (p_reason IS NOT NULL AND pg_catalog.length(p_reason) > 1000) THEN
    RAISE EXCEPTION 'Active confirmation lease and exact UTXO transaction identity are required'
      USING ERRCODE = '42501';
  END IF;

  UPDATE public.onchain_utxo_withdrawal_receipt_proofs
  SET is_current_canonical = FALSE,
      invalidated_at = pg_catalog.clock_timestamp(),
      invalidated_reason = left(coalesce(nullif(pg_catalog.btrim(p_reason), ''), 'UTXO receipt proof revalidation required'), 1000),
      updated_at = pg_catalog.clock_timestamp()
  WHERE withdrawal_id = p_withdrawal_id
    AND network = v_network
    AND tx_hash = v_hash
    AND is_current_canonical IS TRUE;

  GET DIAGNOSTICS v_rows = ROW_COUNT;
  RETURN pg_catalog.jsonb_build_object('success', true, 'invalidated', v_rows = 1);
END;
$function$;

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
  p_confirmation_worker_id text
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
     OR pg_catalog.length(p_confirmation_worker_id) > 128 THEN
    RAISE EXCEPTION 'Invalid UTXO withdrawal receipt proof payload'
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
    is_current_canonical, invalidated_at, invalidated_reason, verified_at, updated_at
  )
  VALUES (
    p_withdrawal_id, v_network, v_hash, p_block_height, v_block_hash, p_confirmations,
    p_destination_address, p_output_index, p_amount_units, p_fee_units, v_actual_fee_amount,
    TRUE, NULL, NULL, pg_catalog.clock_timestamp(), pg_catalog.clock_timestamp()
  )
  ON CONFLICT (withdrawal_id) DO UPDATE
  SET block_height = EXCLUDED.block_height,
      block_hash = EXCLUDED.block_hash,
      confirmations = EXCLUDED.confirmations,
      fee_units = EXCLUDED.fee_units,
      actual_fee_amount = EXCLUDED.actual_fee_amount,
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
    'actual_fee_amount', v_actual_fee_amount
  );
END;
$function$;

-- Require a current canonical UTXO proof in both the first-time and idempotent
-- completion paths. This is checked before any completion ledger/balance mutation.
DO $migration$
DECLARE
  v_definition text;
  v_old text := $old$  v_status := lower(coalesce(v_w.status, ''));$old$;
  v_new text := $new$  IF upper(coalesce(v_w.network, '')) IN ('BTC', 'LTC')
     AND NOT EXISTS (
       SELECT 1
       FROM public.onchain_utxo_withdrawal_receipt_proofs proof
       WHERE proof.withdrawal_id = p_withdrawal_id
         AND proof.network = upper(v_w.network)
         AND proof.tx_hash = v_hash
         AND proof.is_current_canonical IS TRUE
         AND proof.confirmations >= CASE WHEN upper(v_w.network) = 'BTC' THEN 3 ELSE 6 END
         AND proof.destination_address = v_w.to_address
         AND proof.amount_units = v_w.amount * 100000000::numeric
         AND proof.actual_fee_amount = coalesce(p_actual_gas_amount, 0)
         AND upper(coalesce(p_gas_asset, '')) = upper(v_w.network)
     ) THEN
    RAISE EXCEPTION 'UTXO completion requires a current canonical exact destination/amount output proof'
      USING ERRCODE = 'P0001', DETAIL = 'UTXO_WITHDRAWAL_SUCCESS_RECEIPT_PROOF_REQUIRED';
  END IF;

  v_status := lower(coalesce(v_w.status, ''));$new$;
  v_count integer;
BEGIN
  SELECT pg_catalog.pg_get_functiondef(
    'public.complete_onchain_withdrawal(uuid,text,numeric,text)'::regprocedure
  ) INTO v_definition;

  v_count := (
    pg_catalog.length(v_definition)
    - pg_catalog.length(pg_catalog.replace(v_definition, v_old, ''))
  ) / pg_catalog.length(v_old);

  IF v_count <> 1 THEN
    RAISE EXCEPTION 'Could not uniquely locate completion status anchor for UTXO proof guard; found %', v_count;
  END IF;

  v_definition := pg_catalog.replace(v_definition, v_old, v_new);
  EXECUTE v_definition;
END;
$migration$;

-- A status update outside the canonical completion function cannot skip the proof.
CREATE OR REPLACE FUNCTION public.guard_utxo_withdrawal_terminal_receipt_proof()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  IF upper(coalesce(NEW.network, '')) IN ('BTC', 'LTC')
     AND upper(coalesce(NEW.status, '')) IN ('COMPLETED', 'CONFIRMED')
     AND upper(coalesce(OLD.status, '')) NOT IN ('COMPLETED', 'CONFIRMED')
     AND NOT EXISTS (
       SELECT 1
       FROM public.onchain_utxo_withdrawal_receipt_proofs proof
       WHERE proof.withdrawal_id = NEW.id
         AND proof.network = upper(NEW.network)
         AND proof.tx_hash = lower(coalesce(NEW.tx_hash, ''))
         AND proof.is_current_canonical IS TRUE
         AND proof.confirmations >= CASE WHEN upper(NEW.network) = 'BTC' THEN 3 ELSE 6 END
         AND proof.destination_address = NEW.to_address
         AND proof.amount_units = NEW.amount * 100000000::numeric
     ) THEN
    RAISE EXCEPTION 'UTXO withdrawal cannot enter a terminal success state without canonical payout proof'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.invalidate_utxo_withdrawal_receipt_proof_lease(uuid,text,text,text,text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.invalidate_utxo_withdrawal_receipt_proof_lease(uuid,text,text,text,text)
  TO service_role, postgres;

REVOKE ALL ON FUNCTION public.record_utxo_withdrawal_receipt_proof_lease(uuid,text,text,bigint,text,integer,text,integer,numeric,numeric,text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_utxo_withdrawal_receipt_proof_lease(uuid,text,text,bigint,text,integer,text,integer,numeric,numeric,text)
  TO service_role, postgres;

REVOKE ALL ON FUNCTION public.guard_utxo_withdrawal_terminal_receipt_proof()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.guard_utxo_withdrawal_terminal_receipt_proof()
  TO postgres;

DROP TRIGGER IF EXISTS trg_guard_utxo_withdrawal_terminal_receipt_proof
  ON public.onchain_withdrawals;
CREATE TRIGGER trg_guard_utxo_withdrawal_terminal_receipt_proof
BEFORE UPDATE OF status ON public.onchain_withdrawals
FOR EACH ROW
EXECUTE FUNCTION public.guard_utxo_withdrawal_terminal_receipt_proof();

COMMENT ON TABLE public.onchain_utxo_withdrawal_receipt_proofs IS
  'Canonical BTC/LTC finality proofs bound to one exact output index, destination, amount and measured network fee; invalidated before every confirmation recheck.';

NOTIFY pgrst, 'reload schema';

COMMIT;
