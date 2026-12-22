BEGIN;

-- Bind every durable withdrawal reservation to the newest, complete KYT record
-- and the exact signed policy artifact. Re-check it at the SIGNING/SIGNED boundary.
CREATE OR REPLACE FUNCTION public.lock_withdrawal_kyt_evidence()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.operation_type = 'withdrawal' THEN
      IF OLD.operation_id IS NOT NULL THEN
        PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('wayones:withdrawal-kyt:' || OLD.operation_id::text, 0));
      END IF;
      RAISE EXCEPTION 'WITHDRAWAL_KYT_EVIDENCE_IMMUTABLE' USING ERRCODE = 'P0001';
    END IF;
    RETURN OLD;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF OLD.operation_type = 'withdrawal' OR NEW.operation_type = 'withdrawal' THEN
      IF OLD.operation_id IS NOT NULL THEN
        PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('wayones:withdrawal-kyt:' || OLD.operation_id::text, 0));
      END IF;
      IF NEW.operation_id IS NOT NULL THEN
        PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('wayones:withdrawal-kyt:' || NEW.operation_id::text, 0));
      END IF;
      RAISE EXCEPTION 'WITHDRAWAL_KYT_EVIDENCE_IMMUTABLE' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.operation_type = 'withdrawal' THEN
    IF NEW.operation_id IS NULL OR NEW.direction <> 'withdrawal' THEN
      RAISE EXCEPTION 'WITHDRAWAL_KYT_OPERATION_ID_REQUIRED' USING ERRCODE = 'P0001';
    END IF;
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('wayones:withdrawal-kyt:' || NEW.operation_id::text, 0));
  END IF;
  RETURN NEW;
END;
$function$;

ALTER FUNCTION public.lock_withdrawal_kyt_evidence() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.lock_withdrawal_kyt_evidence() FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS trg_lock_withdrawal_kyt_evidence ON public.onchain_kyt_screenings;
CREATE TRIGGER trg_lock_withdrawal_kyt_evidence
  BEFORE INSERT OR UPDATE OR DELETE ON public.onchain_kyt_screenings
  FOR EACH ROW
  EXECUTE FUNCTION public.lock_withdrawal_kyt_evidence();
