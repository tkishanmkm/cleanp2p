-- Step 82 disposable PostgreSQL runtime assertions.
-- Prerequisite: create the minimal fixture schema and auth.role() test shim,
-- then apply migrations 20261014032736, 20261123153730, 20261123154441,
-- and 20261123154456 from supabase/migrations in that disposable database.
-- Never run this fixture against production or staging.

SET request.jwt.claim.role = 'service_role';

DO $step82$
DECLARE
  v_user UUID := '00000000-0000-0000-0000-000000000082';
  v_address TEXT := '0x1111111111111111111111111111111111111111';
  v_from TEXT := '0x2222222222222222222222222222222222222222';
  v_block_hash TEXT := '0x' || repeat('b', 64);
  v_conflict_hash TEXT := '0x' || repeat('c', 64);
  v_new_hash TEXT := '0x' || repeat('d', 64);
  v_tx1 TEXT := '0x' || repeat('1', 64);
  v_tx2 TEXT := '0x' || repeat('2', 64);
  v_tx3 TEXT := '0x' || repeat('3', 64);
  v_id UUID;
  v_result JSONB;
  v_balance NUMERIC;
  v_failed BOOLEAN;
  v_deposit_id UUID;
  v_ledger_id UUID;
BEGIN
  INSERT INTO public.user_deposit_addresses(user_id, network, address)
  VALUES (v_user, 'ethereum', v_address);

  INSERT INTO public.wallet_assets(user_id, asset_symbol, balance)
  VALUES (v_user, 'ETH', 100);

  -- Case A: real claim RPC -> exact leased wrapper -> canonical credit -> block proof.
  INSERT INTO public.deposits(user_id, chain, token_symbol, tx_hash, amount, from_address,
    to_address, status, block_number, asset, output_index)
  VALUES (v_user, 'ETH', 'ETH', v_tx1, 2.5, v_from, v_address, 'PENDING', NULL, 'ETH', 0);

  INSERT INTO public.onchain_deposits(user_id, tx_hash, network, address, amount,
    asset_symbol, confirmations, required_confirmations, status, to_address, asset,
    asset_code, network_code, output_index)
  VALUES (v_user, v_tx1, 'ETH', v_address, 2.5, 'ETH', 0, 12, 'PENDING',
    v_address, 'ETH', 'ETH', 'ETH', 0)
  RETURNING id INTO v_id;

  SELECT id INTO v_id
  FROM public.claim_pending_deposit_confirmations('step82-worker-success', 10, 300)
  WHERE tx_hash = v_tx1;

  IF v_id IS NULL THEN RAISE EXCEPTION 'ASSERT: pending row was not claimed'; END IF;

  v_result := public.process_deposit_atomic_with_lease(
    v_id, 'step82-worker-success', v_address, 'ETH', 'ETH', 2.5, v_tx1, 0,
    1200, v_from, NULL, 12, 'step82-fixture', v_block_hash
  );

  IF v_result->>'success' IS DISTINCT FROM 'true'
     OR v_result->>'status' IS DISTINCT FROM 'CONFIRMED'
     OR v_result->>'credited' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'ASSERT: successful credit result unexpected: %', v_result;
  END IF;

  SELECT balance INTO v_balance FROM public.wallet_assets
   WHERE user_id = v_user AND asset_symbol = 'ETH';
  IF v_balance IS DISTINCT FROM 102.5 THEN
    RAISE EXCEPTION 'ASSERT: wallet balance after credit expected 102.5, got %', v_balance;
  END IF;

  SELECT d.id, l.id INTO v_deposit_id, v_ledger_id
    FROM public.deposits d
    JOIN public.ledger_entries l ON l.reference_id = d.id::text
   WHERE d.tx_hash = v_tx1 AND l.type = 'deposit';
  IF v_deposit_id IS NULL OR v_ledger_id IS NULL THEN
    RAISE EXCEPTION 'ASSERT: canonical deposit/ledger row missing';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.onchain_deposits
     WHERE id = v_id
       AND (status <> 'CONFIRMED' OR confirmation_worker_id IS NOT NULL
         OR confirmation_lease_expires_at IS NOT NULL
         OR block_number <> 1200 OR block_hash <> v_block_hash)
  ) THEN
    RAISE EXCEPTION 'ASSERT: on-chain confirmation, block identity, or lease release incorrect';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.deposits
     WHERE id = v_deposit_id AND (status <> 'CONFIRMED'
       OR block_number <> 1200 OR block_hash <> v_block_hash)
  ) THEN
    RAISE EXCEPTION 'ASSERT: canonical deposit block identity not persisted';
  END IF;

  IF (SELECT count(*) FROM public.ledger_entries
       WHERE reference_id = v_deposit_id::text AND type = 'deposit') <> 1 THEN
    RAISE EXCEPTION 'ASSERT: exactly one deposit ledger row required';
  END IF;

  IF (SELECT metadata->>'block_hash' FROM public.ledger_entries WHERE id = v_ledger_id)
       IS DISTINCT FROM v_block_hash THEN
    RAISE EXCEPTION 'ASSERT: ledger block identity metadata missing';
  END IF;

  -- Case B: a wrong amount must fail before invoking canonical credit.
  INSERT INTO public.deposits(user_id, chain, token_symbol, tx_hash, amount,
    to_address, status, asset, output_index)
  VALUES (v_user, 'ETH', 'ETH', v_tx2, 1.0, v_address, 'PENDING', 'ETH', 0);
  INSERT INTO public.onchain_deposits(user_id, tx_hash, network, address, amount,
    asset_symbol, confirmations, required_confirmations, status, to_address,
    asset, asset_code, network_code, output_index)
  VALUES (v_user, v_tx2, 'ETH', v_address, 1.0, 'ETH', 0, 12, 'PENDING',
    v_address, 'ETH', 'ETH', 'ETH', 0);

  SELECT id INTO v_id
    FROM public.claim_pending_deposit_confirmations('step82-worker-mismatch', 10, 300)
   WHERE tx_hash = v_tx2;
  v_failed := FALSE;
  BEGIN
    PERFORM public.process_deposit_atomic_with_lease(
      v_id, 'step82-worker-mismatch', v_address, 'ETH', 'ETH', 1.1, v_tx2, 0,
      1201, v_from, NULL, 12, 'step82-fixture', v_block_hash
    );
  EXCEPTION WHEN check_violation THEN v_failed := TRUE;
  END;
  IF NOT v_failed THEN RAISE EXCEPTION 'ASSERT: mismatched amount was not rejected'; END IF;
  SELECT balance INTO v_balance FROM public.wallet_assets
   WHERE user_id = v_user AND asset_symbol = 'ETH';
  IF v_balance IS DISTINCT FROM 102.5 THEN
    RAISE EXCEPTION 'ASSERT: mismatched payload changed wallet balance';
  END IF;
  IF (SELECT status FROM public.deposits WHERE tx_hash = v_tx2) <> 'PENDING' THEN
    RAISE EXCEPTION 'ASSERT: mismatched payload changed deposit status';
  END IF;

  -- Case C: an expired lease must fail closed.
  INSERT INTO public.deposits(user_id, chain, token_symbol, tx_hash, amount,
    to_address, status, asset, output_index)
  VALUES (v_user, 'ETH', 'ETH', v_tx3, 0.5, v_address, 'PENDING', 'ETH', 0);
  INSERT INTO public.onchain_deposits(user_id, tx_hash, network, address, amount,
    asset_symbol, confirmations, required_confirmations, status, to_address,
    asset, asset_code, network_code, output_index)
  VALUES (v_user, v_tx3, 'ETH', v_address, 0.5, 'ETH', 0, 12, 'PENDING',
    v_address, 'ETH', 'ETH', 'ETH', 0);

  SELECT id INTO v_id
    FROM public.claim_pending_deposit_confirmations('step82-worker-expired', 10, 300)
   WHERE tx_hash = v_tx3;
  UPDATE public.onchain_deposits
     SET confirmation_lease_expires_at = clock_timestamp() - interval '1 second'
   WHERE id = v_id;
  v_failed := FALSE;
  BEGIN
    PERFORM public.process_deposit_atomic_with_lease(
      v_id, 'step82-worker-expired', v_address, 'ETH', 'ETH', 0.5, v_tx3, 0,
      1202, v_from, NULL, 12, 'step82-fixture', v_block_hash
    );
  EXCEPTION WHEN insufficient_privilege THEN v_failed := TRUE;
  END;
  IF NOT v_failed THEN RAISE EXCEPTION 'ASSERT: expired lease was not rejected'; END IF;
  SELECT balance INTO v_balance FROM public.wallet_assets
   WHERE user_id = v_user AND asset_symbol = 'ETH';
  IF v_balance IS DISTINCT FROM 102.5 THEN
    RAISE EXCEPTION 'ASSERT: expired lease changed wallet balance';
  END IF;

  -- Case D: a block identity conflict after the canonical RPC must roll back
  -- the attempted credit and preserve the pending lease for a corrected retry.
  INSERT INTO public.deposits(user_id, chain, token_symbol, tx_hash, amount,
    to_address, status, block_number, asset, output_index, block_hash)
  VALUES (v_user, 'ETH', 'ETH', '0x' || repeat('4', 64), 1.25, v_address,
    'PENDING', 77, 'ETH', 0, v_conflict_hash);
  INSERT INTO public.onchain_deposits(user_id, tx_hash, network, address, amount,
    asset_symbol, confirmations, required_confirmations, status, to_address,
    asset, asset_code, network_code, output_index, block_number, block_hash)
  VALUES (v_user, '0x' || repeat('4', 64), 'ETH', v_address, 1.25, 'ETH', 0, 12,
    'PENDING', v_address, 'ETH', 'ETH', 'ETH', 0, 77, v_conflict_hash)
  RETURNING id INTO v_id;

  SELECT id INTO v_id
    FROM public.claim_pending_deposit_confirmations('step82-worker-conflict', 10, 300)
   WHERE tx_hash = '0x' || repeat('4', 64);

  v_failed := FALSE;
  BEGIN
    PERFORM public.process_deposit_atomic_with_lease(
      v_id, 'step82-worker-conflict', v_address, 'ETH', 'ETH', 1.25,
      '0x' || repeat('4', 64), 0, 88, v_from, NULL, 12,
      'step82-fixture', v_new_hash
    );
  EXCEPTION WHEN check_violation THEN v_failed := TRUE;
  END;
  IF NOT v_failed THEN RAISE EXCEPTION 'ASSERT: conflicting block identity was not rejected'; END IF;

  SELECT balance INTO v_balance FROM public.wallet_assets
   WHERE user_id = v_user AND asset_symbol = 'ETH';
  IF v_balance IS DISTINCT FROM 102.5 THEN
    RAISE EXCEPTION 'ASSERT: block conflict did not roll back canonical wallet credit';
  END IF;
  IF (SELECT status FROM public.deposits WHERE tx_hash = '0x' || repeat('4', 64)) <> 'PENDING'
     OR (SELECT status FROM public.onchain_deposits WHERE id = v_id) <> 'PENDING'
     OR (SELECT confirmation_worker_id FROM public.onchain_deposits WHERE id = v_id)
          IS DISTINCT FROM 'step82-worker-conflict' THEN
    RAISE EXCEPTION 'ASSERT: block conflict did not roll back deposit state and retain lease';
  END IF;

  -- Corrected retry with the previously persisted block identity succeeds.
  v_result := public.process_deposit_atomic_with_lease(
    v_id, 'step82-worker-conflict', v_address, 'ETH', 'ETH', 1.25,
    '0x' || repeat('4', 64), 0, 77, v_from, NULL, 12,
    'step82-fixture', v_conflict_hash
  );
  IF v_result->>'status' IS DISTINCT FROM 'CONFIRMED'
     OR v_result->>'credited' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'ASSERT: corrected retry failed: %', v_result;
  END IF;

  SELECT balance INTO v_balance FROM public.wallet_assets
   WHERE user_id = v_user AND asset_symbol = 'ETH';
  IF v_balance IS DISTINCT FROM 103.75 THEN
    RAISE EXCEPTION 'ASSERT: corrected retry balance expected 103.75, got %', v_balance;
  END IF;

  IF has_function_privilege('anon',
       'public.process_deposit_atomic_with_lease(uuid,text,text,text,text,numeric,text,integer,bigint,text,text,integer,text,text)',
       'EXECUTE')
     OR has_function_privilege('authenticated',
       'public.process_deposit_atomic_with_lease(uuid,text,text,text,text,numeric,text,integer,bigint,text,text,integer,text,text)',
       'EXECUTE') THEN
    RAISE EXCEPTION 'ASSERT: untrusted roles can execute leased credit wrapper';
  END IF;
