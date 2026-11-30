-- Fence receipt-proof and nonce-incident mutations to the current confirmation worker.
-- A stale worker must not overwrite or invalidate evidence after lease ownership changes.
BEGIN;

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
  p_confirmation_worker_id text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_withdrawal public.onchain_withdrawals%ROWTYPE;
  v_result jsonb;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role'
     AND current_setting('role', true) IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service role required to persist EVM withdrawal receipt proof'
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
     OR upper(coalesce(v_withdrawal.network, '')) <> upper(pg_catalog.btrim(coalesce(p_network, ''))) THEN
    RAISE EXCEPTION 'Active confirmation lease, exact EVM network and transaction hash are required for receipt proof'
      USING ERRCODE = '42501';
  END IF;

  v_result := public.record_evm_withdrawal_receipt_proof(
    p_withdrawal_id, p_network, p_tx_hash, p_receipt_status, p_chain_id,
    p_transaction_nonce, p_signer_address, p_block_number, p_block_hash,
    p_confirmations, p_gas_used, p_effective_gas_price
  );
  RETURN v_result;
END;
$function$;

CREATE OR REPLACE FUNCTION public.invalidate_evm_withdrawal_receipt_proof_with_confirmation_lease(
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
  v_result jsonb;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role'
     AND current_setting('role', true) IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service role required to invalidate EVM withdrawal receipt proof'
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
     OR upper(coalesce(v_withdrawal.network, '')) <> upper(pg_catalog.btrim(coalesce(p_network, ''))) THEN
    RAISE EXCEPTION 'Active confirmation lease, exact EVM network and transaction hash are required for proof invalidation'
      USING ERRCODE = '42501';
  END IF;

  v_result := public.invalidate_evm_withdrawal_receipt_proof(
    p_withdrawal_id, p_network, p_tx_hash, p_reason
  );
  RETURN v_result;
END;
$function$;

CREATE OR REPLACE FUNCTION public.record_tron_withdrawal_receipt_proof_with_confirmation_lease(
  p_withdrawal_id uuid,
  p_tx_hash text,
  p_receipt_result text,
  p_block_number bigint,
  p_block_hash text,
  p_confirmations integer,
  p_actual_gas_amount numeric,
  p_gas_asset text,
  p_payout_event_index integer,
  p_payout_token_contract_hex text,
  p_payout_from_hex text,
  p_payout_to_address text,
  p_payout_to_hex text,
  p_payout_amount_units numeric,
  p_payout_call_data text,
  p_confirmation_worker_id text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_withdrawal public.onchain_withdrawals%ROWTYPE;
  v_result jsonb;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role'
     AND current_setting('role', true) IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service role required to persist TRON withdrawal receipt proof'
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
     OR upper(coalesce(v_withdrawal.network, '')) <> 'TRC20' THEN
    RAISE EXCEPTION 'Active confirmation lease and exact TRON transaction identity are required for receipt proof'
      USING ERRCODE = '42501';
  END IF;

  v_result := public.record_tron_withdrawal_receipt_proof(
    p_withdrawal_id, p_tx_hash, p_receipt_result, p_block_number, p_block_hash,
    p_confirmations, p_actual_gas_amount, p_gas_asset, p_payout_event_index,
    p_payout_token_contract_hex, p_payout_from_hex, p_payout_to_address,
    p_payout_to_hex, p_payout_amount_units, p_payout_call_data
  );
  RETURN v_result;
END;
$function$;

CREATE OR REPLACE FUNCTION public.invalidate_tron_withdrawal_receipt_proof_with_confirmation_lease(
  p_withdrawal_id uuid,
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
  v_result jsonb;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role'
     AND current_setting('role', true) IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service role required to invalidate TRON withdrawal receipt proof'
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
     OR upper(coalesce(v_withdrawal.network, '')) <> 'TRC20' THEN
    RAISE EXCEPTION 'Active confirmation lease and exact TRON transaction identity are required for proof invalidation'
      USING ERRCODE = '42501';
  END IF;

  v_result := public.invalidate_tron_withdrawal_receipt_proof(
    p_withdrawal_id, p_tx_hash, p_reason
  );
  RETURN v_result;
END;
$function$;

CREATE OR REPLACE FUNCTION public.record_evm_withdrawal_nonce_incident_with_confirmation_lease(
  p_withdrawal_id uuid,
  p_network text,
  p_wallet_address text,
  p_expected_nonce bigint,
  p_expected_tx_hash text,
  p_observed_latest_nonce bigint,
  p_observed_pending_nonce bigint,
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
  v_result jsonb;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role'
     AND current_setting('role', true) IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service role required to record EVM withdrawal nonce incident'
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
     OR lower(coalesce(v_withdrawal.tx_hash, '')) <> lower(pg_catalog.btrim(coalesce(p_expected_tx_hash, '')))
     OR upper(coalesce(v_withdrawal.network, '')) <> upper(pg_catalog.btrim(coalesce(p_network, ''))) THEN
    RAISE EXCEPTION 'Active confirmation lease and exact EVM nonce incident identity are required'
      USING ERRCODE = '42501';
  END IF;

  v_result := public.record_evm_withdrawal_nonce_incident(
    p_withdrawal_id, p_network, p_wallet_address, p_expected_nonce,
    p_expected_tx_hash, p_observed_latest_nonce, p_observed_pending_nonce, p_reason
  );
  RETURN v_result;
END;
$function$;

REVOKE ALL ON FUNCTION public.record_evm_withdrawal_receipt_proof(uuid,text,text,smallint,integer,bigint,text,bigint,text,integer,numeric,numeric)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.record_evm_withdrawal_receipt_proof(uuid,text,text,smallint,integer,bigint,text,bigint,text,integer,numeric,numeric)
  TO postgres;

REVOKE ALL ON FUNCTION public.invalidate_evm_withdrawal_receipt_proof(uuid,text,text,text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.invalidate_evm_withdrawal_receipt_proof(uuid,text,text,text)
  TO postgres;

REVOKE ALL ON FUNCTION public.record_tron_withdrawal_receipt_proof(uuid,text,text,bigint,text,integer,numeric,text,integer,text,text,text,text,numeric,text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.record_tron_withdrawal_receipt_proof(uuid,text,text,bigint,text,integer,numeric,text,integer,text,text,text,text,numeric,text)
  TO postgres;

REVOKE ALL ON FUNCTION public.invalidate_tron_withdrawal_receipt_proof(uuid,text,text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.invalidate_tron_withdrawal_receipt_proof(uuid,text,text)
  TO postgres;

REVOKE ALL ON FUNCTION public.record_evm_withdrawal_nonce_incident(uuid,text,text,bigint,text,bigint,bigint,text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.record_evm_withdrawal_nonce_incident(uuid,text,text,bigint,text,bigint,bigint,text)
  TO postgres;

REVOKE ALL ON FUNCTION public.record_evm_withdrawal_receipt_proof_with_confirmation_lease(uuid,text,text,smallint,integer,bigint,text,bigint,text,integer,numeric,numeric,text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_evm_withdrawal_receipt_proof_with_confirmation_lease(uuid,text,text,smallint,integer,bigint,text,bigint,text,integer,numeric,numeric,text)
  TO service_role, postgres;

REVOKE ALL ON FUNCTION public.invalidate_evm_withdrawal_receipt_proof_with_confirmation_lease(uuid,text,text,text,text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.invalidate_evm_withdrawal_receipt_proof_with_confirmation_lease(uuid,text,text,text,text)
  TO service_role, postgres;

REVOKE ALL ON FUNCTION public.record_tron_withdrawal_receipt_proof_with_confirmation_lease(uuid,text,text,bigint,text,integer,numeric,text,integer,text,text,text,text,numeric,text,text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_tron_withdrawal_receipt_proof_with_confirmation_lease(uuid,text,text,bigint,text,integer,numeric,text,integer,text,text,text,text,numeric,text,text)
  TO service_role, postgres;

REVOKE ALL ON FUNCTION public.invalidate_tron_withdrawal_receipt_proof_with_confirmation_lease(uuid,text,text,text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.invalidate_tron_withdrawal_receipt_proof_with_confirmation_lease(uuid,text,text,text)
  TO service_role, postgres;

REVOKE ALL ON FUNCTION public.record_evm_withdrawal_nonce_incident_with_confirmation_lease(uuid,text,text,bigint,text,bigint,bigint,text,text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_evm_withdrawal_nonce_incident_with_confirmation_lease(uuid,text,text,bigint,text,bigint,bigint,text,text)
  TO service_role, postgres;

COMMENT ON FUNCTION public.record_evm_withdrawal_receipt_proof_with_confirmation_lease(uuid,text,text,smallint,integer,bigint,text,bigint,text,integer,numeric,numeric,text) IS
  'Persists EVM withdrawal receipt evidence only for the current unexpired confirmation worker lease.';

COMMENT ON FUNCTION public.record_tron_withdrawal_receipt_proof_with_confirmation_lease(uuid,text,text,bigint,text,integer,numeric,text,integer,text,text,text,text,numeric,text,text) IS
  'Persists TRON withdrawal receipt evidence only for the current unexpired confirmation worker lease.';

NOTIFY pgrst, 'reload schema';

COMMIT;
