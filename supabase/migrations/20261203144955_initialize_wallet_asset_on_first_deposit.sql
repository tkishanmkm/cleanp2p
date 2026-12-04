-- CANDIDATE ONLY: not applied to production; keep deposit credit readiness blocked until separately approved.
-- Initialize a zero-value canonical wallet asset only for a user's first-ever
-- ledger activity in that asset. Never recreate an empty balance when prior
-- financial ledger history exists; that case requires manual reconciliation.
-- This is a function-definition-only migration: it does not mutate balances,
-- ledger entries, deposits, or escrow records during deployment.
BEGIN;

DO $initialize_first_wallet_asset$
DECLARE
    v_signature OID;
    v_definition TEXT;
    v_patched TEXT;
    v_old_block TEXT := $old$
    -- ================================================================
    -- LOCK AUTHORITATIVE wallet_assets ROW
    -- ================================================================

    PERFORM pg_advisory_xact_lock(
        hashtext(
            'wallet_asset:' ||
            v_user_id::TEXT || ':' ||
            v_asset
        )
    );

    SELECT id, balance
    INTO v_asset_id, v_previous_balance
    FROM public.wallet_assets
    WHERE user_id = v_user_id
      AND asset_symbol = v_asset
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object(
            'success', false,
            'code', 'WALLET_ASSET_NOT_PROVISIONED',
            'asset', v_asset
        );
    END IF;

    -- Never turn a corrupted/null wallet balance into a silent null credit.
    -- Require manual reconciliation before any deposit balance mutation.
    IF v_previous_balance IS NULL
       OR v_previous_balance < 0
       OR v_previous_balance::TEXT IN ('NaN', 'Infinity', '-Infinity') THEN
      RETURN jsonb_build_object(
        'success', false,
        'code', 'WALLET_ASSET_BALANCE_INVALID',
        'message', 'Wallet asset balance requires reconciliation; deposit credit was not applied',
        'asset', v_asset
      );
    END IF;$old$;
    v_new_block TEXT := $new$
    -- ================================================================
    -- LOCK AUTHORITATIVE wallet_assets ROW
    -- ================================================================

    PERFORM pg_advisory_xact_lock(
        hashtext(
            'wallet_asset:' ||
            v_user_id::TEXT || ':' ||
            v_asset
        )
    );

    SELECT id, balance
    INTO v_asset_id, v_previous_balance
    FROM public.wallet_assets
    WHERE user_id = v_user_id
      AND asset_symbol = v_asset
    FOR UPDATE;

    IF NOT FOUND THEN
        -- A missing asset row is safe to initialize only for a genuinely new
        -- user/asset ledger. Existing history must never be hidden by zero.
        IF EXISTS (
            SELECT 1
            FROM public.ledger_entries AS le
            WHERE le.user_id = v_user_id
              AND (
                    UPPER(BTRIM(COALESCE(le.asset, ''))) = v_asset
                    OR UPPER(BTRIM(COALESCE(le.crypto, ''))) = v_asset
                  )
        ) THEN
            RETURN jsonb_build_object(
                'success', false,
                'code', 'WALLET_ASSET_REQUIRES_RECONCILIATION',
                'asset', v_asset,
                'message', 'Wallet asset is missing despite existing ledger history; manual reconciliation is required'
            );
        END IF;

        IF NOT EXISTS (
            SELECT 1
            FROM public.assets AS a
            WHERE UPPER(BTRIM(a.code)) = v_asset
              AND a.is_enabled IS TRUE
        ) THEN
            RETURN jsonb_build_object(
                'success', false,
                'code', 'ASSET_NOT_ENABLED',
                'asset', v_asset
            );
        END IF;

        -- The per-user/asset advisory lock plus unique key serializes concurrent
        -- first deposits. All balance buckets receive their zero defaults.
        INSERT INTO public.wallet_assets (user_id, asset_symbol)
        VALUES (v_user_id, v_asset)
        ON CONFLICT (user_id, asset_symbol) DO NOTHING;

        SELECT id, balance
        INTO v_asset_id, v_previous_balance
        FROM public.wallet_assets
        WHERE user_id = v_user_id
          AND asset_symbol = v_asset
        FOR UPDATE;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'Wallet asset initialization failed for user % asset %', v_user_id, v_asset;
        END IF;
    END IF;

    -- Preserve the production corruption guard for both existing and new rows.
    IF v_previous_balance IS NULL
       OR v_previous_balance < 0
       OR v_previous_balance::TEXT IN ('NaN', 'Infinity', '-Infinity') THEN
      RETURN jsonb_build_object(
        'success', false,
        'code', 'WALLET_ASSET_BALANCE_INVALID',
        'message', 'Wallet asset balance requires reconciliation; deposit credit was not applied',
        'asset', v_asset
      );
    END IF;$new$;
    v_owner TEXT;
    v_is_security_definer BOOLEAN;
    v_config TEXT[];
BEGIN
    v_signature := to_regprocedure(
        'public.process_deposit_atomic(text,text,text,numeric,text,integer,bigint,text,text,integer,text)'
    );

    IF v_signature IS NULL THEN
        RAISE EXCEPTION 'Canonical process_deposit_atomic signature is missing.';
    END IF;

    SELECT pg_get_userbyid(p.proowner), p.prosecdef, p.proconfig
      INTO v_owner, v_is_security_definer, v_config
      FROM pg_proc AS p
     WHERE p.oid = v_signature;

    IF v_owner <> 'postgres'
       OR v_is_security_definer IS DISTINCT FROM TRUE
       OR v_config IS NULL
       OR NOT ('search_path=pg_catalog' = ANY(v_config)) THEN
        RAISE EXCEPTION 'Unexpected canonical deposit RPC owner/security/search_path; refusing to patch.';
    END IF;

    v_definition := pg_get_functiondef(v_signature);

    IF length(v_definition) - length(replace(v_definition, v_old_block, '')) <> length(v_old_block) THEN
        RAISE EXCEPTION 'Expected exactly one unmodified wallet asset lookup block; refusing to patch unknown RPC definition.';
    END IF;

    v_patched := replace(v_definition, v_old_block, v_new_block);

    IF v_patched = v_definition
       OR position('WALLET_ASSET_REQUIRES_RECONCILIATION' IN v_patched) = 0
       OR position('ON CONFLICT (user_id, asset_symbol) DO NOTHING' IN v_patched) = 0
       OR position('FOR UPDATE' IN v_patched) = 0
       OR position('WALLET_ASSET_NOT_PROVISIONED' IN v_patched) > 0 THEN
        RAISE EXCEPTION 'First-deposit wallet initialization patch validation failed.';
    END IF;

    EXECUTE v_patched;

    -- Preserve the live inner-RPC privilege boundary. The leased wrapper is
    -- the service-role entry point; this inner function stays postgres-only.
    IF has_function_privilege('anon', v_signature, 'EXECUTE')
       OR has_function_privilege('authenticated', v_signature, 'EXECUTE')
       OR has_function_privilege('service_role', v_signature, 'EXECUTE')
       OR NOT has_function_privilege('postgres', v_signature, 'EXECUTE') THEN
        RAISE EXCEPTION 'Canonical deposit RPC execute privileges changed unexpectedly.';
    END IF;
END;
$initialize_first_wallet_asset$;

COMMIT;
