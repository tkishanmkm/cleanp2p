-- All targeted withdrawal worker RPCs already require service_role at the
-- execute-ACL layer and the worker calls them with the Supabase service-role
-- client. Remove current_setting('role') as an alternate identity signal.
-- Do not add grants or modify any legacy overloads.
BEGIN;

DO $migration$
DECLARE
  v_target record;
  v_signature regprocedure;
  v_definition text;
  v_legacy_pattern text := $pattern$IF[[:space:]]+auth[.]role[(][)][[:space:]]+IS[[:space:]]+DISTINCT[[:space:]]+FROM[[:space:]]+'service_role'[[:space:]]+AND[[:space:]]+current_setting[(]'role',[[:space:]]*true[)][[:space:]]+IS[[:space:]]+DISTINCT[[:space:]]+FROM[[:space:]]+'service_role'[[:space:]]+THEN$pattern$;
  v_hardened_guard text := $hardened$IF auth.role() IS DISTINCT FROM 'service_role' THEN$hardened$;
  v_legacy_count integer;
  v_hardened_count integer;
BEGIN
  FOR v_target IN
    SELECT signature
    FROM (VALUES
      ('public.claim_pending_withdrawal_confirmations(text,integer,integer)'),
      ('public.claim_pending_withdrawals(integer,text)'),
      ('public.complete_onchain_withdrawal_with_confirmation_lease(uuid,text,numeric,text,text)'),
      ('public.invalidate_evm_withdrawal_receipt_proof_with_confirmation_lease(uuid,text,text,text,text)'),
      ('public.invalidate_tron_withdrawal_receipt_proof_lease(uuid,text,text,text)'),
      ('public.invalidate_utxo_withdrawal_receipt_proof_lease(uuid,text,text,text,text)'),
      ('public.mark_withdrawal_ambiguous_broadcast(uuid,text,text,text)'),
      ('public.process_failed_withdrawal_with_confirmation_lease(uuid,text,text,numeric,text,boolean,text)'),
      ('public.process_failed_withdrawal_with_dispatch_lease(uuid,text,text,numeric,text,boolean)'),
      ('public.record_evm_withdrawal_nonce_incident_with_confirmation_lease(uuid,text,text,bigint,text,bigint,bigint,text,text)'),
      ('public.record_evm_withdrawal_receipt_proof_with_confirmation_lease(uuid,text,text,smallint,integer,bigint,text,bigint,text,integer,numeric,numeric,text,text,text,text,numeric,text,integer)'),
      ('public.record_onchain_withdrawal_broadcast(uuid,text,text)'),
      ('public.record_tron_withdrawal_receipt_proof_with_confirmation_lease(uuid,text,text,bigint,text,integer,numeric,text,integer,text,text,text,text,numeric,text,text)'),
      ('public.record_utxo_withdrawal_receipt_proof_lease(uuid,text,text,bigint,text,integer,text,integer,numeric,numeric,text,text,text,jsonb,integer)')
    ) AS targets(signature)
  LOOP
    v_signature := pg_catalog.to_regprocedure(v_target.signature);

    IF v_signature IS NULL THEN
      RAISE EXCEPTION 'Required withdrawal worker RPC is missing: %', v_target.signature;
    END IF;

    IF NOT pg_catalog.has_function_privilege('service_role', v_signature, 'EXECUTE')
       OR pg_catalog.has_function_privilege('anon', v_signature, 'EXECUTE')
       OR pg_catalog.has_function_privilege('authenticated', v_signature, 'EXECUTE') THEN
      RAISE EXCEPTION 'Unexpected execute ACL on withdrawal worker RPC: %', v_target.signature;
    END IF;

    SELECT p.proconfig
      INTO v_definition
      FROM pg_catalog.pg_proc AS p
     WHERE p.oid = v_signature;

    IF v_definition IS NULL OR NOT (v_definition = ANY(ARRAY['search_path=""'])) THEN
      -- proconfig is checked again below using an independent catalog lookup;
      -- fail closed unless the SECURITY DEFINER path remains empty.
      IF NOT EXISTS (
        SELECT 1 FROM pg_catalog.pg_proc AS p
         WHERE p.oid = v_signature
           AND p.proconfig @> ARRAY['search_path=""']
           AND p.prosecdef
      ) THEN
        RAISE EXCEPTION 'Withdrawal worker RPC is not SECURITY DEFINER with an empty search_path: %', v_target.signature;
      END IF;
    END IF;

    v_definition := pg_catalog.pg_get_functiondef(v_signature);
    v_legacy_count := pg_catalog.regexp_count(v_definition, v_legacy_pattern);
    v_hardened_count :=
      (pg_catalog.length(v_definition)
       - pg_catalog.length(pg_catalog.replace(v_definition, v_hardened_guard, '')))
      / pg_catalog.length(v_hardened_guard);

    IF v_legacy_count = 1 AND v_hardened_count = 0 THEN
      v_definition := pg_catalog.regexp_replace(
        v_definition,
        v_legacy_pattern,
        v_hardened_guard,
        'g'
      );
      EXECUTE v_definition;
    ELSIF v_legacy_count = 0 AND v_hardened_count = 1 THEN
      -- Already hardened; safe idempotent retry.
      NULL;
    ELSE
      RAISE EXCEPTION
        'Unexpected service-role guard in withdrawal worker RPC % (legacy %, hardened %); refusing rewrite.',
        v_target.signature, v_legacy_count, v_hardened_count;
    END IF;

    v_definition := pg_catalog.pg_get_functiondef(v_signature);
    v_hardened_count :=
      (pg_catalog.length(v_definition)
       - pg_catalog.length(pg_catalog.replace(v_definition, v_hardened_guard, '')))
      / pg_catalog.length(v_hardened_guard);

    IF v_hardened_count <> 1
       OR pg_catalog.strpos(v_definition, 'current_setting(''role'', true)') > 0 THEN
      RAISE EXCEPTION 'JWT-only service-role verification failed for withdrawal worker RPC: %', v_target.signature;
    END IF;
  END LOOP;
END;
$migration$;

COMMIT;
