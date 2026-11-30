-- Step 53 follow-up: distinguish first signed-payload insert from later status updates.
-- The insert must match live RESERVED inputs; later updates must retain held inputs.

DO $step53_guard_transition$
DECLARE
  v_definition text;
  v_old_declaration text := '  v_payout_output_amount numeric;';
  v_new_declaration text := E'  v_payout_output_amount numeric;\n  v_reservation_states text[];\n  v_require_reserved_lease boolean;';
  v_old_query text := E'    SELECT pg_catalog.count(*) INTO v_reserved_count';
  v_new_query text := E'    IF TG_OP = ''INSERT'' THEN\n      v_reservation_states := ARRAY[''RESERVED''];\n      v_require_reserved_lease := TRUE;\n    ELSE\n      v_reservation_states := ARRAY[''SIGNED'', ''BROADCASTED'', ''RECOVERY_REQUIRED'', ''CONFIRMED''];\n      v_require_reserved_lease := FALSE;\n    END IF;\n\n    SELECT pg_catalog.count(*) INTO v_reserved_count';
  v_old_filter text := E'      AND r.status = ''RESERVED''\n      AND r.reserved_until > pg_catalog.clock_timestamp();';
  v_new_filter text := E'      AND r.status = ANY(v_reservation_states)\n      AND (NOT v_require_reserved_lease OR r.reserved_until > pg_catalog.clock_timestamp());';
  v_old_filter_count integer;
BEGIN
  v_definition := pg_catalog.pg_get_functiondef(
    'public.guard_onchain_withdrawal_broadcast_record()'::regprocedure
  );

  v_old_filter_count :=
    (pg_catalog.length(v_definition)
      - pg_catalog.length(pg_catalog.replace(v_definition, v_old_filter, '')))
      / pg_catalog.length(v_old_filter);

  IF pg_catalog.strpos(v_definition, v_old_declaration) = 0
     OR pg_catalog.strpos(v_definition, v_old_query) = 0
     OR v_old_filter_count <> 2 THEN
    RAISE EXCEPTION 'Step 53 transition-guard preflight failed; live function differs from the reviewed Step 53 body';
  END IF;

  v_definition := pg_catalog.replace(v_definition, v_old_declaration, v_new_declaration);
  v_definition := pg_catalog.replace(v_definition, v_old_query, v_new_query);
  v_definition := pg_catalog.replace(v_definition, v_old_filter, v_new_filter);
  EXECUTE v_definition;
END;
$step53_guard_transition$;
