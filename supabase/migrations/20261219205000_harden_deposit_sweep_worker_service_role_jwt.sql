-- Current deposit confirmation/integrity and sweeper worker RPCs must
-- authenticate only from the signed Supabase service-role JWT. The PostgreSQL
-- session role GUC is not an authentication credential and must not be accepted
-- as an alternate way to enter these SECURITY DEFINER functions.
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
  v_config text[];
  v_is_definer boolean;
BEGIN
  FOR v_target IN
    SELECT signature
    FROM (VALUES
      ('public.allocate_deposit_address_nonce(uuid,text,bigint)'),
      ('public.allocate_gas_funding_nonce(uuid,text,text,text,bigint)'),
      ('public.check_gas_funding_eligibility(text,text,numeric,integer,numeric,integer)'),
      ('public.claim_confirmed_sweep_finality_check(text,integer)'),
      ('public.claim_deposit_integrity_checks(text,integer,integer)'),
      ('public.claim_gas_funding_operation(uuid,text,text,numeric,text)'),
      ('public.claim_next_deposit_sweep(text,integer)'),
      ('public.claim_next_sweep_reconciliation(text,integer)'),
      ('public.claim_or_initialize_resource_delegation(uuid,text,text,text,bigint,bigint)'),
      ('public.claim_pending_deposit_confirmations(text,integer,integer)'),
      ('public.complete_deposit_integrity_check(uuid,text,text,text,text,jsonb,integer)'),
      ('public.confirm_resource_undelegated(uuid,text,text)'),
      ('public.extend_sweep_lease(uuid,text,integer)'),
      ('public.persist_signed_btc_ltc_transaction(uuid,text,text,text,text,jsonb,integer)'),
      ('public.persist_signed_delegation(uuid,text,text,text)'),
      ('public.persist_signed_evm_transaction(uuid,text,text,bigint,text,text,text,text,text,numeric,bigint,integer)'),
      ('public.persist_signed_gas_funding(uuid,text,text,text,bigint,numeric,numeric)'),
      ('public.persist_signed_undelegation(uuid,text,text,text)'),
      ('public.process_deposit_atomic_with_lease(uuid,text,text,text,text,numeric,text,integer,bigint,text,text,integer,text,text)'),
      ('public.record_confirmed_sweep_finality_observation(uuid,text,text,text,text,bigint,integer,text,text,jsonb)'),
      ('public.record_evm_gas_funding_nonce_incident(uuid,text,text,bigint,text,bigint,bigint,text)'),
      ('public.record_evm_gas_funding_receipt(uuid,text,text,smallint,integer,numeric,numeric,bigint,text)'),
      ('public.record_sweep_recovery_attempt(uuid,text,text)'),
      ('public.release_pending_deposit_confirmation_claim(uuid,text)'),
      ('public.reserve_utxos_for_sweep(uuid,text,text,jsonb,integer)'),
      ('public.update_delegation_status(uuid,text,text,text,text)'),
      ('public.update_gas_funding_operation_status(uuid,text,text,text,text)'),
      ('public.update_sweep_operation_status(uuid,text,text,text,text,numeric,text,integer)'),
      ('public.verify_and_lock_pre_broadcast_cleanup(uuid,text)'),
      ('public.verify_sweep_ownership(uuid,text,text)')
    ) AS targets(signature)
  LOOP
    v_signature := pg_catalog.to_regprocedure(v_target.signature);
    IF v_signature IS NULL THEN
      RAISE EXCEPTION 'Required deposit/sweeper worker RPC is missing: %', v_target.signature;
    END IF;

    IF NOT pg_catalog.has_function_privilege('service_role', v_signature, 'EXECUTE')
       OR pg_catalog.has_function_privilege('anon', v_signature, 'EXECUTE')
       OR pg_catalog.has_function_privilege('authenticated', v_signature, 'EXECUTE') THEN
      RAISE EXCEPTION 'Unexpected execute ACL on deposit/sweeper worker RPC: %', v_target.signature;
    END IF;

    SELECT p.proconfig, p.prosecdef
      INTO v_config, v_is_definer
      FROM pg_catalog.pg_proc AS p
     WHERE p.oid = v_signature;

    IF NOT v_is_definer
       OR v_config IS NULL
       OR NOT (v_config @> ARRAY['search_path=""']) THEN
      RAISE EXCEPTION 'Worker RPC is not SECURITY DEFINER with an empty search_path: %', v_target.signature;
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
      -- Safe idempotent retry; the exact function already has the JWT-only guard.
      NULL;
    ELSE
      RAISE EXCEPTION
        'Unexpected service-role guard in worker RPC % (legacy %, hardened %); refusing rewrite.',
        v_target.signature, v_legacy_count, v_hardened_count;
    END IF;

    v_definition := pg_catalog.pg_get_functiondef(v_signature);
    v_hardened_count :=
      (pg_catalog.length(v_definition)
       - pg_catalog.length(pg_catalog.replace(v_definition, v_hardened_guard, '')))
      / pg_catalog.length(v_hardened_guard);

    IF v_hardened_count <> 1
       OR pg_catalog.strpos(v_definition, 'current_setting(''role'', true)') > 0 THEN
      RAISE EXCEPTION 'JWT-only service-role verification failed for worker RPC: %', v_target.signature;
    END IF;
  END LOOP;
END;
$migration$;

COMMIT;
