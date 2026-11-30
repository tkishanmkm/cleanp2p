DO $step53_mirror_hash_collision$
DECLARE
  v_definition text;
  v_old text := E'  ) THEN\n    RAISE EXCEPTION ''Signed UTXO transaction hash is already assigned to another withdrawal''';
  v_new text := E'  ) OR EXISTS (\n    SELECT 1 FROM public.withdrawals mirror\n    WHERE lower(coalesce(nullif(pg_catalog.btrim(mirror.tx_hash), ''''), nullif(pg_catalog.btrim(mirror.txid), ''''))) = v_hash\n      AND mirror.id <> p_withdrawal_id\n  ) THEN\n    RAISE EXCEPTION ''Signed UTXO transaction hash is already assigned to another withdrawal''';
BEGIN
  v_definition := pg_catalog.pg_get_functiondef(
    'public.persist_signed_utxo_withdrawal(uuid,text,text,text,text,jsonb)'::regprocedure
  );
  IF pg_catalog.strpos(v_definition, v_old) = 0 THEN
    RAISE EXCEPTION 'Step 53 mirror collision preflight failed; persistence RPC differs from the reviewed version';
  END IF;
  v_definition := pg_catalog.replace(v_definition, v_old, v_new);
  EXECUTE v_definition;
END;
$step53_mirror_hash_collision$;
