-- Harden the no-UID trusted caller fallback in the currently deployed trade RPC
-- definitions. The signed Supabase JWT role is the only permitted proof of a
-- service-role caller; the SQL session role GUC is not an authentication claim.
--
-- This is a follow-up to the historical 20261019100100 patch. That migration's
-- old regex anchor does not match the currently deployed function layout. This
-- migration uses the exact current guard shape and fails closed on drift.
BEGIN;

DO $migration$
DECLARE
  v_target record;
  v_signature regprocedure;
  v_definition text;
  v_legacy_guard text := $legacy$ELSE IF auth.role() IS DISTINCT FROM 'service_role' AND current_setting('role', true) IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'Service role required when caller identity is not available.'; END IF;$legacy$;
  v_hardened_guard text := $hardened$ELSE IF COALESCE(auth.role(), '') <> 'service_role' THEN RAISE EXCEPTION 'Service role required when caller identity is not available.'; END IF;$hardened$;
  v_legacy_count integer;
  v_hardened_count integer;
BEGIN
  FOR v_target IN
    SELECT *
    FROM (VALUES
      ('public.initiate_trade_with_escrow(text,numeric,numeric,text,numeric,text,text,text,uuid)'),
      ('public.mark_p2p_trade_paid(uuid,uuid,text)'),
      ('public.cancel_p2p_trade(uuid,uuid,text)'),
      ('public.raise_trade_dispute(uuid,uuid,text)')
    ) AS targets(signature)
  LOOP
    v_signature := pg_catalog.to_regprocedure(v_target.signature);

    IF v_signature IS NULL THEN
      RAISE EXCEPTION 'Required trade RPC is missing: %', v_target.signature;
    END IF;

    v_definition := pg_catalog.pg_get_functiondef(v_signature);

    v_legacy_count :=
      (pg_catalog.length(v_definition)
       - pg_catalog.length(pg_catalog.replace(v_definition, v_legacy_guard, '')))
      / pg_catalog.length(v_legacy_guard);

    v_hardened_count :=
      (pg_catalog.length(v_definition)
       - pg_catalog.length(pg_catalog.replace(v_definition, v_hardened_guard, '')))
      / pg_catalog.length(v_hardened_guard);

    IF v_legacy_count = 1 AND v_hardened_count = 0 THEN
      v_definition := pg_catalog.replace(v_definition, v_legacy_guard, v_hardened_guard);
      EXECUTE v_definition;
    ELSIF v_legacy_count = 0 AND v_hardened_count = 1 THEN
      -- Already hardened; keep this migration safely repeatable.
      NULL;
    ELSE
      RAISE EXCEPTION
        'Unexpected service-role fallback guard in % (legacy %, hardened %); refusing rewrite.',
        v_target.signature, v_legacy_count, v_hardened_count;
    END IF;

    -- Re-read the installed definition and fail closed unless exactly the
    -- JWT-only guard remains and no session-role GUC is consulted.
    v_definition := pg_catalog.pg_get_functiondef(v_signature);

    v_hardened_count :=
      (pg_catalog.length(v_definition)
       - pg_catalog.length(pg_catalog.replace(v_definition, v_hardened_guard, '')))
      / pg_catalog.length(v_hardened_guard);

    IF v_hardened_count <> 1
       OR pg_catalog.position('current_setting(''role'', true)' IN v_definition) > 0 THEN
      RAISE EXCEPTION
        'Trade RPC role guard verification failed after patch: %',
        v_target.signature;
    END IF;
  END LOOP;
END;
$migration$;

COMMIT;
