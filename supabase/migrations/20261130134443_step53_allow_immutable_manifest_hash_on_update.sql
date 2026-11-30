DO $step53_manifest_hash_update$
DECLARE
  v_definition text;
  v_old text := '       OR NEW.signed_utxo_intent_sha256 IS NOT NULL THEN';
  v_new text := '       OR (TG_OP = ''INSERT'' AND NEW.signed_utxo_intent_sha256 IS NOT NULL) THEN';
BEGIN
  v_definition := pg_catalog.pg_get_functiondef(
    'public.guard_onchain_withdrawal_broadcast_record()'::regprocedure
  );
  IF pg_catalog.strpos(v_definition, v_old) = 0 THEN
    RAISE EXCEPTION 'Step 53 manifest-hash preflight failed; live UTXO guard differs from the reviewed version';
  END IF;
  v_definition := pg_catalog.replace(v_definition, v_old, v_new);
  EXECUTE v_definition;
END;
$step53_manifest_hash_update$;
