-- PostgreSQL identifiers are limited to 63 bytes. Replace the truncated
-- TRON confirmation-proof wrapper name with a short, stable PostgREST RPC name.
BEGIN;

CREATE OR REPLACE FUNCTION public.invalidate_tron_withdrawal_receipt_proof_lease(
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

REVOKE ALL ON FUNCTION public.invalidate_tron_withdrawal_receipt_proof_lease(uuid,text,text,text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.invalidate_tron_withdrawal_receipt_proof_lease(uuid,text,text,text)
  TO service_role, postgres;

DROP FUNCTION IF EXISTS public.invalidate_tron_withdrawal_receipt_proof_with_confirmation_leas(uuid,text,text,text);

COMMENT ON FUNCTION public.invalidate_tron_withdrawal_receipt_proof_lease(uuid,text,text,text) IS
  'Invalidates TRON withdrawal receipt evidence only for the current unexpired confirmation worker lease.';

NOTIFY pgrst, 'reload schema';

COMMIT;
