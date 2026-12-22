-- Non-destructive rollback helper for custody signer authorization migrations 20261219110000 through 20261219160000.
-- Removes the later executable authorization/attestation RPC path while preserving all
-- operation, approval, audit, and replay evidence. Historical evidence is never rewritten
-- or deleted; additive columns and widened status/event domains intentionally remain.
-- This helper does not touch the 20261219100000 base signer state or unrelated tables.

DROP FUNCTION IF EXISTS public.claim_custody_policy_attestor_request(uuid, text, text);
-- Preserve the short-lived replay table and its claims. The RPC is removed, and direct
-- access remains revoked; reapplying the forward migration safely restores the RPC.

DROP FUNCTION IF EXISTS public.load_authoritative_custody_withdrawal_limits(uuid, uuid);
DROP FUNCTION IF EXISTS public.revoke_authoritative_custody_approval_authenticated(uuid, text);
DROP FUNCTION IF EXISTS public.record_authoritative_custody_approval_authenticated(
  text, text, text, uuid, text, text, text, text, text, text, text, timestamptz
);
DROP FUNCTION IF EXISTS public.consume_authoritative_custody_approvals(
  text, text, text, text, uuid, text, text, text, text, text, text, text, numeric
);
DROP FUNCTION IF EXISTS public.revoke_authoritative_custody_approval(uuid, text);
DROP FUNCTION IF EXISTS public.record_authoritative_custody_approval(
  text, text, text, uuid, uuid, text, text, text, text, text, text, text, timestamptz, text, text, timestamptz
);

-- Keep approval records, their immutability trigger, and service-only read policy.
-- The RPC path is disabled, so no application role may mutate archived approvals.
ALTER TABLE public.custody_operation_approvals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.custody_operation_approvals FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.custody_operation_approvals FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.custody_operation_approvals TO service_role;

-- Remove only the later attestation gate and its executable state-machine functions.
DROP TRIGGER IF EXISTS trg_guard_custody_signer_ops_attestation_required ON public.custody_signer_operations;
DROP FUNCTION IF EXISTS public.guard_custody_signer_ops_attestation_required();
DROP FUNCTION IF EXISTS public.retire_interrupted_custody_signer_operations(text);
DROP FUNCTION IF EXISTS public.reserve_custody_signer_operation_v2(
  text, text, text, text, uuid, text, text, text, text, text, text, text, text, text, text, text, timestamptz, text, smallint, text, text
);
DROP FUNCTION IF EXISTS public.check_custody_signer_durable_state_ready();

-- Keep attestation metadata, unique indexes, and expanded status/event domains as
-- non-destructive schema remnants. In particular, never disable the append-only audit
-- trigger and never UPDATE or DELETE historical custody audit events or operation rows.

DO $$
BEGIN
  IF pg_catalog.to_regprocedure('public.reserve_custody_signer_operation(text,text,text,text,uuid,text,text,text,text,text,text,text,text,text,text,text,timestamptz,text,smallint)') IS NOT NULL THEN
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.reserve_custody_signer_operation(text,text,text,text,uuid,text,text,text,text,text,text,text,text,text,text,text,timestamptz,text,smallint) TO service_role';
  END IF;
END
$$;