CREATE OR REPLACE FUNCTION public.guard_custody_signer_withdrawal_kyt_binding()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_kyt public.onchain_kyt_screenings%ROWTYPE;
  v_network text;
  v_kyt_network text;
  v_destination text;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW.request_id IS DISTINCT FROM OLD.request_id
       OR NEW.operation_id IS DISTINCT FROM OLD.operation_id
       OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key
       OR NEW.operation_type IS DISTINCT FROM OLD.operation_type
       OR NEW.user_id IS DISTINCT FROM OLD.user_id
       OR NEW.network_code IS DISTINCT FROM OLD.network_code
       OR NEW.asset_code IS DISTINCT FROM OLD.asset_code
       OR NEW.token_contract IS DISTINCT FROM OLD.token_contract
       OR NEW.source_address IS DISTINCT FROM OLD.source_address
       OR NEW.destination_address IS DISTINCT FROM OLD.destination_address
       OR NEW.amount_base_units IS DISTINCT FROM OLD.amount_base_units
       OR NEW.max_fee_base_units IS DISTINCT FROM OLD.max_fee_base_units
       OR NEW.intent_digest IS DISTINCT FROM OLD.intent_digest
       OR NEW.key_id IS DISTINCT FROM OLD.key_id
       OR NEW.signer_provider IS DISTINCT FROM OLD.signer_provider
       OR NEW.kyt_screening_id IS DISTINCT FROM OLD.kyt_screening_id
       OR NEW.expires_at IS DISTINCT FROM OLD.expires_at
       OR NEW.signing_session_id IS DISTINCT FROM OLD.signing_session_id
       OR NEW.threshold_required IS DISTINCT FROM OLD.threshold_required
       OR NEW.attestation_id IS DISTINCT FROM OLD.attestation_id
       OR NEW.attestor_key_id IS DISTINCT FROM OLD.attestor_key_id
       OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
      RAISE EXCEPTION 'CUSTODY_SIGNER_RESERVED_INTENT_IMMUTABLE'
        USING ERRCODE = 'P0001';
    END IF;
    IF NEW.status NOT IN ('SIGNING', 'SIGNED') THEN
      RETURN NEW;
    END IF;
  END IF;

  IF NEW.operation_type <> 'WITHDRAWAL' THEN
    RETURN NEW;
  END IF;

  IF NEW.user_id IS NULL
     OR NEW.operation_id IS NULL
     OR NEW.kyt_screening_id IS NULL
     OR NEW.expires_at IS NULL
     OR NEW.expires_at <= pg_catalog.clock_timestamp() THEN
    RAISE EXCEPTION 'CUSTODY_SIGNER_WITHDRAWAL_BINDING_ARGUMENTS_INVALID'
      USING ERRCODE = 'P0001';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('wayones:withdrawal-kyt:' || NEW.operation_id, 0));

  SELECT s.* INTO v_kyt
  FROM public.onchain_kyt_screenings s
  WHERE s.id = NEW.kyt_screening_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'CUSTODY_SIGNER_WITHDRAWAL_KYT_NOT_FOUND'
      USING ERRCODE = 'P0001';
  END IF;

  -- Any newer adverse or unavailable decision supersedes an older approval.
  IF EXISTS (
    SELECT 1
    FROM public.onchain_kyt_screenings newer
    WHERE newer.operation_type = 'withdrawal'
      AND newer.direction = 'withdrawal'
      AND newer.operation_id = v_kyt.operation_id
      AND newer.user_id = v_kyt.user_id
      AND (
        newer.evaluated_at > v_kyt.evaluated_at
        OR (newer.evaluated_at = v_kyt.evaluated_at AND newer.id > v_kyt.id)
      )
  ) THEN
    RAISE EXCEPTION 'CUSTODY_SIGNER_WITHDRAWAL_KYT_NOT_LATEST'
      USING ERRCODE = 'P0001';
  END IF;

  v_network := CASE pg_catalog.upper(pg_catalog.btrim(NEW.network_code))
    WHEN 'ETH' THEN 'ERC20'
    WHEN 'BSC' THEN 'BEP20'
    WHEN 'BNB' THEN 'BEP20'
    WHEN 'TRON' THEN 'TRC20'
    WHEN 'TRX' THEN 'TRC20'
    ELSE pg_catalog.upper(pg_catalog.btrim(NEW.network_code))
  END;
  v_kyt_network := CASE pg_catalog.upper(pg_catalog.btrim(v_kyt.network_code))
    WHEN 'ETH' THEN 'ERC20'
    WHEN 'BSC' THEN 'BEP20'
    WHEN 'BNB' THEN 'BEP20'
    WHEN 'TRON' THEN 'TRC20'
    WHEN 'TRX' THEN 'TRC20'
    ELSE pg_catalog.upper(pg_catalog.btrim(v_kyt.network_code))
  END;
  v_destination := pg_catalog.btrim(NEW.destination_address);

  -- The signed policy attestation must already be durably committed and describe
  -- this exact transaction and this exact KYT row, not merely a caller-supplied ID.
  IF NOT EXISTS (
    SELECT 1
    FROM public.custody_policy_attestations a
    WHERE a.attestation_id = NEW.attestation_id
      AND a.operation_id = NEW.operation_id
      AND a.operation_type = NEW.operation_type
      AND a.intent_digest = NEW.intent_digest
      AND a.attestor_key_id = NEW.attestor_key_id
      AND a.expires_at > pg_catalog.clock_timestamp()
      AND (a.payload->>'expiresAtIso')::timestamptz = a.expires_at
      AND a.payload->>'attestationId' = NEW.attestation_id
      AND a.payload->>'keyId' = NEW.key_id
      AND a.payload->>'operationId' = NEW.operation_id
      AND a.payload->>'operationType' = NEW.operation_type
      AND a.payload->>'initiatorUserId' = NEW.user_id::text
      AND pg_catalog.upper(a.payload->>'asset') = pg_catalog.upper(NEW.asset_code)
      AND CASE pg_catalog.upper(a.payload->>'networkCode')
        WHEN 'ETH' THEN 'ERC20'
        WHEN 'BSC' THEN 'BEP20'
        WHEN 'BNB' THEN 'BEP20'
        WHEN 'TRON' THEN 'TRC20'
        WHEN 'TRX' THEN 'TRC20'
        ELSE pg_catalog.upper(a.payload->>'networkCode')
      END = v_network
      AND pg_catalog.lower(COALESCE(a.payload->>'tokenContract', '')) = pg_catalog.lower(COALESCE(NEW.token_contract, ''))
      AND pg_catalog.lower(a.payload->>'sourceHotWalletAddress') = pg_catalog.lower(NEW.source_address)
      AND (
        (v_network IN ('ERC20', 'BEP20') AND pg_catalog.lower(a.payload->>'destinationAddress') = pg_catalog.lower(v_destination))
        OR (v_network NOT IN ('ERC20', 'BEP20') AND a.payload->>'destinationAddress' = v_destination)
      )
      AND a.payload->>'amountBaseUnits' = NEW.amount_base_units
      AND a.payload->>'maxFeeBaseUnits' = NEW.max_fee_base_units
      AND a.payload->>'intentDigest' = NEW.intent_digest
      AND a.payload->>'kytScreeningId' = v_kyt.id::text
      AND (a.payload->>'kytEvaluatedAtIso')::timestamptz = v_kyt.evaluated_at
      AND a.payload->>'policyVersion' = COALESCE(v_kyt.policy_version, 'stage7-v1')
      AND pg_catalog.lower(a.payload->>'kytProviderName') = pg_catalog.lower(v_kyt.provider_name)
      AND a.payload->>'kytDecision' = 'APPROVED'
      AND a.payload->>'kytOutcome' = 'APPROVED'
      AND a.payload->>'kytVerificationMode' = 'SERVER_DB_VERIFIED'
      AND pg_catalog.lower(a.payload->>'kytRawResponseSha256') = pg_catalog.lower(v_kyt.raw_response_sha256)
  ) THEN
    RAISE EXCEPTION 'CUSTODY_SIGNER_WITHDRAWAL_ATTESTATION_BINDING_INVALID'
      USING ERRCODE = 'P0001';
  END IF;

  IF v_kyt.operation_type <> 'withdrawal'
     OR v_kyt.direction <> 'withdrawal'
     OR v_kyt.operation_id::text IS DISTINCT FROM NEW.operation_id
     OR v_kyt.user_id IS DISTINCT FROM NEW.user_id
     OR v_kyt.decision <> 'APPROVED'
     OR v_kyt.canonical_outcome <> 'APPROVED'
     OR pg_catalog.lower(pg_catalog.btrim(v_kyt.provider_name)) <> 'publicaml'
     OR v_kyt_network <> v_network
     OR pg_catalog.upper(pg_catalog.btrim(v_kyt.asset_code)) <> pg_catalog.upper(pg_catalog.btrim(NEW.asset_code))
     OR pg_catalog.lower(pg_catalog.btrim(COALESCE(v_kyt.token_contract, ''))) <> pg_catalog.lower(pg_catalog.btrim(COALESCE(NEW.token_contract, '')))
     OR v_kyt.transaction_decision <> 'allow'
     OR NULLIF(pg_catalog.btrim(COALESCE(v_kyt.transaction_screening_reference, '')), '') IS NULL
     OR NULLIF(pg_catalog.btrim(COALESCE(v_kyt.transaction_focus_address, '')), '') IS NULL
     OR (v_network IN ('ERC20', 'BEP20') AND pg_catalog.lower(pg_catalog.btrim(v_kyt.transaction_focus_address)) <> pg_catalog.lower(v_destination))
     OR (v_network NOT IN ('ERC20', 'BEP20') AND pg_catalog.btrim(v_kyt.transaction_focus_address) <> v_destination)
     OR NOT EXISTS (
       SELECT 1
       FROM pg_catalog.unnest(COALESCE(v_kyt.counterparty_addresses, ARRAY[]::text[])) AS cp(addr)
       WHERE (v_network IN ('ERC20', 'BEP20') AND pg_catalog.lower(pg_catalog.btrim(cp.addr)) = pg_catalog.lower(v_destination))
          OR (v_network NOT IN ('ERC20', 'BEP20') AND pg_catalog.btrim(cp.addr) = v_destination)
     )
     OR pg_catalog.lower(pg_catalog.btrim(COALESCE(v_kyt.risk_path_status, ''))) <> 'complete'
     OR pg_catalog.cardinality(COALESCE(v_kyt.participant_addresses, ARRAY[]::text[])) = 0
     OR pg_catalog.cardinality(COALESCE(v_kyt.warnings, ARRAY[]::text[])) <> 0
     OR COALESCE(v_kyt.partial_evidence, true) IS NOT FALSE
     OR COALESCE(v_kyt.deprecated_endpoint_detected, true) IS NOT FALSE
     OR COALESCE(v_kyt.raw_response_sha256, '') !~ '^[0-9a-fA-F]{64}$'
     OR v_kyt.evaluated_at < pg_catalog.clock_timestamp() - interval '15 minutes'
     OR v_kyt.evaluated_at > pg_catalog.clock_timestamp() + interval '60 seconds'
     OR v_kyt.expires_at IS NULL
     OR v_kyt.expires_at <= pg_catalog.clock_timestamp() THEN
    RAISE EXCEPTION 'CUSTODY_SIGNER_WITHDRAWAL_KYT_EVIDENCE_INVALID'
      USING ERRCODE = 'P0001';
  END IF;

  RETURN NEW;