END;
$step82$;

SELECT 'STEP82_RUNTIME_ASSERTIONS_PASS' AS result,
       (SELECT balance FROM public.wallet_assets
         WHERE user_id = '00000000-0000-0000-0000-000000000082'
           AND asset_symbol = 'ETH') AS final_balance,
       (SELECT count(*) FROM public.ledger_entries
         WHERE user_id = '00000000-0000-0000-0000-000000000082'
           AND type = 'deposit') AS ledger_rows,
       (SELECT count(*) FROM public.onchain_deposits
         WHERE user_id = '00000000-0000-0000-0000-000000000082'
           AND status = 'CONFIRMED'
           AND confirmation_worker_id IS NULL
           AND confirmation_lease_expires_at IS NULL) AS confirmed_rows;
SET request.jwt.claim.role = 'service_role';

DO $step82_acl$
DECLARE
  v_id UUID;
  v_result JSONB;
  v_failed BOOLEAN := FALSE;
  v_balance NUMERIC;
  v_tx TEXT := '0x' || repeat('2', 64);
  v_user UUID := '00000000-0000-0000-0000-000000000082';
  v_address TEXT := '0x1111111111111111111111111111111111111111';
  v_from TEXT := '0x2222222222222222222222222222222222222222';
  v_block TEXT := '0x' || repeat('b', 64);
