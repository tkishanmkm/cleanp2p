-- Withdrawal reservation and idempotency RPCs are executed only by the
-- server-side Supabase service-role client. Require the signed JWT role claim;
-- do not treat the SQL session role GUC as authentication.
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
      ('public.request_withdrawal(uuid,text,text,numeric,numeric,text,numeric)'),
      ('public.request_withdrawal_idempotent(uuid,text,text,numeric,numeric,text,numeric,text)'),
      ('public.get_withdrawal_idempotency_replay(uuid,text,text,numeric,text,text)'),
      ('public.check_withdrawal_idempotency(uuid,text,text,numeric,numeric,text,numeric,text)')
    ) AS targets(signature)
  LOOP
    v_signature := pg_catalog.to_regprocedure(v_target.signature);
    IF v_signature IS NULL THEN
      RAISE EXCEPTION 'Required withdrawal reservation RPC is missing: %', v_target.signature;
    END IF;

    IF v_signature = pg_catalog.to_regprocedure(
         'public.request_withdrawal(uuid,text,text,numeric,numeric,text,numeric)'
       ) THEN
      -- The preceding 20261219135042 migration deliberately makes the raw
      -- reservation primitive postgres-only. service_role enters through the
      -- postgres-owned request_withdrawal_idempotent wrapper instead.
      IF pg_catalog.has_function_privilege('service_role', v_signature, 'EXECUTE')
         OR pg_catalog.has_function_privilege('anon', v_signature, 'EXECUTE')
         OR pg_catalog.has_function_privilege('authenticated', v_signature, 'EXECUTE')
         OR NOT pg_catalog.has_function_privilege('postgres', v_signature, 'EXECUTE') THEN
        RAISE EXCEPTION 'Unexpected owner-only execute ACL on raw withdrawal reservation RPC: %', v_target.signature;
      END IF;
    ELSIF NOT pg_catalog.has_function_privilege('service_role', v_signature, 'EXECUTE')
       OR pg_catalog.has_function_privilege('anon', v_signature, 'EXECUTE')
       OR pg_catalog.has_function_privilege('authenticated', v_signature, 'EXECUTE') THEN
      RAISE EXCEPTION 'Unexpected execute ACL on withdrawal reservation RPC: %', v_target.signature;
    END IF;

    SELECT p.proconfig, p.prosecdef
      INTO v_config, v_is_definer
      FROM pg_catalog.pg_proc AS p
     WHERE p.oid = v_signature;

    IF NOT v_is_definer
       OR v_config IS NULL
       OR NOT (v_config @> ARRAY['search_path=""']) THEN
      RAISE EXCEPTION 'Withdrawal reservation RPC is not SECURITY DEFINER with an empty search_path: %', v_target.signature;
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
      -- Safe idempotent retry.
      NULL;
    ELSE
      RAISE EXCEPTION
        'Unexpected service-role guard in withdrawal reservation RPC % (legacy %, hardened %); refusing rewrite.',
        v_target.signature, v_legacy_count, v_hardened_count;
    END IF;

    v_definition := pg_catalog.pg_get_functiondef(v_signature);
    v_hardened_count :=
      (pg_catalog.length(v_definition)
       - pg_catalog.length(pg_catalog.replace(v_definition, v_hardened_guard, '')))
      / pg_catalog.length(v_hardened_guard);

    IF v_hardened_count <> 1
       OR pg_catalog.strpos(v_definition, 'current_setting(''role'', true)') > 0 THEN
      RAISE EXCEPTION 'JWT-only service-role verification failed for withdrawal reservation RPC: %', v_target.signature;
    END IF;

    IF v_signature = pg_catalog.to_regprocedure(
         'public.request_withdrawal(uuid,text,text,numeric,numeric,text,numeric)'
       ) AND (
         pg_catalog.has_function_privilege('service_role', v_signature, 'EXECUTE')
         OR NOT pg_catalog.has_function_privilege('postgres', v_signature, 'EXECUTE')
       ) THEN
      RAISE EXCEPTION 'Raw withdrawal reservation RPC privilege changed during JWT hardening: %', v_target.signature;
    END IF;
  END LOOP;
END;
$migration$;

COMMIT;
