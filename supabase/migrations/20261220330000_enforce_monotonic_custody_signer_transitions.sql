BEGIN;

-- Enforce a monotonic, evidence-bound custody signer lifecycle.
-- Synchronous signers may advance RESERVED -> SIGNED; optional SIGNING is supported.
-- Broadcast/finality may only advance SIGNED -> BROADCASTED -> CONFIRMED.
-- EXPIRED is owned exclusively by the interrupted-session retirement RPC.

CREATE OR REPLACE FUNCTION public.record_custody_signer_outcome(
  p_operation_row_id uuid, p_status text, p_tx_hash text DEFAULT NULL,
  p_signed_envelope_sha256 text DEFAULT NULL, p_signing_session_id text DEFAULT NULL,
  p_participating_peers smallint[] DEFAULT NULL, p_failure_reason text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_row public.custody_signer_operations%ROWTYPE;
  v_next text := pg_catalog.upper(pg_catalog.btrim(COALESCE(p_status, '')));
  v_event text;
  v_peers smallint[] := COALESCE(p_participating_peers, ARRAY[]::smallint[]);
  v_peer_count integer;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_tx_hash text := NULLIF(pg_catalog.btrim(COALESCE(p_tx_hash, '')), '');
  v_envelope_hash text := NULLIF(pg_catalog.lower(pg_catalog.btrim(COALESCE(p_signed_envelope_sha256, ''))), '');
  v_session text := NULLIF(pg_catalog.btrim(COALESCE(p_signing_session_id, '')), '');
  v_reason text := NULLIF(pg_catalog.left(pg_catalog.btrim(COALESCE(p_failure_reason, '')), 250), '');
BEGIN
  IF p_operation_row_id IS NULL OR v_next NOT IN ('SIGNING', 'SIGNED', 'BROADCASTED', 'CONFIRMED', 'REJECTED', 'FAILED') THEN
    RAISE EXCEPTION 'CUSTODY_SIGNER_INVALID_STATUS_TRANSITION' USING ERRCODE = 'P0001';
  END IF;
  SELECT * INTO v_row FROM public.custody_signer_operations WHERE id = p_operation_row_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CUSTODY_SIGNER_OPERATION_NOT_FOUND' USING ERRCODE = 'P0001'; END IF;

  IF NOT (
    (v_row.status = 'RESERVED' AND v_next IN ('SIGNING', 'SIGNED', 'REJECTED', 'FAILED'))
    OR (v_row.status = 'SIGNING' AND v_next IN ('SIGNED', 'REJECTED', 'FAILED'))
    OR (v_row.status = 'SIGNED' AND v_next = 'BROADCASTED')
    OR (v_row.status = 'BROADCASTED' AND v_next = 'CONFIRMED')
  ) THEN
    RAISE EXCEPTION 'CUSTODY_SIGNER_TRANSITION_NOT_ALLOWED: % -> %', v_row.status, v_next USING ERRCODE = 'P0001';
  END IF;
  IF v_row.status IN ('RESERVED', 'SIGNING') AND v_row.expires_at <= v_now THEN
    RAISE EXCEPTION 'CUSTODY_SIGNER_INTENT_EXPIRED' USING ERRCODE = 'P0001';
  END IF;
  IF v_session IS NOT NULL AND v_row.signing_session_id IS NOT NULL AND v_session <> v_row.signing_session_id THEN
    RAISE EXCEPTION 'CUSTODY_SIGNER_SESSION_ID_IMMUTABLE' USING ERRCODE = 'P0001';
  END IF;
  IF v_tx_hash IS NOT NULL AND v_row.tx_hash IS NOT NULL AND pg_catalog.lower(v_tx_hash) <> pg_catalog.lower(v_row.tx_hash) THEN
    RAISE EXCEPTION 'CUSTODY_SIGNER_TX_HASH_IMMUTABLE' USING ERRCODE = 'P0001';
  END IF;
  IF v_envelope_hash IS NOT NULL AND v_row.signed_envelope_sha256 IS NOT NULL AND v_envelope_hash <> pg_catalog.lower(v_row.signed_envelope_sha256) THEN
    RAISE EXCEPTION 'CUSTODY_SIGNER_ENVELOPE_HASH_IMMUTABLE' USING ERRCODE = 'P0001';
  END IF;
  IF v_next = 'SIGNING' AND COALESCE(v_session, v_row.signing_session_id) IS NULL THEN
    RAISE EXCEPTION 'CUSTODY_SIGNER_SESSION_ID_REQUIRED' USING ERRCODE = 'P0001';
  END IF;

  IF v_next = 'SIGNED' THEN
    IF COALESCE(v_tx_hash, v_row.tx_hash) IS NULL
       OR COALESCE(v_envelope_hash, pg_catalog.lower(v_row.signed_envelope_sha256), '') !~ '^[0-9a-f]{64}
      RAISE EXCEPTION 'CUSTODY_SIGNER_SIGNED_EVIDENCE_INCOMPLETE' USING ERRCODE = 'P0001';
    END IF;
    IF COALESCE(pg_catalog.cardinality(p_participating_peers), pg_catalog.cardinality(v_row.participating_peers), 0) < v_row.threshold_required THEN
      RAISE EXCEPTION 'CUSTODY_SIGNER_QUORUM_NOT_MET' USING ERRCODE = 'P0001';
    END IF;
    IF p_participating_peers IS NOT NULL THEN
      SELECT pg_catalog.count(DISTINCT peers.peer_id)::integer INTO v_peer_count FROM pg_catalog.unnest(v_peers) AS peers(peer_id);
      IF v_peer_count <> pg_catalog.cardinality(v_peers)
         OR EXISTS (SELECT 1 FROM pg_catalog.unnest(v_peers) AS peers(peer_id) WHERE peers.peer_id IS NULL OR peers.peer_id <= 0) THEN
        RAISE EXCEPTION 'CUSTODY_SIGNER_PEER_SET_INVALID' USING ERRCODE = 'P0001';
      END IF;
    ELSE
      SELECT pg_catalog.count(DISTINCT peers.peer_id)::integer INTO v_peer_count FROM pg_catalog.unnest(v_row.participating_peers) AS peers(peer_id);
      IF v_peer_count <> pg_catalog.cardinality(v_row.participating_peers)
         OR EXISTS (SELECT 1 FROM pg_catalog.unnest(v_row.participating_peers) AS peers(peer_id) WHERE peers.peer_id IS NULL OR peers.peer_id <= 0) THEN
        RAISE EXCEPTION 'CUSTODY_SIGNER_PEER_SET_INVALID' USING ERRCODE = 'P0001';
      END IF;
    END IF;
  END IF;

  IF v_next IN ('BROADCASTED', 'CONFIRMED') THEN
    IF v_row.signed_envelope_sha256 IS NULL OR v_row.tx_hash IS NULL THEN
      RAISE EXCEPTION 'CUSTODY_SIGNER_SIGNED_EVIDENCE_MISSING' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  IF v_next IN ('REJECTED', 'FAILED') AND v_reason IS NULL THEN
    RAISE EXCEPTION 'CUSTODY_SIGNER_FAILURE_REASON_REQUIRED' USING ERRCODE = 'P0001';
  END IF;

  UPDATE public.custody_signer_operations
  SET status = v_next,
      tx_hash = COALESCE(v_tx_hash, tx_hash),
      signed_envelope_sha256 = COALESCE(v_envelope_hash, signed_envelope_sha256),
      signing_session_id = COALESCE(v_session, signing_session_id),
      participating_peers = CASE WHEN p_participating_peers IS NULL THEN participating_peers ELSE p_participating_peers END,
      failure_reason = CASE WHEN v_next IN ('REJECTED', 'FAILED') THEN v_reason ELSE failure_reason END,
      updated_at = v_now
  WHERE id = p_operation_row_id RETURNING * INTO v_row;

  v_event := CASE WHEN v_next = 'SIGNING' THEN 'SIGNING_STARTED' ELSE v_next END;
  INSERT INTO public.custody_signer_audit_events (operation_row_id, event_type, request_id, operation_id, idempotency_key, key_id, intent_digest, signing_session_id, participating_peers, status, reason, tx_hash)
  VALUES (v_row.id, v_event, v_row.request_id, v_row.operation_id, v_row.idempotency_key, v_row.key_id, v_row.intent_digest, v_row.signing_session_id, v_row.participating_peers, v_row.status, v_row.failure_reason, v_row.tx_hash);

  RETURN pg_catalog.jsonb_build_object('id', v_row.id, 'status', v_row.status, 'tx_hash', v_row.tx_hash, 'signed_envelope_sha256', v_row.signed_envelope_sha256, 'signing_session_id', v_row.signing_session_id, 'participating_peers', v_row.participating_peers, 'updated_at', v_row.updated_at);
END
$function$;

DO $preflight$
DECLARE v_oid oid := pg_catalog.to_regprocedure('public.record_custody_signer_outcome(uuid,text,text,text,text,smallint[],text)');
BEGIN
  IF v_oid IS NULL OR NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc p
    WHERE p.oid = v_oid
      AND p.prosecdef
      AND pg_catalog.pg_get_userbyid(p.proowner) = 'postgres'
  ) THEN
    RAISE EXCEPTION 'CUSTODY_SIGNER_OUTCOME_RPC_OWNER_OR_SECURITY_INVALID';
  END IF;