BEGIN
  SELECT id INTO v_id FROM public.onchain_deposits WHERE tx_hash = v_tx;
  IF v_id IS NULL THEN RAISE EXCEPTION 'ASSERT: mismatch fixture missing'; END IF;

  BEGIN
    PERFORM public.process_deposit_atomic_with_lease(
      v_id, 'wrong-owner-token', v_address, 'ETH', 'ETH', 1.0, v_tx, 0,
      1201, v_from, NULL, 12, 'step82-fixture', v_block
    );
  EXCEPTION WHEN insufficient_privilege THEN v_failed := TRUE;
  END;
  IF NOT v_failed THEN RAISE EXCEPTION 'ASSERT: wrong lease owner token was accepted'; END IF;

  SELECT balance INTO v_balance FROM public.wallet_assets
   WHERE user_id = v_user AND asset_symbol = 'ETH';
  IF v_balance IS DISTINCT FROM 103.75 THEN
    RAISE EXCEPTION 'ASSERT: wrong token changed wallet balance: %', v_balance;
  END IF;
  IF (SELECT confirmation_worker_id FROM public.onchain_deposits WHERE id = v_id)
       IS DISTINCT FROM 'step82-worker-mismatch' THEN
    RAISE EXCEPTION 'ASSERT: wrong token changed lease owner';
  END IF;

  -- The service role must not call the canonical financial RPC directly.
  IF has_function_privilege('service_role',
       'public.process_deposit_atomic(text,text,text,numeric,text,integer,bigint,text,text,integer,text)',
       'EXECUTE')
     OR has_function_privilege('anon',
       'public.process_deposit_atomic(text,text,text,numeric,text,integer,bigint,text,text,integer,text)',
       'EXECUTE')
     OR has_function_privilege('authenticated',
       'public.process_deposit_atomic(text,text,text,numeric,text,integer,bigint,text,text,integer,text)',
       'EXECUTE')
     OR NOT has_function_privilege('postgres',
       'public.process_deposit_atomic(text,text,text,numeric,text,integer,bigint,text,text,integer,text)',
       'EXECUTE') THEN
    RAISE EXCEPTION 'ASSERT: direct canonical credit RPC ACL is not restricted to postgres';
  END IF;

  IF NOT has_function_privilege('service_role',
       'public.process_deposit_atomic_with_lease(uuid,text,text,text,text,numeric,text,integer,bigint,text,text,integer,text,text)',
       'EXECUTE')
     OR has_function_privilege('anon',
       'public.process_deposit_atomic_with_lease(uuid,text,text,text,text,numeric,text,integer,bigint,text,text,integer,text,text)',
       'EXECUTE')
     OR has_function_privilege('authenticated',
       'public.process_deposit_atomic_with_lease(uuid,text,text,text,text,numeric,text,integer,bigint,text,text,integer,text,text)',
       'EXECUTE') THEN
    RAISE EXCEPTION 'ASSERT: lease wrapper ACL is not service-role-only';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc p
    WHERE p.oid = 'public.process_deposit_atomic_with_lease(uuid,text,text,text,text,numeric,text,integer,bigint,text,text,integer,text,text)'::regprocedure
      AND p.prosecdef IS TRUE
      AND pg_catalog.pg_get_userbyid(p.proowner) = 'postgres'
      AND p.proconfig @> ARRAY['search_path=""']::TEXT[]
  ) THEN
    RAISE EXCEPTION 'ASSERT: lease wrapper must be postgres-owned SECURITY DEFINER with empty search_path';
  END IF;

  -- Valid owner retry after a rejected token must still be able to complete.
  v_result := public.process_deposit_atomic_with_lease(
    v_id, 'step82-worker-mismatch', v_address, 'ETH', 'ETH', 1.0, v_tx, 0,
    1201, v_from, NULL, 12, 'step82-fixture', v_block
  );
  IF v_result->>'status' IS DISTINCT FROM 'CONFIRMED'
     OR v_result->>'credited' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'ASSERT: valid owner retry failed: %', v_result;
  END IF;

  SELECT balance INTO v_balance FROM public.wallet_assets
   WHERE user_id = v_user AND asset_symbol = 'ETH';
  IF v_balance IS DISTINCT FROM 104.75 THEN
    RAISE EXCEPTION 'ASSERT: valid owner retry balance expected 104.75, got %', v_balance;
  END IF;
END;
$step82_acl$;

SELECT 'STEP82_ACL_AND_WRONG_TOKEN_PASS' AS result,
       (SELECT balance FROM public.wallet_assets
         WHERE user_id = '00000000-0000-0000-0000-000000000082'
           AND asset_symbol = 'ETH') AS final_balance,
       (SELECT count(*) FROM public.ledger_entries
         WHERE user_id = '00000000-0000-0000-0000-000000000082'
           AND type = 'deposit') AS ledger_rows;