END;
$function$;

ALTER FUNCTION public.guard_custody_signer_withdrawal_kyt_binding() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.guard_custody_signer_withdrawal_kyt_binding() FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS trg_guard_custody_signer_withdrawal_kyt_binding ON public.custody_signer_operations;
CREATE TRIGGER trg_guard_custody_signer_withdrawal_kyt_binding
  BEFORE INSERT OR UPDATE ON public.custody_signer_operations
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_custody_signer_withdrawal_kyt_binding();

-- A durable signed replay is recovery, not permission to bypass a newer adverse
-- screening. Re-check the exact persisted KYT row before returning signed bytes.
CREATE OR REPLACE FUNCTION public.assert_custody_signer_replay_kyt_current(
  p_operation_row_id uuid
) RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_operation public.custody_signer_operations%ROWTYPE;
  v_kyt public.onchain_kyt_screenings%ROWTYPE;
  v_network text;
  v_kyt_network text;
  v_destination text;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role'
     AND pg_catalog.current_setting('role', true) IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'CUSTODY_SIGNER_REPLAY_KYT_SERVICE_ROLE_REQUIRED'
      USING ERRCODE = '42501';
  END IF;
  IF p_operation_row_id IS NULL THEN
    RAISE EXCEPTION 'CUSTODY_SIGNER_REPLAY_OPERATION_ID_REQUIRED'
      USING ERRCODE = '22023';
  END IF;

  SELECT o.* INTO v_operation
  FROM public.custody_signer_operations o
  WHERE o.id = p_operation_row_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'CUSTODY_SIGNER_REPLAY_OPERATION_NOT_FOUND'
      USING ERRCODE = 'P0001';
  END IF;
  IF v_operation.operation_type <> 'WITHDRAWAL' THEN
    RETURN true;
  END IF;
  IF v_operation.status NOT IN ('SIGNED', 'BROADCASTED', 'CONFIRMED') THEN
    RAISE EXCEPTION 'CUSTODY_SIGNER_REPLAY_STATUS_INVALID'
      USING ERRCODE = 'P0001';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('wayones:withdrawal-kyt:' || v_operation.operation_id, 0)
  );

  SELECT s.* INTO v_kyt
  FROM public.onchain_kyt_screenings s
  WHERE s.id = v_operation.kyt_screening_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'CUSTODY_SIGNER_REPLAY_KYT_NOT_FOUND'
      USING ERRCODE = 'P0001';
  END IF;

  v_network := CASE pg_catalog.upper(pg_catalog.btrim(v_operation.network_code))
    WHEN 'ETH' THEN 'ERC20'
    WHEN 'BSC' THEN 'BEP20'
    WHEN 'BNB' THEN 'BEP20'
    WHEN 'TRON' THEN 'TRC20'
    WHEN 'TRX' THEN 'TRC20'
    ELSE pg_catalog.upper(pg_catalog.btrim(v_operation.network_code))
  END;
  v_kyt_network := CASE pg_catalog.upper(pg_catalog.btrim(v_kyt.network_code))
    WHEN 'ETH' THEN 'ERC20'
    WHEN 'BSC' THEN 'BEP20'
    WHEN 'BNB' THEN 'BEP20'
    WHEN 'TRON' THEN 'TRC20'
    WHEN 'TRX' THEN 'TRC20'
    ELSE pg_catalog.upper(pg_catalog.btrim(v_kyt.network_code))
  END;
  v_destination := pg_catalog.btrim(v_operation.destination_address);

  IF NOT EXISTS (
    SELECT 1
    FROM public.custody_policy_attestations a
    WHERE a.attestation_id = v_operation.attestation_id
      AND a.operation_id = v_operation.operation_id
      AND a.operation_type = v_operation.operation_type
      AND a.intent_digest = v_operation.intent_digest
      AND a.attestor_key_id = v_operation.attestor_key_id
      AND a.expires_at > pg_catalog.clock_timestamp()
      AND (a.payload->>'expiresAtIso')::timestamptz = a.expires_at
      AND a.payload->>'attestationId' = v_operation.attestation_id
      AND a.payload->>'keyId' = v_operation.key_id
      AND a.payload->>'operationId' = v_operation.operation_id
      AND a.payload->>'operationType' = v_operation.operation_type
      AND a.payload->>'initiatorUserId' = v_operation.user_id::text
      AND pg_catalog.upper(a.payload->>'asset') = pg_catalog.upper(v_operation.asset_code)
      AND CASE pg_catalog.upper(a.payload->>'networkCode')
        WHEN 'ETH' THEN 'ERC20'
        WHEN 'BSC' THEN 'BEP20'
        WHEN 'BNB' THEN 'BEP20'
        WHEN 'TRON' THEN 'TRC20'
        WHEN 'TRX' THEN 'TRC20'
        ELSE pg_catalog.upper(a.payload->>'networkCode')
      END = v_network
      AND pg_catalog.lower(COALESCE(a.payload->>'tokenContract', '')) = pg_catalog.lower(COALESCE(v_operation.token_contract, ''))
      AND pg_catalog.lower(a.payload->>'sourceHotWalletAddress') = pg_catalog.lower(v_operation.source_address)
      AND (
        (v_network IN ('ERC20', 'BEP20') AND pg_catalog.lower(a.payload->>'destinationAddress') = pg_catalog.lower(v_destination))
        OR (v_network NOT IN ('ERC20', 'BEP20') AND a.payload->>'destinationAddress' = v_destination)
      )
      AND a.payload->>'amountBaseUnits' = v_operation.amount_base_units
      AND a.payload->>'maxFeeBaseUnits' = v_operation.max_fee_base_units
      AND a.payload->>'intentDigest' = v_operation.intent_digest
      AND a.payload->>'kytScreeningId' = v_kyt.id::text
      AND (a.payload->>'kytEvaluatedAtIso')::timestamptz = v_kyt.evaluated_at
      AND a.payload->>'policyVersion' = COALESCE(v_kyt.policy_version, 'stage7-v1')
      AND pg_catalog.lower(a.payload->>'kytProviderName') = pg_catalog.lower(v_kyt.provider_name)
      AND a.payload->>'kytDecision' = 'APPROVED'
      AND a.payload->>'kytOutcome' = 'APPROVED'
      AND a.payload->>'kytVerificationMode' = 'SERVER_DB_VERIFIED'
      AND pg_catalog.lower(a.payload->>'kytRawResponseSha256') = pg_catalog.lower(v_kyt.raw_response_sha256)
  ) THEN
    RAISE EXCEPTION 'CUSTODY_SIGNER_REPLAY_ATTESTATION_INVALID_OR_EXPIRED'
      USING ERRCODE = 'P0001';
  END IF;
  IF v_kyt.operation_type <> 'withdrawal'
     OR v_kyt.direction <> 'withdrawal'
     OR v_kyt.operation_id::text IS DISTINCT FROM v_operation.operation_id
     OR v_kyt.user_id IS DISTINCT FROM v_operation.user_id
     OR v_kyt.decision <> 'APPROVED'
     OR v_kyt.canonical_outcome <> 'APPROVED'
     OR pg_catalog.lower(pg_catalog.btrim(v_kyt.provider_name)) <> 'publicaml'
     OR v_kyt_network <> v_network
     OR pg_catalog.upper(pg_catalog.btrim(v_kyt.asset_code)) <> pg_catalog.upper(pg_catalog.btrim(v_operation.asset_code))
     OR pg_catalog.lower(pg_catalog.btrim(COALESCE(v_kyt.token_contract, ''))) <> pg_catalog.lower(pg_catalog.btrim(COALESCE(v_operation.token_contract, '')))
     OR v_kyt.transaction_decision <> 'allow'
     OR NULLIF(pg_catalog.btrim(COALESCE(v_kyt.transaction_screening_reference, '')), '') IS NULL
     OR NULLIF(pg_catalog.btrim(COALESCE(v_kyt.transaction_focus_address, '')), '') IS NULL
     OR (v_network IN ('ERC20', 'BEP20') AND pg_catalog.lower(pg_catalog.btrim(v_kyt.transaction_focus_address)) <> pg_catalog.lower(v_destination))
     OR (v_network NOT IN ('ERC20', 'BEP20') AND pg_catalog.btrim(v_kyt.transaction_focus_address) <> v_destination)
     OR NOT EXISTS (
       SELECT 1 FROM pg_catalog.unnest(COALESCE(v_kyt.counterparty_addresses, ARRAY[]::text[])) AS cp(addr)
       WHERE (v_network IN ('ERC20', 'BEP20') AND pg_catalog.lower(pg_catalog.btrim(cp.addr)) = pg_catalog.lower(v_destination))
          OR (v_network NOT IN ('ERC20', 'BEP20') AND pg_catalog.btrim(cp.addr) = v_destination)
     )
     OR pg_catalog.lower(pg_catalog.btrim(COALESCE(v_kyt.risk_path_status, ''))) <> 'complete'
     OR pg_catalog.cardinality(COALESCE(v_kyt.participant_addresses, ARRAY[]::text[])) = 0
     OR pg_catalog.cardinality(COALESCE(v_kyt.warnings, ARRAY[]::text[])) <> 0
     OR COALESCE(v_kyt.partial_evidence, true) IS NOT FALSE
     OR COALESCE(v_kyt.deprecated_endpoint_detected, true) IS NOT FALSE
     OR COALESCE(v_kyt.raw_response_sha256, '') !~ '^[0-9a-fA-F]{64}$'
     OR v_kyt.evaluated_at < pg_catalog.clock_timestamp() - interval '15 minutes'
     OR v_kyt.evaluated_at > pg_catalog.clock_timestamp() + interval '60 seconds'
     OR v_kyt.expires_at IS NULL
     OR v_kyt.expires_at <= pg_catalog.clock_timestamp() THEN
    RAISE EXCEPTION 'CUSTODY_SIGNER_REPLAY_KYT_INVALID_OR_EXPIRED'
      USING ERRCODE = 'P0001';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.onchain_kyt_screenings newer
    WHERE newer.operation_type = 'withdrawal'
      AND newer.direction = 'withdrawal'
      AND newer.operation_id = v_kyt.operation_id
      AND newer.user_id = v_operation.user_id
      AND (
        newer.evaluated_at > v_kyt.evaluated_at
        OR (newer.evaluated_at = v_kyt.evaluated_at AND newer.id > v_kyt.id)
      )
  ) THEN
    RAISE EXCEPTION 'CUSTODY_SIGNER_REPLAY_KYT_SUPERSEDED'
      USING ERRCODE = 'P0001';
  END IF;

  RETURN true;