END;
$preflight$;
REVOKE ALL ON FUNCTION public.record_custody_signer_outcome(uuid, text, text, text, text, smallint[], text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_custody_signer_outcome(uuid, text, text, text, text, smallint[], text) TO service_role;

DO $postflight$
DECLARE v_oid oid := pg_catalog.to_regprocedure('public.record_custody_signer_outcome(uuid,text,text,text,text,smallint[],text)');
BEGIN
  IF v_oid IS NULL OR NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc p
    WHERE p.oid = v_oid
      AND p.prosecdef
      AND pg_catalog.pg_get_userbyid(p.proowner) = 'postgres'
      AND COALESCE(pg_catalog.array_to_string(p.proconfig, ','), '') LIKE '%search_path=pg_catalog, public%'
      AND pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE')
      AND NOT pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE')
      AND NOT pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE')
  ) THEN
    RAISE EXCEPTION 'CUSTODY_SIGNER_OUTCOME_RPC_POSTCONDITION_FAILED';
  END IF;
END;
$postflight$;

COMMIT;

       OR COALESCE(v_tx_hash, v_row.tx_hash, '') !~* '^(0x)?[0-9a-f]{64}
      RAISE EXCEPTION 'CUSTODY_SIGNER_SIGNED_EVIDENCE_INCOMPLETE' USING ERRCODE = 'P0001';
    END IF;
    IF COALESCE(pg_catalog.cardinality(p_participating_peers), pg_catalog.cardinality(v_row.participating_peers), 0) < v_row.threshold_required THEN
      RAISE EXCEPTION 'CUSTODY_SIGNER_QUORUM_NOT_MET' USING ERRCODE = 'P0001';
    END IF;
    IF p_participating_peers IS NOT NULL THEN
      SELECT pg_catalog.count(DISTINCT peers.peer_id)::integer INTO v_peer_count FROM pg_catalog.unnest(v_peers) AS peers(peer_id);
      IF v_peer_count <> pg_catalog.cardinality(v_peers)
         OR EXISTS (SELECT 1 FROM pg_catalog.unnest(v_peers) AS peers(peer_id) WHERE peers.peer_id IS NULL OR peers.peer_id <= 0) THEN
        RAISE EXCEPTION 'CUSTODY_SIGNER_PEER_SET_INVALID' USING ERRCODE = 'P0001';
      END IF;
    ELSE
      SELECT pg_catalog.count(DISTINCT peers.peer_id)::integer INTO v_peer_count FROM pg_catalog.unnest(v_row.participating_peers) AS peers(peer_id);
      IF v_peer_count <> pg_catalog.cardinality(v_row.participating_peers)
         OR EXISTS (SELECT 1 FROM pg_catalog.unnest(v_row.participating_peers) AS peers(peer_id) WHERE peers.peer_id IS NULL OR peers.peer_id <= 0) THEN
        RAISE EXCEPTION 'CUSTODY_SIGNER_PEER_SET_INVALID' USING ERRCODE = 'P0001';
      END IF;
    END IF;
  END IF;

  IF v_next IN ('BROADCASTED', 'CONFIRMED') THEN
    IF v_row.signed_envelope_sha256 IS NULL OR v_row.tx_hash IS NULL THEN
      RAISE EXCEPTION 'CUSTODY_SIGNER_SIGNED_EVIDENCE_MISSING' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  IF v_next IN ('REJECTED', 'FAILED') AND v_reason IS NULL THEN
    RAISE EXCEPTION 'CUSTODY_SIGNER_FAILURE_REASON_REQUIRED' USING ERRCODE = 'P0001';
  END IF;

  UPDATE public.custody_signer_operations
  SET status = v_next,
      tx_hash = COALESCE(v_tx_hash, tx_hash),
      signed_envelope_sha256 = COALESCE(v_envelope_hash, signed_envelope_sha256),
      signing_session_id = COALESCE(v_session, signing_session_id),
      participating_peers = CASE WHEN p_participating_peers IS NULL THEN participating_peers ELSE p_participating_peers END,
      failure_reason = CASE WHEN v_next IN ('REJECTED', 'FAILED') THEN v_reason ELSE failure_reason END,
      updated_at = v_now
  WHERE id = p_operation_row_id RETURNING * INTO v_row;

  v_event := CASE WHEN v_next = 'SIGNING' THEN 'SIGNING_STARTED' ELSE v_next END;
  INSERT INTO public.custody_signer_audit_events (operation_row_id, event_type, request_id, operation_id, idempotency_key, key_id, intent_digest, signing_session_id, participating_peers, status, reason, tx_hash)
  VALUES (v_row.id, v_event, v_row.request_id, v_row.operation_id, v_row.idempotency_key, v_row.key_id, v_row.intent_digest, v_row.signing_session_id, v_row.participating_peers, v_row.status, v_row.failure_reason, v_row.tx_hash);

  RETURN pg_catalog.jsonb_build_object('id', v_row.id, 'status', v_row.status, 'tx_hash', v_row.tx_hash, 'signed_envelope_sha256', v_row.signed_envelope_sha256, 'signing_session_id', v_row.signing_session_id, 'participating_peers', v_row.participating_peers, 'updated_at', v_row.updated_at);
