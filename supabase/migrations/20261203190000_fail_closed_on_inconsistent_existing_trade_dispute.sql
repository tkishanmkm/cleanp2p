-- CANDIDATE ONLY: not applied to production; fail-closed dispute replay correction pending deployment approval.
-- Fail closed when a trade is already marked disputed but its case records
-- are missing or ambiguous. Preserve the deployed function body, owner, ACL,
-- SECURITY DEFINER setting, and hardened empty search_path.
DO $migration$
DECLARE
    v_function_oid OID := 'public.raise_trade_dispute(uuid,uuid,text)'::regprocedure;
    v_definition TEXT;
    v_old_declaration TEXT := $olddecl$v_dispute_id UUID;$olddecl$;
    v_new_declaration TEXT := $newdecl$v_dispute_id UUID;
    v_open_dispute_count INTEGER;$newdecl$;
    v_old_block TEXT := replace($old$
        SELECT id
        INTO v_dispute_id
        FROM public.disputes
        WHERE trade_id = p_trade_id
          AND LOWER(status::TEXT) = 'open'
        ORDER BY created_at DESC
        LIMIT 1;

        RETURN jsonb_build_object(
            'success', true,
            'dispute_id', v_dispute_id,
            'trade_id', p_trade_id,
            'status', 'disputed',
            'escrow_status', 'DISPUTED',
            'message', 'Trade already disputed; idempotent success.'
        );
$old$, E'\r\n', E'\n');
    v_new_block TEXT := replace($new$
        SELECT COUNT(*)::INTEGER, (ARRAY_AGG(id))[1]
        INTO v_open_dispute_count, v_dispute_id
        FROM public.disputes
        WHERE trade_id = p_trade_id
          AND LOWER(status::TEXT) = 'open';

        IF v_open_dispute_count = 0 THEN
            RAISE EXCEPTION 'Trade is marked disputed but has no open dispute case; manual reconciliation required.'
                USING ERRCODE = 'P0001', DETAIL = 'DISPUTED_TRADE_CASE_MISSING';
        ELSIF v_open_dispute_count <> 1 THEN
            RAISE EXCEPTION 'Trade has multiple open dispute cases; manual reconciliation required.'
                USING ERRCODE = 'P0001', DETAIL = 'DISPUTED_TRADE_MULTIPLE_OPEN_CASES';
        END IF;

        RETURN jsonb_build_object(
            'success', true,
            'dispute_id', v_dispute_id,
            'trade_id', p_trade_id,
            'status', 'disputed',
            'escrow_status', 'DISPUTED',
            'message', 'Trade already disputed; verified idempotent success.'
        );
$new$, E'\r\n', E'\n');
    v_owner TEXT;
    v_security_definer BOOLEAN;
    v_config TEXT[];
BEGIN
    SELECT pg_get_userbyid(p.proowner), p.prosecdef, p.proconfig
      INTO v_owner, v_security_definer, v_config
      FROM pg_proc p WHERE p.oid = v_function_oid;

    IF v_owner <> 'postgres'
       OR v_security_definer IS DISTINCT FROM TRUE
       OR v_config IS NULL
       OR NOT ('search_path=""' = ANY(v_config)) THEN
        RAISE EXCEPTION 'Unexpected raise_trade_dispute owner/security/search_path; refusing patch.';
    END IF;

    v_definition := replace(pg_get_functiondef(v_function_oid), E'\r\n', E'\n');
    IF (length(v_definition) - length(replace(v_definition, v_old_declaration, ''))) / length(v_old_declaration) <> 1 THEN
        RAISE EXCEPTION 'Expected exactly one canonical dispute ID declaration; refusing patch.';
    END IF;
    IF (length(v_definition) - length(replace(v_definition, v_old_block, ''))) / length(v_old_block) <> 1 THEN
        RAISE EXCEPTION 'Expected exactly one canonical disputed-trade idempotency block; refusing patch.';
    END IF;

    v_definition := replace(v_definition, v_old_declaration, v_new_declaration);
    v_definition := replace(v_definition, v_old_block, v_new_block);
    EXECUTE v_definition;

    SELECT pg_get_userbyid(p.proowner), p.prosecdef, p.proconfig
      INTO v_owner, v_security_definer, v_config
      FROM pg_proc p WHERE p.oid = v_function_oid;

    IF v_owner <> 'postgres'
       OR v_security_definer IS DISTINCT FROM TRUE
       OR v_config IS NULL
       OR NOT ('search_path=""' = ANY(v_config)) THEN
        RAISE EXCEPTION 'raise_trade_dispute security configuration changed unexpectedly.';
    END IF;

    IF NOT has_function_privilege('authenticated', v_function_oid, 'EXECUTE')
       OR NOT has_function_privilege('service_role', v_function_oid, 'EXECUTE')
       OR has_function_privilege('anon', v_function_oid, 'EXECUTE') THEN
        RAISE EXCEPTION 'raise_trade_dispute execute privileges changed unexpectedly.';
    END IF;
END;
$migration$;