END;
$function$;

ALTER FUNCTION public.assert_custody_signer_replay_kyt_current(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.assert_custody_signer_replay_kyt_current(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.assert_custody_signer_replay_kyt_current(uuid) TO service_role;

-- Runtime readiness is fail-closed until the trigger and replay guard are installed.
CREATE OR REPLACE FUNCTION public.check_custody_signer_withdrawal_kyt_binding_ready()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_trigger_ok boolean;
  v_screening_trigger_ok boolean;
  v_function_ok boolean;
  v_screening_lock_function_ok boolean;
  v_replay_function_ok boolean;
BEGIN
  SELECT EXISTS (
    SELECT 1 FROM pg_catalog.pg_trigger t
    WHERE t.tgrelid = 'public.custody_signer_operations'::regclass
      AND t.tgname = 'trg_guard_custody_signer_withdrawal_kyt_binding'
      AND t.tgenabled IN ('O', 'A') AND NOT t.tgisinternal
  ) INTO v_trigger_ok;

  SELECT EXISTS (
    SELECT 1 FROM pg_catalog.pg_trigger t
    WHERE t.tgrelid = 'public.onchain_kyt_screenings'::regclass
      AND t.tgname = 'trg_lock_withdrawal_kyt_evidence'
      AND t.tgenabled IN ('O', 'A') AND NOT t.tgisinternal
  ) INTO v_screening_trigger_ok;

  SELECT EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc p
    WHERE p.oid = 'public.guard_custody_signer_withdrawal_kyt_binding()'::regprocedure
      AND p.proowner = 'postgres'::regrole AND p.prosecdef IS TRUE
      AND COALESCE(p.proconfig, ARRAY[]::text[]) @> ARRAY['search_path=""']
      AND NOT pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE')
      AND NOT pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE')
      AND NOT pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE')
  ) INTO v_function_ok;

  SELECT EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc p
    WHERE p.oid = 'public.lock_withdrawal_kyt_evidence()'::regprocedure
      AND p.proowner = 'postgres'::regrole AND p.prosecdef IS TRUE
      AND COALESCE(p.proconfig, ARRAY[]::text[]) @> ARRAY['search_path=""']
      AND NOT pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE')
      AND NOT pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE')
      AND NOT pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE')
  ) INTO v_screening_lock_function_ok;

  SELECT EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc p
    WHERE p.oid = 'public.assert_custody_signer_replay_kyt_current(uuid)'::regprocedure
      AND p.proowner = 'postgres'::regrole AND p.prosecdef IS TRUE
      AND COALESCE(p.proconfig, ARRAY[]::text[]) @> ARRAY['search_path=""']
      AND pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE')
      AND NOT pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE')
      AND NOT pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE')
  ) INTO v_replay_function_ok;

  RETURN pg_catalog.jsonb_build_object(
    'ready', COALESCE(v_trigger_ok AND v_screening_trigger_ok AND v_function_ok AND v_screening_lock_function_ok AND v_replay_function_ok, false),
    'trigger', COALESCE(v_trigger_ok, false),
    'screeningTrigger', COALESCE(v_screening_trigger_ok, false),
    'function', COALESCE(v_function_ok, false),
    'screeningLockFunction', COALESCE(v_screening_lock_function_ok, false),
    'replayFunction', COALESCE(v_replay_function_ok, false)
  );
