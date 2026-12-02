-- Align expiry replay proof with the canonical ledger idempotency key written by expire_p2p_trade.
BEGIN;
DO $fix_expiry_idempotency_key$
DECLARE
  v_definition text;
  v_old text := 'le.idempotency_key = ''trade_exp:'' || p_trade_id::text';
  v_new text := 'le.idempotency_key = ''trade_expire:'' || p_trade_id::text';
BEGIN
  SELECT pg_catalog.pg_get_functiondef('public.expire_p2p_trade(uuid)'::regprocedure)
    INTO v_definition;
  IF pg_catalog.strpos(v_definition, v_old) = 0 THEN
    RAISE EXCEPTION 'expiry idempotency key guard anchor missing';
  END IF;
  v_definition := pg_catalog.replace(v_definition, v_old, v_new);
  EXECUTE v_definition;
END;
$fix_expiry_idempotency_key$;
ALTER FUNCTION public.expire_p2p_trade(UUID) SET search_path = '';
COMMIT;
