BEGIN;

-- Two-phase custody approval reservation/finalization.
-- Approvals remain recoverable when attestation validation/signing fails. A reservation
-- expires automatically; only a successfully signed attestation can finalize it.

ALTER TABLE public.custody_operation_approvals
  ADD COLUMN IF NOT EXISTS reserved_at timestamptz,
  ADD COLUMN IF NOT EXISTS reserved_by_attestation_id text,
  ADD COLUMN IF NOT EXISTS reservation_expires_at timestamptz;

DO $constraints$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint
    WHERE conname = 'custody_operation_approvals_reservation_shape'
      AND conrelid = 'public.custody_operation_approvals'::regclass
  ) THEN
    ALTER TABLE public.custody_operation_approvals
      ADD CONSTRAINT custody_operation_approvals_reservation_shape
      CHECK (
        (reserved_at IS NULL AND reserved_by_attestation_id IS NULL AND reservation_expires_at IS NULL)
        OR
        (reserved_at IS NOT NULL
         AND reserved_by_attestation_id IS NOT NULL
         AND pg_catalog.length(pg_catalog.btrim(reserved_by_attestation_id)) BETWEEN 16 AND 128
         AND reservation_expires_at IS NOT NULL
         AND reservation_expires_at > reserved_at)
      );
  END IF;
END
$constraints$;

CREATE INDEX IF NOT EXISTS idx_custody_operation_approvals_reservation_expiry
  ON public.custody_operation_approvals (reservation_expires_at)
  WHERE consumed_at IS NULL AND revoked_at IS NULL;