END;
$function$;

ALTER FUNCTION public.check_custody_signer_withdrawal_kyt_binding_ready() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.check_custody_signer_withdrawal_kyt_binding_ready() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.check_custody_signer_withdrawal_kyt_binding_ready() TO service_role;

DO $postflight$
BEGIN
  IF (public.check_custody_signer_withdrawal_kyt_binding_ready()->>'ready')::boolean IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'CUSTODY_SIGNER_WITHDRAWAL_KYT_READINESS_POSTFLIGHT_FAILED';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc p
    WHERE p.oid = 'public.check_custody_signer_withdrawal_kyt_binding_ready()'::regprocedure
      AND p.proowner = 'postgres'::regrole
      AND p.prosecdef IS TRUE
      AND COALESCE(p.proconfig, ARRAY[]::text[]) @> ARRAY['search_path=""']
  ) THEN
    RAISE EXCEPTION 'CUSTODY_SIGNER_WITHDRAWAL_KYT_READINESS_FUNCTION_INVALID';
  END IF;
  IF NOT pg_catalog.has_function_privilege('service_role', 'public.check_custody_signer_withdrawal_kyt_binding_ready()', 'EXECUTE')
     OR pg_catalog.has_function_privilege('anon', 'public.check_custody_signer_withdrawal_kyt_binding_ready()', 'EXECUTE')
     OR pg_catalog.has_function_privilege('authenticated', 'public.check_custody_signer_withdrawal_kyt_binding_ready()', 'EXECUTE') THEN
    RAISE EXCEPTION 'CUSTODY_SIGNER_WITHDRAWAL_KYT_READINESS_ACL_INVALID';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_trigger t
    WHERE t.tgrelid = 'public.custody_signer_operations'::regclass
      AND t.tgname = 'trg_guard_custody_signer_withdrawal_kyt_binding'
      AND t.tgenabled IN ('O', 'A')
      AND NOT t.tgisinternal
  ) THEN
    RAISE EXCEPTION 'CUSTODY_SIGNER_WITHDRAWAL_KYT_TRIGGER_MISSING';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_class c
    WHERE c.oid = 'public.custody_signer_operations'::regclass
      AND c.relrowsecurity IS TRUE
      AND c.relforcerowsecurity IS TRUE
  ) OR pg_catalog.has_table_privilege('anon', 'public.custody_signer_operations', 'INSERT')
    OR pg_catalog.has_table_privilege('authenticated', 'public.custody_signer_operations', 'UPDATE') THEN
    RAISE EXCEPTION 'CUSTODY_SIGNER_WITHDRAWAL_KYT_ACL_INVALID';
  END IF;
END;
$postflight$;

COMMIT;
