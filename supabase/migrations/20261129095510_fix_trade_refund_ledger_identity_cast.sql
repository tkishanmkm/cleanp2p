-- Correct UUID/text comparison for the deployed ledger user_id type in cancellation/expiry replay guards.
BEGIN;
DO $fix_ledger_user_id_comparisons$
DECLARE
  v_definition text;
  v_old text := 'le.user_id = v_trade.seller_id';
  v_new text := 'le.user_id::text = v_trade.seller_id::text';
BEGIN
  SELECT pg_catalog.pg_get_functiondef('public.cancel_p2p_trade(uuid,uuid,text)'::regprocedure)
    INTO v_definition;
  IF pg_catalog.strpos(v_definition, v_old) = 0 THEN
    RAISE EXCEPTION 'cancel_p2p_trade ledger user comparison anchor missing';
  END IF;
  v_definition := pg_catalog.replace(v_definition, v_old, v_new);
  EXECUTE v_definition;

  SELECT pg_catalog.pg_get_functiondef('public.expire_p2p_trade(uuid)'::regprocedure)
    INTO v_definition;
  IF pg_catalog.strpos(v_definition, v_old) = 0 THEN
    RAISE EXCEPTION 'expire_p2p_trade ledger user comparison anchor missing';
  END IF;
  v_definition := pg_catalog.replace(v_definition, v_old, v_new);
  EXECUTE v_definition;
END;
$fix_ledger_user_id_comparisons$;
ALTER FUNCTION public.cancel_p2p_trade(UUID, UUID, TEXT) SET search_path = '';
ALTER FUNCTION public.expire_p2p_trade(UUID) SET search_path = '';
COMMIT;