-- Persist the signed authorization in the same transaction that finalizes approvals.
-- This closes the commit-acknowledgement/crash window: consumed approvals always have
-- a durable, retrievable signed artifact bound to the same attestation ID and digest.
CREATE TABLE IF NOT EXISTS public.custody_policy_attestations (
  attestation_id text PRIMARY KEY
    CHECK (attestation_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'),
  operation_id text NOT NULL,
  operation_type text NOT NULL CHECK (
    operation_type IN ('WITHDRAWAL','SWEEP','GAS_FUNDING','RESOURCE_DELEGATION','RESOURCE_UNDELEGATION')
  ),
  intent_digest text NOT NULL CHECK (intent_digest ~ '^[0-9a-f]{64}$'),
  required_approvals integer NOT NULL CHECK (required_approvals BETWEEN 1 AND 2),
  attestor_key_id text NOT NULL CHECK (pg_catalog.length(pg_catalog.btrim(attestor_key_id)) BETWEEN 1 AND 128),
  payload jsonb NOT NULL CHECK (pg_catalog.jsonb_typeof(payload) = 'object'),
  signature_hex text NOT NULL CHECK (signature_hex ~ '^[0-9a-f]{128}$'),
  created_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  expires_at timestamptz NOT NULL,
  CHECK (expires_at > created_at),
  CHECK (payload->>'attestationId' = attestation_id),
  CHECK (payload->>'operationId' = operation_id),
  CHECK (payload->>'operationType' = operation_type),
  CHECK (payload->>'intentDigest' = intent_digest),
  CHECK ((payload->>'approvalsRequired')::integer = required_approvals),
  CHECK (pg_catalog.jsonb_typeof(payload->'approvedBy') = 'array'
         AND pg_catalog.jsonb_array_length(payload->'approvedBy') = required_approvals)
);

ALTER TABLE public.custody_policy_attestations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.custody_policy_attestations FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.custody_policy_attestations FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.guard_custody_policy_attestation_immutability()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  RAISE EXCEPTION 'CUSTODY_POLICY_ATTESTATION_IMMUTABLE'
    USING ERRCODE = 'P0001';
END;
$function$;

REVOKE ALL ON FUNCTION public.guard_custody_policy_attestation_immutability()
  FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS trg_guard_custody_policy_attestation_immutability
  ON public.custody_policy_attestations;
CREATE TRIGGER trg_guard_custody_policy_attestation_immutability
  BEFORE UPDATE OR DELETE ON public.custody_policy_attestations
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_custody_policy_attestation_immutability();

CREATE OR REPLACE FUNCTION public.guard_custody_approval_reservation_transition()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_now timestamptz := pg_catalog.clock_timestamp();
BEGIN
  IF OLD.consumed_at IS NOT NULL OR OLD.revoked_at IS NOT NULL THEN
    IF NEW.reserved_at IS DISTINCT FROM OLD.reserved_at
       OR NEW.reserved_by_attestation_id IS DISTINCT FROM OLD.reserved_by_attestation_id
       OR NEW.reservation_expires_at IS DISTINCT FROM OLD.reservation_expires_at THEN
      RAISE EXCEPTION 'CUSTODY_APPROVAL_FINALIZED_RESERVATION_IMMUTABLE'
        USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;

  IF OLD.reserved_by_attestation_id IS NOT NULL
     AND OLD.reservation_expires_at > v_now
     AND (
       NEW.reserved_at IS DISTINCT FROM OLD.reserved_at
       OR NEW.reserved_by_attestation_id IS DISTINCT FROM OLD.reserved_by_attestation_id
       OR NEW.reservation_expires_at IS DISTINCT FROM OLD.reservation_expires_at
     ) THEN
    RAISE EXCEPTION 'CUSTODY_APPROVAL_ACTIVE_RESERVATION_IMMUTABLE'
      USING ERRCODE = 'P0001';
  END IF;

  IF NEW.reserved_by_attestation_id IS NOT NULL THEN
    IF NEW.reserved_at IS NULL
       OR NEW.reservation_expires_at IS NULL
       OR NEW.reserved_at > v_now + interval '5 seconds'
       OR NEW.reservation_expires_at <= v_now
       OR NEW.reservation_expires_at > v_now + interval '10 minutes' THEN
      RAISE EXCEPTION 'CUSTODY_APPROVAL_RESERVATION_WINDOW_INVALID'
        USING ERRCODE = 'P0001';
    END IF;
  END IF;

  IF NEW.consumed_at IS NOT NULL THEN
    IF OLD.reserved_by_attestation_id IS NULL
       OR OLD.reservation_expires_at <= v_now
       OR NEW.consumed_by_attestation_id IS DISTINCT FROM OLD.reserved_by_attestation_id THEN
      RAISE EXCEPTION 'CUSTODY_APPROVAL_FINALIZATION_REQUIRES_LIVE_RESERVATION'
        USING ERRCODE = 'P0001';
    END IF;
  END IF;

  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.guard_custody_approval_reservation_transition()
  FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS trg_guard_custody_approval_reservation_transition
  ON public.custody_operation_approvals;
CREATE TRIGGER trg_guard_custody_approval_reservation_transition
  BEFORE UPDATE ON public.custody_operation_approvals
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_custody_approval_reservation_transition();

-- Rewrite the authoritative consumer without duplicating its governance/policy logic.
-- The existing row-lock loop now ignores live reservations and reserves selected rows
-- for five minutes instead of consuming them. All previous actor-mutex ordering remains.
DO $rewrite$
DECLARE
  v_signature regprocedure := pg_catalog.to_regprocedure(
    'public.consume_authoritative_custody_approvals(text,text,text,text,uuid,text,text,text,text,text,text,text,numeric)'
  );
  v_definition text;
  v_rewritten text;
  v_old_filter text := '      AND a.consumed_at IS NULL';
  v_new_filter text := '      AND a.consumed_at IS NULL' || E'\n' ||
    '      AND (a.reserved_by_attestation_id IS NULL OR a.reservation_expires_at <= pg_catalog.clock_timestamp())';
  v_old_update text := $old$
    UPDATE public.custody_operation_approvals
    SET consumed_at = pg_catalog.clock_timestamp(),
        consumed_by_attestation_id = pg_catalog.btrim(p_attestation_id)
    WHERE id = v_rec.id;
$old$;
  v_new_update text := $new$
    UPDATE public.custody_operation_approvals
    SET reserved_at = pg_catalog.clock_timestamp(),
        reserved_by_attestation_id = pg_catalog.btrim(p_attestation_id),
        reservation_expires_at = pg_catalog.clock_timestamp() + interval '5 minutes'
    WHERE id = v_rec.id;
$new$;
BEGIN
  IF v_signature IS NULL THEN
    RAISE EXCEPTION 'CUSTODY_APPROVAL_RESERVATION_CONSUMER_MISSING';
  END IF;
  v_definition := pg_catalog.replace(pg_catalog.pg_get_functiondef(v_signature), E'\r\n', E'\n');
  v_old_update := pg_catalog.replace(v_old_update, E'\r\n', E'\n');
  v_new_update := pg_catalog.replace(v_new_update, E'\r\n', E'\n');
  IF pg_catalog.strpos(v_definition, 'reserved_by_attestation_id') > 0 THEN
    RETURN;
  END IF;
  IF pg_catalog.strpos(v_definition, v_old_filter) = 0
     OR pg_catalog.strpos(v_definition, v_old_update) = 0 THEN
    RAISE EXCEPTION 'CUSTODY_APPROVAL_RESERVATION_REWRITE_ANCHOR_MISSING';
  END IF;
  v_rewritten := pg_catalog.replace(v_definition, v_old_filter, v_new_filter);
  v_rewritten := pg_catalog.replace(v_rewritten, v_old_update, v_new_update);
  IF v_rewritten = v_definition
     OR pg_catalog.strpos(v_rewritten, 'reservation_expires_at <= pg_catalog.clock_timestamp()') = 0
     OR pg_catalog.strpos(v_rewritten, 'interval ''5 minutes''') = 0
     OR pg_catalog.strpos(v_rewritten, 'consumed_at = pg_catalog.clock_timestamp()') > 0 THEN
    RAISE EXCEPTION 'CUSTODY_APPROVAL_RESERVATION_REWRITE_FAILED';
  END IF;
  EXECUTE v_rewritten;
  IF NOT pg_catalog.has_function_privilege(
       'service_role',
       'public.consume_authoritative_custody_approvals(text,text,text,text,uuid,text,text,text,text,text,text,text,numeric)',
       'EXECUTE'
     )
     OR pg_catalog.has_function_privilege(
       'authenticated',
       'public.consume_authoritative_custody_approvals(text,text,text,text,uuid,text,text,text,text,text,text,text,numeric)',
       'EXECUTE'
     )
     OR pg_catalog.has_function_privilege(
       'anon',
       'public.consume_authoritative_custody_approvals(text,text,text,text,uuid,text,text,text,text,text,text,text,numeric)',
       'EXECUTE'
     ) THEN
    RAISE EXCEPTION 'CUSTODY_APPROVAL_RESERVATION_CONSUMER_ACL_INVALID';
  END IF;
END
$rewrite$;

CREATE OR REPLACE FUNCTION public.finalize_authoritative_custody_approval_reservation(
  p_attestation_id text,
  p_operation_id text,
  p_operation_type text,
  p_intent_digest text,
  p_required_approvals integer,
  p_payload jsonb,
  p_attestor_key_id text,
  p_signature_hex text
) RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_actor_id uuid;
  v_count integer := 0;
  v_consumed integer := 0;
  v_existing public.custody_policy_attestations%ROWTYPE;
  v_claim_count integer := 0;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role'
     AND current_setting('role', true) IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'CUSTODY_APPROVAL_FINALIZE_SERVICE_ROLE_REQUIRED'
      USING ERRCODE = '42501';
  END IF;
  IF p_attestation_id IS NULL
     OR p_attestation_id !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
     OR NULLIF(pg_catalog.btrim(p_operation_id), '') IS NULL
     OR p_operation_type IS NULL
     OR p_operation_type NOT IN ('WITHDRAWAL','SWEEP','GAS_FUNDING','RESOURCE_DELEGATION','RESOURCE_UNDELEGATION')
     OR p_intent_digest IS NULL
     OR p_intent_digest !~ '^[0-9a-f]{64}$'
     OR p_required_approvals IS NULL
     OR p_required_approvals NOT BETWEEN 1 AND 2
     OR p_payload IS NULL
     OR pg_catalog.jsonb_typeof(p_payload) IS DISTINCT FROM 'object'
     OR p_payload->>'attestationId' IS DISTINCT FROM pg_catalog.btrim(p_attestation_id)
     OR p_payload->>'operationId' IS DISTINCT FROM pg_catalog.btrim(p_operation_id)
     OR p_payload->>'operationType' IS DISTINCT FROM p_operation_type
     OR p_payload->>'intentDigest' IS DISTINCT FROM p_intent_digest
     OR p_payload->>'approvalsRequired' IS DISTINCT FROM p_required_approvals::text
     OR pg_catalog.jsonb_typeof(p_payload->'approvedBy') IS DISTINCT FROM 'array'
     OR pg_catalog.jsonb_array_length(p_payload->'approvedBy') <> p_required_approvals
     OR p_attestor_key_id IS NULL
     OR pg_catalog.length(pg_catalog.btrim(p_attestor_key_id)) NOT BETWEEN 1 AND 128
     OR p_signature_hex IS NULL
     OR p_signature_hex !~ '^[0-9a-f]{128}$'
     OR NULLIF(p_payload->>'expiresAtIso', '') IS NULL
     OR (p_payload->>'expiresAtIso')::timestamptz <= pg_catalog.clock_timestamp()
     OR (p_payload->>'expiresAtIso')::timestamptz > pg_catalog.clock_timestamp() + interval '10 minutes' THEN
    RAISE EXCEPTION 'CUSTODY_APPROVAL_FINALIZE_ARGUMENTS_INVALID'
      USING ERRCODE = '22023';
  END IF;

  -- Idempotent retry returns success only when the exact signed artifact was persisted.
  SELECT * INTO v_existing
  FROM public.custody_policy_attestations
  WHERE attestation_id = pg_catalog.btrim(p_attestation_id);
  IF FOUND THEN
    IF v_existing.operation_id = pg_catalog.btrim(p_operation_id)
       AND v_existing.operation_type = p_operation_type
       AND v_existing.intent_digest = p_intent_digest
       AND v_existing.required_approvals = p_required_approvals
       AND v_existing.attestor_key_id = pg_catalog.btrim(p_attestor_key_id)
       AND v_existing.payload = p_payload
       AND v_existing.signature_hex = pg_catalog.lower(p_signature_hex) THEN
      RETURN true;
    END IF;
    RAISE EXCEPTION 'CUSTODY_APPROVAL_ATTESTATION_ID_COLLISION' USING ERRCODE = 'P0001';
  END IF;

  SELECT pg_catalog.count(*)::integer INTO v_consumed
  FROM public.custody_operation_approvals a
  WHERE a.operation_id = pg_catalog.btrim(p_operation_id)
    AND a.operation_type = p_operation_type
    AND a.intent_digest = p_intent_digest
    AND a.consumed_by_attestation_id = pg_catalog.btrim(p_attestation_id)
    AND a.consumed_at IS NOT NULL;
  IF v_consumed > 0 THEN
    RAISE EXCEPTION 'CUSTODY_APPROVAL_FINALIZE_PARTIAL_CONSUMPTION_INVARIANT'
      USING ERRCODE = 'P0001';
  END IF;

  -- Lock all approver identities in deterministic order before touching approval rows.
  FOR v_actor_id IN
    SELECT DISTINCT a.approver_user_id
    FROM public.custody_operation_approvals a
    WHERE a.operation_id = pg_catalog.btrim(p_operation_id)
      AND a.operation_type = p_operation_type
      AND a.intent_digest = p_intent_digest
      AND a.reserved_by_attestation_id = pg_catalog.btrim(p_attestation_id)
      AND a.consumed_at IS NULL
      AND a.revoked_at IS NULL
    ORDER BY a.approver_user_id
  LOOP
    PERFORM public.acquire_support_admin_actor_lock(v_actor_id);
  END LOOP;

  PERFORM a.id
  FROM public.custody_operation_approvals a
  WHERE a.operation_id = pg_catalog.btrim(p_operation_id)
    AND a.operation_type = p_operation_type
    AND a.intent_digest = p_intent_digest
    AND a.reserved_by_attestation_id = pg_catalog.btrim(p_attestation_id)
    AND a.consumed_at IS NULL
    AND a.revoked_at IS NULL
    AND a.reservation_expires_at > pg_catalog.clock_timestamp()
    AND a.aal2_verified_at >= pg_catalog.clock_timestamp() - interval '12 hours'
    AND a.aal2_verified_at <= pg_catalog.clock_timestamp() + interval '5 seconds'
    AND NOT EXISTS (
      SELECT 1 FROM public.support_admin_grants g
      WHERE g.user_id = a.approver_user_id AND g.is_enabled IS TRUE
    )
    AND public.is_active_full_admin_actor(a.approver_user_id)
  ORDER BY a.approver_user_id
  FOR UPDATE OF a;

  GET DIAGNOSTICS v_count = ROW_COUNT;
  IF v_count <> p_required_approvals THEN
    RAISE EXCEPTION 'CUSTODY_APPROVAL_FINALIZE_RESERVATION_INVALID:required_%_found_%',
      p_required_approvals, v_count USING ERRCODE = 'P0001';
  END IF;

  SELECT pg_catalog.count(*)::integer INTO v_claim_count
  FROM pg_catalog.jsonb_array_elements(p_payload->'approvedBy') AS claim;
  IF v_claim_count <> p_required_approvals
     OR (SELECT pg_catalog.count(DISTINCT claim->>'approvalRecordId')
         FROM pg_catalog.jsonb_array_elements(p_payload->'approvedBy') AS claim) <> p_required_approvals
     OR EXISTS (
       SELECT 1
       FROM public.custody_operation_approvals a
       WHERE a.operation_id = pg_catalog.btrim(p_operation_id)
         AND a.operation_type = p_operation_type
         AND a.intent_digest = p_intent_digest
         AND a.reserved_by_attestation_id = pg_catalog.btrim(p_attestation_id)
         AND NOT EXISTS (
           SELECT 1
           FROM pg_catalog.jsonb_array_elements(p_payload->'approvedBy') AS claim
           WHERE claim->>'approvalRecordId' = a.id::text
             AND claim->>'approverId' = a.approver_user_id::text
             AND claim->>'role' = a.approver_role
             AND claim->>'aal2SessionVerifiedAtIso' = pg_catalog.to_char(a.aal2_verified_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
             AND claim->>'approvalDigest' = a.approval_digest
         )
     ) THEN
    RAISE EXCEPTION 'CUSTODY_APPROVAL_FINALIZE_PAYLOAD_CLAIMS_MISMATCH'
      USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO public.custody_policy_attestations (
    attestation_id, operation_id, operation_type, intent_digest, required_approvals,
    attestor_key_id, payload, signature_hex, expires_at
  ) VALUES (
    pg_catalog.btrim(p_attestation_id), pg_catalog.btrim(p_operation_id), p_operation_type,
    p_intent_digest, p_required_approvals, pg_catalog.btrim(p_attestor_key_id),
    p_payload, pg_catalog.lower(p_signature_hex), (p_payload->>'expiresAtIso')::timestamptz
  );

  UPDATE public.custody_operation_approvals a
  SET consumed_at = pg_catalog.clock_timestamp(),
      consumed_by_attestation_id = pg_catalog.btrim(p_attestation_id)
  WHERE a.operation_id = pg_catalog.btrim(p_operation_id)
    AND a.operation_type = p_operation_type
    AND a.intent_digest = p_intent_digest
    AND a.reserved_by_attestation_id = pg_catalog.btrim(p_attestation_id)
    AND a.consumed_at IS NULL
    AND a.revoked_at IS NULL
    AND a.reservation_expires_at > pg_catalog.clock_timestamp()
    AND NOT EXISTS (
      SELECT 1 FROM public.support_admin_grants g
      WHERE g.user_id = a.approver_user_id AND g.is_enabled IS TRUE
    )
    AND public.is_active_full_admin_actor(a.approver_user_id);

  GET DIAGNOSTICS v_count = ROW_COUNT;
  IF v_count <> p_required_approvals THEN
    RAISE EXCEPTION 'CUSTODY_APPROVAL_FINALIZE_RACE:required_%_updated_%',
      p_required_approvals, v_count USING ERRCODE = 'P0001';
  END IF;
  RETURN true;
END;
$function$;

REVOKE ALL ON FUNCTION public.finalize_authoritative_custody_approval_reservation(text,text,text,text,integer,jsonb,text,text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.finalize_authoritative_custody_approval_reservation(text,text,text,text,integer,jsonb,text,text)
  TO service_role;

CREATE OR REPLACE FUNCTION public.get_authoritative_custody_policy_attestation(
  p_attestation_id text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_result jsonb;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role'
     AND current_setting('role', true) IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'CUSTODY_ATTESTATION_READ_SERVICE_ROLE_REQUIRED'
      USING ERRCODE = '42501';
  END IF;
  IF p_attestation_id IS NULL OR p_attestation_id !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' THEN
    RAISE EXCEPTION 'CUSTODY_ATTESTATION_READ_ID_INVALID' USING ERRCODE = '22023';
  END IF;

  SELECT pg_catalog.jsonb_build_object(
    'payload', a.payload,
    'attestorKeyId', a.attestor_key_id,
    'signatureHex', a.signature_hex
  )
  INTO v_result
  FROM public.custody_policy_attestations a
  WHERE a.attestation_id = pg_catalog.btrim(p_attestation_id);
  RETURN v_result;
END;
$function$;

REVOKE ALL ON FUNCTION public.get_authoritative_custody_policy_attestation(text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_authoritative_custody_policy_attestation(text)
  TO service_role;

COMMENT ON TABLE public.custody_policy_attestations
  IS 'Durable signed custody policy attestations committed atomically with approval consumption; direct table access denied.';
COMMENT ON FUNCTION public.get_authoritative_custody_policy_attestation(text)
  IS 'Returns the exact durable signed policy attestation for service-role recovery after an uncertain finalization acknowledgement.';

DO $postflight$
BEGIN
  IF NOT pg_catalog.pg_get_functiondef(
    'public.consume_authoritative_custody_approvals(text,text,text,text,uuid,text,text,text,text,text,text,text,numeric)'::regprocedure
  ) LIKE '%reserved_by_attestation_id%' THEN
    RAISE EXCEPTION 'CUSTODY_APPROVAL_RESERVATION_CONSUMER_POSTFLIGHT_FAILED';
  END IF;
  IF NOT pg_catalog.has_function_privilege(
       'service_role',
       'public.finalize_authoritative_custody_approval_reservation(text,text,text,text,integer,jsonb,text,text)',
       'EXECUTE'
     )
     OR pg_catalog.has_function_privilege(
       'authenticated',
       'public.finalize_authoritative_custody_approval_reservation(text,text,text,text,integer,jsonb,text,text)',
       'EXECUTE'
     )
     OR pg_catalog.has_function_privilege(
       'anon',
       'public.finalize_authoritative_custody_approval_reservation(text,text,text,text,integer,jsonb,text,text)',
       'EXECUTE'
     )
     OR NOT pg_catalog.has_function_privilege(
       'service_role',
       'public.get_authoritative_custody_policy_attestation(text)',
       'EXECUTE'
     )
     OR pg_catalog.has_function_privilege(
       'authenticated',
       'public.get_authoritative_custody_policy_attestation(text)',
       'EXECUTE'
     )
     OR pg_catalog.has_function_privilege(
       'anon',
       'public.get_authoritative_custody_policy_attestation(text)',
       'EXECUTE'
     ) THEN
    RAISE EXCEPTION 'CUSTODY_APPROVAL_FINALIZER_ACL_POSTFLIGHT_FAILED';
  END IF;

  IF pg_catalog.has_table_privilege('service_role', 'public.custody_policy_attestations', 'SELECT')
     OR pg_catalog.has_table_privilege('service_role', 'public.custody_policy_attestations', 'INSERT')
     OR pg_catalog.has_table_privilege('authenticated', 'public.custody_policy_attestations', 'SELECT')
     OR NOT EXISTS (
       SELECT 1 FROM pg_catalog.pg_class c
       WHERE c.oid = 'public.custody_policy_attestations'::regclass
         AND c.relowner = 'postgres'::regrole
         AND c.relrowsecurity IS TRUE
         AND c.relforcerowsecurity IS TRUE
     ) THEN
    RAISE EXCEPTION 'CUSTODY_POLICY_ATTESTATION_TABLE_ACL_POSTFLIGHT_FAILED';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_catalog.pg_proc p
    WHERE p.oid IN (
      'public.finalize_authoritative_custody_approval_reservation(text,text,text,text,integer,jsonb,text,text)'::regprocedure,
      'public.get_authoritative_custody_policy_attestation(text)'::regprocedure,
      'public.guard_custody_approval_reservation_transition()'::regprocedure,
      'public.guard_custody_policy_attestation_immutability()'::regprocedure
    )
      AND (
        p.proowner <> 'postgres'::regrole
        OR p.prosecdef IS DISTINCT FROM TRUE
        OR NOT (COALESCE(p.proconfig, ARRAY[]::text[]) @> ARRAY['search_path=""'])
      )
  ) THEN
    RAISE EXCEPTION 'CUSTODY_APPROVAL_TWO_PHASE_FUNCTION_SECURITY_POSTFLIGHT_FAILED';
  END IF;
END;
$postflight$;

COMMIT;