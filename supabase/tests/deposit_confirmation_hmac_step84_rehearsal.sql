-- Step 84 HMAC verifier runtime rehearsal. Disposable local PostgreSQL only.
SET request.jwt.claim.role = 'service_role';

DO $step84$
DECLARE
  v_now TEXT := EXTRACT(epoch FROM clock_timestamp())::BIGINT::TEXT;
  v_future TEXT := (EXTRACT(epoch FROM clock_timestamp())::BIGINT + 121)::TEXT;
  v_expired TEXT := (EXTRACT(epoch FROM clock_timestamp())::BIGINT - 121)::TEXT;
  v_id UUID := '00000000-0000-0000-0000-000000000841';
  v_wrong_id UUID := '00000000-0000-0000-0000-000000000842';
  v_key TEXT := 'step83-local-fixture-key-32-bytes-minimum';
  v_message TEXT;
  v_sig TEXT;
  v_bad_sig TEXT;
  v_result BOOLEAN;
BEGIN
  v_message := v_now || '.' || v_id::TEXT || '.deposit_confirmation';
  v_sig := encode(extensions.hmac(convert_to(v_message, 'UTF8'), convert_to(v_key, 'UTF8'), 'sha256'), 'hex');

  v_result := public.verify_deposit_confirmation_worker_signature(v_now, v_id, 'deposit_confirmation', v_sig);
  IF v_result IS DISTINCT FROM TRUE THEN RAISE EXCEPTION 'ASSERT: valid signature rejected'; END IF;

  -- Same signed request ID is one-time only, including exact byte-for-byte replay.
  v_result := public.verify_deposit_confirmation_worker_signature(v_now, v_id, 'deposit_confirmation', v_sig);
  IF v_result IS DISTINCT FROM FALSE THEN RAISE EXCEPTION 'ASSERT: duplicate request ID replay accepted'; END IF;

  v_message := v_now || '.' || v_wrong_id::TEXT || '.deposit_confirmation';
  v_bad_sig := encode(extensions.hmac(convert_to(v_message, 'UTF8'), convert_to('wrong-key', 'UTF8'), 'sha256'), 'hex');
  v_result := public.verify_deposit_confirmation_worker_signature(v_now, v_wrong_id, 'deposit_confirmation', v_bad_sig);
  IF v_result IS DISTINCT FROM FALSE THEN RAISE EXCEPTION 'ASSERT: invalid HMAC accepted'; END IF;

  v_message := v_now || '.' || v_wrong_id::TEXT || '.wrong_task';
  v_sig := encode(extensions.hmac(convert_to(v_message, 'UTF8'), convert_to(v_key, 'UTF8'), 'sha256'), 'hex');
  v_result := public.verify_deposit_confirmation_worker_signature(v_now, v_wrong_id, 'wrong_task', v_sig);
  IF v_result IS DISTINCT FROM FALSE THEN RAISE EXCEPTION 'ASSERT: wrong task accepted'; END IF;

  v_message := v_future || '.' || v_wrong_id::TEXT || '.deposit_confirmation';
  v_sig := encode(extensions.hmac(convert_to(v_message, 'UTF8'), convert_to(v_key, 'UTF8'), 'sha256'), 'hex');
  v_result := public.verify_deposit_confirmation_worker_signature(v_future, v_wrong_id, 'deposit_confirmation', v_sig);
  IF v_result IS DISTINCT FROM FALSE THEN RAISE EXCEPTION 'ASSERT: future timestamp accepted'; END IF;

  v_message := v_expired || '.' || v_wrong_id::TEXT || '.deposit_confirmation';
  v_sig := encode(extensions.hmac(convert_to(v_message, 'UTF8'), convert_to(v_key, 'UTF8'), 'sha256'), 'hex');
  v_result := public.verify_deposit_confirmation_worker_signature(v_expired, v_wrong_id, 'deposit_confirmation', v_sig);
  IF v_result IS DISTINCT FROM FALSE THEN RAISE EXCEPTION 'ASSERT: expired timestamp accepted'; END IF;

  -- Refuse a Vault secret whose digest does not match the private auth record.
  UPDATE internal.deposit_confirmation_worker_auth
     SET token_hash = extensions.digest(convert_to('different-key','UTF8'),'sha256');
  v_message := v_now || '.00000000-0000-0000-0000-000000000843.deposit_confirmation';
  v_sig := encode(extensions.hmac(convert_to(v_message, 'UTF8'), convert_to(v_key, 'UTF8'), 'sha256'), 'hex');
  v_result := public.verify_deposit_confirmation_worker_signature(v_now, '00000000-0000-0000-0000-000000000843', 'deposit_confirmation', v_sig);
  IF v_result IS DISTINCT FROM FALSE THEN RAISE EXCEPTION 'ASSERT: Vault/hash mismatch accepted'; END IF;
  UPDATE internal.deposit_confirmation_worker_auth
     SET token_hash = extensions.digest(convert_to(v_key,'UTF8'),'sha256');

  -- Disabled credential records fail closed.
  UPDATE internal.deposit_confirmation_worker_auth SET is_active = false;
  v_message := v_now || '.00000000-0000-0000-0000-000000000844.deposit_confirmation';
  v_sig := encode(extensions.hmac(convert_to(v_message, 'UTF8'), convert_to(v_key, 'UTF8'), 'sha256'), 'hex');
  v_result := public.verify_deposit_confirmation_worker_signature(v_now, '00000000-0000-0000-0000-000000000844', 'deposit_confirmation', v_sig);
  IF v_result IS DISTINCT FROM FALSE THEN RAISE EXCEPTION 'ASSERT: inactive credential accepted'; END IF;
  UPDATE internal.deposit_confirmation_worker_auth SET is_active = true;

  -- Wrong role is an authorization error even with a valid signature.
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  BEGIN
    PERFORM public.verify_deposit_confirmation_worker_signature(v_now, v_wrong_id, 'deposit_confirmation', v_sig);
    RAISE EXCEPTION 'ASSERT: authenticated role was allowed';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);

  IF NOT has_function_privilege('service_role', 'public.verify_deposit_confirmation_worker_signature(text,uuid,text,text)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.verify_deposit_confirmation_worker_signature(text,uuid,text,text)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.verify_deposit_confirmation_worker_signature(text,uuid,text,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'ASSERT: verifier execute grants are not service-role-only';
  END IF;

  IF (SELECT count(*) FROM internal.deposit_confirmation_worker_requests) <> 1 THEN
    RAISE EXCEPTION 'ASSERT: invalid requests created replay ledger rows';
  END IF;
END;
$step84$;

SELECT 'STEP84_HMAC_VALID_REPLAY_EXPIRY_AUTHZ_PASS' AS result,
       (SELECT count(*) FROM internal.deposit_confirmation_worker_requests) AS accepted_request_ids;
