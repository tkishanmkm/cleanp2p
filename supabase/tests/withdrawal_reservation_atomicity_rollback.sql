-- Rollback-only production-schema integration test for atomic withdrawal reservation.
-- Run only as the database owner on an otherwise empty production fixture.
-- The two provisioning triggers are disabled transaction-locally so no global
-- wallet index sequence is consumed and no external provisioning HTTP request is queued.
BEGIN;

SET LOCAL request.jwt.claim.role = 'service_role';

ALTER TABLE auth.users DISABLE TRIGGER on_auth_user_created;
ALTER TABLE public.profiles DISABLE TRIGGER trg_provision_user_wallets;
ALTER TABLE public.profiles DISABLE TRIGGER trg_generate_user_id;

DO $withdrawal_reservation_test$
DECLARE
  v_user_id uuid := 'f271d99a-4b0e-4bce-8f16-91a2005f5401'::uuid;
  v_wallet_index integer := 2000000000;
  v_key text := 'step54-test-reservation-001';
  v_result jsonb;
  v_replay jsonb;
  v_conflict_seen boolean := false;
  v_insufficient_seen boolean := false;
  v_withdrawal_id uuid;
  v_balance numeric;
  v_in_withdrawal numeric;
  v_locked numeric;
  v_reserved numeric;
  v_withdrawal_count integer;
  v_onchain_count integer;
  v_ledger_count integer;
  v_idempotency_count integer;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Rollback test JWT role was not set to service_role';
  END IF;

  IF EXISTS (SELECT 1 FROM auth.users WHERE id = v_user_id)
     OR EXISTS (SELECT 1 FROM public.profiles WHERE wallet_index = v_wallet_index) THEN
    RAISE EXCEPTION 'Rollback test fixture identity already exists';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.assets WHERE code = 'USDT' AND is_enabled = TRUE) THEN
    RAISE EXCEPTION 'Enabled USDT asset row is unavailable';
  END IF;

  INSERT INTO auth.users (id) VALUES (v_user_id);

  INSERT INTO public.profiles (
    id, wallet_index, username, status, account_status, kyc_status,
    is_banned, is_on_hold, is_suspended, is_restricted,
    is_withdrawal_locked, withdrawals_disabled, is_kyc_locked,
    is_emergency_frozen, is_minor_restricted, password_changed_at
  ) VALUES (
    v_user_id, v_wallet_index, 'step54rollbacktest', 'active', 'ACTIVE', 'approved',
    FALSE, FALSE, FALSE, FALSE,
    FALSE, FALSE, FALSE,
    FALSE, FALSE, NULL
  );

  INSERT INTO public.wallet_assets (user_id, asset_symbol, balance, in_escrow, in_withdrawal)
  VALUES (v_user_id, 'USDT', 100.00, 0, 0);

  -- The kill switches are changed only inside this rollback-only transaction.
  UPDATE public.platform_settings
  SET withdrawals_enabled = TRUE,
      global_kill_switch_active = FALSE
  WHERE id = 1;

  UPDATE public.system_settings
  SET value = 'false'::jsonb
  WHERE key = 'prevent_withdrawals';

  IF (SELECT count(*) FROM public.system_settings WHERE key = 'prevent_withdrawals') <> 1 THEN
    RAISE EXCEPTION 'Expected one prevent_withdrawals control row';
  END IF;

  v_result := public.request_withdrawal_idempotent(
    v_user_id,
    'ERC20',
    '0x0000000000000000000000000000000000000001',
    10.00,
    1.25,
    'USDT',
    10.00,
    v_key
  );

  IF v_result->>'success' IS DISTINCT FROM 'true'
     OR v_result->>'status' IS DISTINCT FROM 'QUEUED'
     OR v_result->>'idempotent_replay' IS DISTINCT FROM 'false' THEN
    RAISE EXCEPTION 'Atomic reservation returned an unexpected receipt: %', v_result;
  END IF;

  v_withdrawal_id := (v_result->>'withdrawal_id')::uuid;
  IF v_withdrawal_id IS NULL THEN
    RAISE EXCEPTION 'Atomic reservation returned no withdrawal ID';
  END IF;

  SELECT balance, in_withdrawal, locked_balance, reserved_balance
  INTO v_balance, v_in_withdrawal, v_locked, v_reserved
  FROM public.wallet_assets
  WHERE user_id = v_user_id AND asset_symbol = 'USDT';

  IF v_balance <> 88.75 OR v_in_withdrawal <> 11.25
     OR v_locked <> 11.25 OR v_reserved <> 11.25 THEN
    RAISE EXCEPTION 'Wallet reservation buckets mismatch: balance %, in_withdrawal %, locked %, reserved %',
      v_balance, v_in_withdrawal, v_locked, v_reserved;
  END IF;

  SELECT count(*) INTO v_withdrawal_count
  FROM public.withdrawals
  WHERE id = v_withdrawal_id AND user_id = v_user_id
    AND status = 'QUEUED' AND amount = 10.00 AND fee = 1.25
    AND total_deducted = 11.25;

  SELECT count(*) INTO v_onchain_count
  FROM public.onchain_withdrawals
  WHERE id = v_withdrawal_id AND user_id = v_user_id
    AND status = 'PENDING' AND amount = 10.00 AND fee = 1.25
    AND idempotency_key = v_user_id::text || ':' || v_key;

  SELECT count(*) INTO v_ledger_count
  FROM public.ledger_entries
  WHERE user_id = v_user_id AND reference_id = v_withdrawal_id::text
    AND type = 'withdrawal_pending' AND amount = 11.25
    AND idempotency_key = 'wreserve_' || v_withdrawal_id::text;

  SELECT count(*) INTO v_idempotency_count
  FROM public.financial_idempotency_keys
  WHERE user_id = v_user_id AND idempotency_key = v_key
    AND action_type = 'withdrawal_request' AND status = 'COMPLETED';

  IF v_withdrawal_count <> 1 OR v_onchain_count <> 1
     OR v_ledger_count <> 1 OR v_idempotency_count <> 1 THEN
    RAISE EXCEPTION 'Atomic paired-record contract mismatch: withdrawals %, onchain %, ledger %, idempotency %',
      v_withdrawal_count, v_onchain_count, v_ledger_count, v_idempotency_count;
  END IF;

  -- Same key and same request returns the original receipt without a second debit.
  v_replay := public.request_withdrawal_idempotent(
    v_user_id,
    'ERC20',
    '0x0000000000000000000000000000000000000001',
    10.00,
    1.25,
    'USDT',
    10.00,
    v_key
  );

  IF v_replay->>'withdrawal_id' IS DISTINCT FROM v_withdrawal_id::text
     OR v_replay->>'idempotent_replay' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'Identical withdrawal retry did not return the original receipt: %', v_replay;
  END IF;

  -- Same key with changed material payload must be rejected.
  BEGIN
    PERFORM public.request_withdrawal_idempotent(
      v_user_id,
      'ERC20',
      '0x0000000000000000000000000000000000000001',
      10.50,
      1.25,
      'USDT',
      10.50,
      v_key
    );
  EXCEPTION WHEN unique_violation THEN
    v_conflict_seen := TRUE;
  END;

  IF NOT v_conflict_seen THEN
    RAISE EXCEPTION 'Changed payload reused an existing withdrawal idempotency key';
  END IF;

  -- An insufficient-balance attempt must roll back its idempotency row as well.
  BEGIN
    PERFORM public.request_withdrawal_idempotent(
      v_user_id,
      'ERC20',
      '0x0000000000000000000000000000000000000001',
      200.00,
      1.25,
      'USDT',
      200.00,
      'step54-test-insufficient-002'
    );
  EXCEPTION WHEN SQLSTATE '22023' THEN
    v_insufficient_seen := TRUE;
  END;

  IF NOT v_insufficient_seen THEN
    RAISE EXCEPTION 'Insufficient funds were not rejected by atomic reservation';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.financial_idempotency_keys
    WHERE user_id = v_user_id AND idempotency_key = 'step54-test-insufficient-002'
  ) THEN
    RAISE EXCEPTION 'Failed reservation left a partial idempotency record';
  END IF;

  SELECT balance, in_withdrawal
  INTO v_balance, v_in_withdrawal
  FROM public.wallet_assets
  WHERE user_id = v_user_id AND asset_symbol = 'USDT';

  IF v_balance <> 88.75 OR v_in_withdrawal <> 11.25 THEN
    RAISE EXCEPTION 'Failed retry changed wallet balances: balance %, reserved %', v_balance, v_in_withdrawal;
  END IF;

  RAISE NOTICE 'PASS: one atomic reservation; exact balance/in_withdrawal movement; paired withdrawal rows; one pending ledger row; idempotent replay; changed-payload rejection; failed attempt rolled back.';
