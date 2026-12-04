-- Step 83 disposable timeout/release/reclaim/retry rehearsal.
-- Run only in a fresh local PostgreSQL fixture database. Never production/staging.
SET request.jwt.claim.role = 'service_role';

DO $step83$
DECLARE
  v_user UUID := '00000000-0000-0000-0000-000000000083';
  v_address TEXT := '0x3333333333333333333333333333333333333333';
  v_from TEXT := '0x4444444444444444444444444444444444444444';
  v_tx TEXT := '0x' || repeat('8', 64);
  v_block_hash TEXT := '0x' || repeat('a', 64);
  v_id UUID;
  v_released BOOLEAN;
  v_result JSONB;
  v_balance NUMERIC;
BEGIN
  INSERT INTO public.user_deposit_addresses(user_id, network, address)
  VALUES (v_user, 'ethereum', v_address);
  INSERT INTO public.wallet_assets(user_id, asset_symbol, balance)
  VALUES (v_user, 'ETH', 50);
  INSERT INTO public.deposits(user_id, chain, token_symbol, tx_hash, amount,
    from_address, to_address, status, asset, output_index)
  VALUES (v_user, 'ETH', 'ETH', v_tx, 1.25, v_from, v_address,
    'PENDING', 'ETH', 0);
  INSERT INTO public.onchain_deposits(user_id, tx_hash, network, address,
    amount, asset_symbol, confirmations, required_confirmations, status,
    to_address, asset, asset_code, network_code, output_index)
  VALUES (v_user, v_tx, 'ETH', v_address, 1.25, 'ETH', 0, 12, 'PENDING',
    v_address, 'ETH', 'ETH', 'ETH', 0);

  -- First worker claims the row, then a simulated provider timeout returns no
  -- evidence. The worker must not call the financial RPC and must release lease.
  SELECT id INTO v_id
    FROM public.claim_pending_deposit_confirmations('step83-timeout-worker', 10, 300)
   WHERE tx_hash = v_tx;
  IF v_id IS NULL THEN RAISE EXCEPTION 'ASSERT: timeout worker failed to claim'; END IF;

  v_released := public.release_pending_deposit_confirmation_claim(
    v_id, 'step83-timeout-worker'
  );
  IF v_released IS DISTINCT FROM TRUE THEN
    RAISE EXCEPTION 'ASSERT: timeout worker could not release its own lease';
  END IF;

  SELECT balance INTO v_balance FROM public.wallet_assets
   WHERE user_id = v_user AND asset_symbol = 'ETH';
  IF v_balance IS DISTINCT FROM 50
     OR (SELECT status FROM public.deposits WHERE tx_hash = v_tx) <> 'PENDING'
     OR (SELECT status FROM public.onchain_deposits WHERE id = v_id) <> 'PENDING'
     OR (SELECT confirmation_worker_id FROM public.onchain_deposits WHERE id = v_id) IS NOT NULL
     OR (SELECT confirmation_lease_expires_at FROM public.onchain_deposits WHERE id = v_id) IS NOT NULL THEN
    RAISE EXCEPTION 'ASSERT: timeout path changed financial state or retained lease';
  END IF;

  -- Wrong owner cannot release a reclaimed lease.
  SELECT id INTO v_id
    FROM public.claim_pending_deposit_confirmations('step83-retry-worker', 10, 300)
   WHERE tx_hash = v_tx;
  IF v_id IS NULL THEN RAISE EXCEPTION 'ASSERT: retry worker could not reclaim released row'; END IF;
  v_released := public.release_pending_deposit_confirmation_claim(
    v_id, 'step83-wrong-owner'
  );
  IF v_released IS DISTINCT FROM FALSE THEN
    RAISE EXCEPTION 'ASSERT: wrong owner released retry lease';
  END IF;
  IF (SELECT confirmation_worker_id FROM public.onchain_deposits WHERE id = v_id)
       IS DISTINCT FROM 'step83-retry-worker' THEN
    RAISE EXCEPTION 'ASSERT: wrong owner changed lease ownership';
  END IF;

  -- Correct retry uses the exact lease owner and valid canonical evidence.
  v_result := public.process_deposit_atomic_with_lease(
    v_id, 'step83-retry-worker', v_address, 'ETH', 'ETH', 1.25, v_tx, 0,
    1300, v_from, NULL, 12, 'step83-disposable-fixture', v_block_hash
  );
  IF v_result->>'success' IS DISTINCT FROM 'true'
     OR v_result->>'status' IS DISTINCT FROM 'CONFIRMED'
     OR v_result->>'credited' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'ASSERT: corrected retry failed: %', v_result;
  END IF;

  SELECT balance INTO v_balance FROM public.wallet_assets
   WHERE user_id = v_user AND asset_symbol = 'ETH';
  IF v_balance IS DISTINCT FROM 51.25 THEN
    RAISE EXCEPTION 'ASSERT: retry should credit exactly once, got balance %', v_balance;
  END IF;
  IF (SELECT count(*) FROM public.ledger_entries
       WHERE user_id = v_user AND reference_id =
         (SELECT id::text FROM public.deposits WHERE tx_hash = v_tx)
         AND type = 'deposit') <> 1 THEN
    RAISE EXCEPTION 'ASSERT: retry must create exactly one ledger entry';
  END IF;
  IF (SELECT confirmation_worker_id FROM public.onchain_deposits WHERE id = v_id) IS NOT NULL
     OR (SELECT confirmation_lease_expires_at FROM public.onchain_deposits WHERE id = v_id) IS NOT NULL THEN
    RAISE EXCEPTION 'ASSERT: successful retry did not finalize lease';
  END IF;
END;
$step83$;

SELECT 'STEP83_TIMEOUT_RELEASE_RECLAIM_RETRY_PASS' AS result,
       (SELECT balance FROM public.wallet_assets
         WHERE user_id = '00000000-0000-0000-0000-000000000083'
           AND asset_symbol = 'ETH') AS final_balance,
       (SELECT count(*) FROM public.ledger_entries
         WHERE user_id = '00000000-0000-0000-0000-000000000083'
           AND type = 'deposit') AS ledger_rows;