END
$function$;

REVOKE ALL ON FUNCTION public.record_custody_signer_outcome(uuid, text, text, text, text, smallint[], text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_custody_signer_outcome(uuid, text, text, text, text, smallint[], text) TO service_role;

       OR COALESCE(v_session, v_row.signing_session_id) IS NULL THEN
      RAISE EXCEPTION 'CUSTODY_SIGNER_SIGNED_EVIDENCE_INCOMPLETE' USING ERRCODE = 'P0001';
    END IF;
    IF COALESCE(pg_catalog.cardinality(p_participating_peers), pg_catalog.cardinality(v_row.participating_peers), 0) < v_row.threshold_required THEN
      RAISE EXCEPTION 'CUSTODY_SIGNER_QUORUM_NOT_MET' USING ERRCODE = 'P0001';
    END IF;
    IF p_participating_peers IS NOT NULL THEN
      SELECT pg_catalog.count(DISTINCT peers.peer_id)::integer INTO v_peer_count FROM pg_catalog.unnest(v_peers) AS peers(peer_id);
      IF v_peer_count <> pg_catalog.cardinality(v_peers)
         OR EXISTS (SELECT 1 FROM pg_catalog.unnest(v_peers) AS peers(peer_id) WHERE peers.peer_id IS NULL OR peers.peer_id <= 0) THEN
        RAISE EXCEPTION 'CUSTODY_SIGNER_PEER_SET_INVALID' USING ERRCODE = 'P0001';
      END IF;
    ELSE
      SELECT pg_catalog.count(DISTINCT peers.peer_id)::integer INTO v_peer_count FROM pg_catalog.unnest(v_row.participating_peers) AS peers(peer_id);
      IF v_peer_count <> pg_catalog.cardinality(v_row.participating_peers)
         OR EXISTS (SELECT 1 FROM pg_catalog.unnest(v_row.participating_peers) AS peers(peer_id) WHERE peers.peer_id IS NULL OR peers.peer_id <= 0) THEN
        RAISE EXCEPTION 'CUSTODY_SIGNER_PEER_SET_INVALID' USING ERRCODE = 'P0001';
      END IF;
    END IF;
  END IF;

  IF v_next IN ('BROADCASTED', 'CONFIRMED') THEN
    IF v_row.signed_envelope_sha256 IS NULL OR v_row.tx_hash IS NULL THEN
      RAISE EXCEPTION 'CUSTODY_SIGNER_SIGNED_EVIDENCE_MISSING' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  IF v_next IN ('REJECTED', 'FAILED') AND v_reason IS NULL THEN
    RAISE EXCEPTION 'CUSTODY_SIGNER_FAILURE_REASON_REQUIRED' USING ERRCODE = 'P0001';
  END IF;

  UPDATE public.custody_signer_operations
  SET status = v_next,
      tx_hash = COALESCE(v_tx_hash, tx_hash),
      signed_envelope_sha256 = COALESCE(v_envelope_hash, signed_envelope_sha256),
      signing_session_id = COALESCE(v_session, signing_session_id),
      participating_peers = CASE WHEN p_participating_peers IS NULL THEN participating_peers ELSE p_participating_peers END,
      failure_reason = CASE WHEN v_next IN ('REJECTED', 'FAILED') THEN v_reason ELSE failure_reason END,
      updated_at = v_now
  WHERE id = p_operation_row_id RETURNING * INTO v_row;

  v_event := CASE WHEN v_next = 'SIGNING' THEN 'SIGNING_STARTED' ELSE v_next END;
  INSERT INTO public.custody_signer_audit_events (operation_row_id, event_type, request_id, operation_id, idempotency_key, key_id, intent_digest, signing_session_id, participating_peers, status, reason, tx_hash)
  VALUES (v_row.id, v_event, v_row.request_id, v_row.operation_id, v_row.idempotency_key, v_row.key_id, v_row.intent_digest, v_row.signing_session_id, v_row.participating_peers, v_row.status, v_row.failure_reason, v_row.tx_hash);

  RETURN pg_catalog.jsonb_build_object('id', v_row.id, 'status', v_row.status, 'tx_hash', v_row.tx_hash, 'signed_envelope_sha256', v_row.signed_envelope_sha256, 'signing_session_id', v_row.signing_session_id, 'participating_peers', v_row.participating_peers, 'updated_at', v_row.updated_at);
END
$function$;

REVOKE ALL ON FUNCTION public.record_custody_signer_outcome(uuid, text, text, text, text, smallint[], text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_custody_signer_outcome(uuid, text, text, text, text, smallint[], text) TO service_role;