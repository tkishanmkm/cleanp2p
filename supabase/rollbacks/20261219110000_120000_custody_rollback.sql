-- Verified transactional rollback helper for custody signer remediation migrations 20261219110000 through 20261219160000.
-- Reverses the complete custody signer authorization chain cleanly.
-- without touching 20261219100000 base state or unrelated tables.

DROP FUNCTION IF EXISTS public.claim_custody_policy_attestor_request(uuid, text, text);
DROP TABLE IF EXISTS public.custody_policy_attestor_requests;
DROP FUNCTION IF EXISTS public.load_authoritative_custody_withdrawal_limits(uuid, uuid);
DROP FUNCTION IF EXISTS public.revoke_authoritative_custody_approval_authenticated(uuid, text);
DROP FUNCTION IF EXISTS public.record_authoritative_custody_approval_authenticated(
  text, text, text, uuid, text, text, text, text, text, text, text, timestamptz
);DROP TRIGGER IF EXISTS trg_guard_custody_operation_approvals_immutability ON public.custody_operation_approvals;
DROP FUNCTION IF EXISTS public.consume_authoritative_custody_approvals(
  text, text, text, text, uuid, text, text, text, text, text, text, text, numeric
);
DROP FUNCTION IF EXISTS public.revoke_authoritative_custody_approval(uuid, text);
DROP FUNCTION IF EXISTS public.record_authoritative_custody_approval(
  text, text, text, uuid, uuid, text, text, text, text, text, text, text, timestamptz, text, text, timestamptz
);
DROP FUNCTION IF EXISTS public.guard_custody_operation_approvals_immutability();
DROP POLICY IF EXISTS custody_operation_approvals_service_only ON public.custody_operation_approvals;
DROP TABLE IF EXISTS public.custody_operation_approvals;

DROP TRIGGER IF EXISTS trg_guard_custody_signer_ops_attestation_required ON public.custody_signer_operations;
DROP FUNCTION IF EXISTS public.guard_custody_signer_ops_attestation_required();
DROP FUNCTION IF EXISTS public.retire_interrupted_custody_signer_operations(text);
DROP FUNCTION IF EXISTS public.reserve_custody_signer_operation_v2(
  text, text, text, text, uuid, text, text, text, text, text, text, text, text, text, text, text, timestamptz, text, smallint, text, text
);
DROP FUNCTION IF EXISTS public.check_custody_signer_durable_state_ready();

DROP INDEX IF EXISTS public.idx_custody_signer_operations_attestation_id;
ALTER TABLE public.custody_signer_operations
  DROP COLUMN IF EXISTS attestation_id,
  DROP COLUMN IF EXISTS attestor_key_id;

UPDATE public.custody_signer_operations
SET status = 'FAILED',
    failure_reason = COALESCE(failure_reason, 'ROLLED_BACK_FROM_' || status)
WHERE status IN ('EXPIRED', 'RETIRED');

ALTER TABLE public.custody_signer_operations
  DROP CONSTRAINT IF EXISTS custody_signer_operations_status_check;
ALTER TABLE public.custody_signer_operations
  ADD CONSTRAINT custody_signer_operations_status_check
  CHECK (status IN ('RESERVED', 'SIGNING', 'SIGNED', 'BROADCASTED', 'CONFIRMED', 'REJECTED', 'FAILED'));

ALTER TABLE public.custody_signer_audit_events
  DISABLE TRIGGER trg_prevent_custody_signer_audit_mutation;
UPDATE public.custody_signer_audit_events
SET event_type = 'FAILED'
WHERE event_type IN ('EXPIRED', 'RETIRED', 'ATTESTATION_VERIFIED');
ALTER TABLE public.custody_signer_audit_events
  ENABLE TRIGGER trg_prevent_custody_signer_audit_mutation;

ALTER TABLE public.custody_signer_audit_events
  DROP CONSTRAINT IF EXISTS custody_signer_audit_events_event_type_check;
ALTER TABLE public.custody_signer_audit_events
  ADD CONSTRAINT custody_signer_audit_events_event_type_check
  CHECK (event_type IN ('RESERVED', 'IDEMPOTENT_REPLAY', 'SIGNING_STARTED', 'SIGNED', 'BROADCASTED', 'CONFIRMED', 'REJECTED', 'FAILED'));

DO $$
BEGIN
  IF pg_catalog.to_regprocedure('public.reserve_custody_signer_operation(text,text,text,text,uuid,text,text,text,text,text,text,text,text,text,text,text,timestamptz,text,smallint)') IS NOT NULL THEN
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.reserve_custody_signer_operation(text,text,text,text,uuid,text,text,text,text,text,text,text,text,text,text,text,timestamptz,text,smallint) TO service_role';
  END IF;
END
$$;