END
$withdrawal_reservation_test$;

ALTER TABLE public.profiles ENABLE TRIGGER trg_generate_user_id;
ALTER TABLE public.profiles ENABLE TRIGGER trg_provision_user_wallets;
ALTER TABLE auth.users ENABLE TRIGGER on_auth_user_created;

ROLLBACK;

-- These counts must all return zero after the rollback above.
SELECT jsonb_build_object(
  'auth_user', (SELECT count(*) FROM auth.users WHERE id = 'f271d99a-4b0e-4bce-8f16-91a2005f5401'::uuid),
  'profile', (SELECT count(*) FROM public.profiles WHERE id = 'f271d99a-4b0e-4bce-8f16-91a2005f5401'::uuid),
  'wallet_asset', (SELECT count(*) FROM public.wallet_assets WHERE user_id = 'f271d99a-4b0e-4bce-8f16-91a2005f5401'::uuid),
  'withdrawals', (SELECT count(*) FROM public.withdrawals WHERE user_id = 'f271d99a-4b0e-4bce-8f16-91a2005f5401'::uuid),
  'onchain_withdrawals', (SELECT count(*) FROM public.onchain_withdrawals WHERE user_id = 'f271d99a-4b0e-4bce-8f16-91a2005f5401'::uuid),
  'ledger_entries', (SELECT count(*) FROM public.ledger_entries WHERE user_id = 'f271d99a-4b0e-4bce-8f16-91a2005f5401'::uuid),
  'idempotency_keys', (SELECT count(*) FROM public.financial_idempotency_keys WHERE user_id = 'f271d99a-4b0e-4bce-8f16-91a2005f5401'::uuid),
  'platform_withdrawals_enabled', (SELECT withdrawals_enabled FROM public.platform_settings WHERE id=1),
  'global_kill_switch_active', (SELECT global_kill_switch_active FROM public.platform_settings WHERE id=1),
  'prevent_withdrawals', (SELECT value FROM public.system_settings WHERE key='prevent_withdrawals')
) AS rollback_verification;
