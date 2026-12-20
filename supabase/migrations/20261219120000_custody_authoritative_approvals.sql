-- Authoritative Server-Side Custody Operation Approvals & AAL2 Evidence Persistence
-- Eliminates caller-supplied self-asserted `verifiedApprovals` or `approvalsRequired = 0`.
-- All SECURITY DEFINER functions use search_path = pg_catalog, public with service_role-only grants.

CREATE TABLE IF NOT EXISTS public.custody_operation_approvals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  operation_id text NOT NULL,
  operation_type text NOT NULL CHECK (
    operation_type IN (
      'WITHDRAWAL',
      'SWEEP',
      'GAS_FUNDING',
      'RESOURCE_DELEGATION',
      'RESOURCE_UNDELEGATION'
    )
  ),
  intent_digest text NOT NULL CHECK (intent_digest ~ '^[0-9a-f]{64}$'),
  initiator_user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  approver_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  approver_role text NOT NULL,
  asset_code text NOT NULL,
  network_code text NOT NULL CHECK (network_code IN ('BTC', 'ERC20', 'BEP20', 'TRC20')),
  token_contract text,
  source_address text NOT NULL,
  destination_address text NOT NULL,
  amount_base_units text NOT NULL,
  max_fee_base_units text NOT NULL,
  aal2_verified_at timestamptz NOT NULL,
  aal2_evidence_method text NOT NULL CHECK (
    aal2_evidence_method IN ('supabase_aal2_jwt', 'admin_2fa_hmac_session')
  ),
  aal2_evidence_ref text NOT NULL CHECK (pg_catalog.length(pg_catalog.btrim(aal2_evidence_ref)) >= 16),
  approval_digest text NOT NULL CHECK (approval_digest ~ '^[0-9a-f]{64}$'),
  approved_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  revoked_reason text,
  revoked_by_user_id uuid REFERENCES auth.users(id) ON DELETE RESTRICT,
  consumed_at timestamptz,
  consumed_by_attestation_id text,
  CONSTRAINT custody_operation_approvals_no_self_approval CHECK (
    initiator_user_id IS NULL OR initiator_user_id <> approver_user_id
  ),
  CONSTRAINT custody_operation_approvals_unique_approver UNIQUE (
    operation_id,
    intent_digest,
    approver_user_id
  )
);

-- The immutability trigger created below reads this nullable revocation actor.
-- Add it here (not only in the next migration) so the trigger is valid immediately.
ALTER TABLE public.custody_operation_approvals
  ADD COLUMN IF NOT EXISTS revoked_by_user_id uuid REFERENCES auth.users(id) ON DELETE RESTRICT;

CREATE INDEX IF NOT EXISTS idx_custody_operation_approvals_op_digest
  ON public.custody_operation_approvals (operation_id, intent_digest)
  WHERE revoked_at IS NULL AND consumed_at IS NULL;

ALTER TABLE public.custody_operation_approvals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.custody_operation_approvals FORCE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.custody_operation_approvals FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.custody_operation_approvals TO service_role;

DROP POLICY IF EXISTS custody_operation_approvals_service_only ON public.custody_operation_approvals;
CREATE POLICY custody_operation_approvals_service_only
  ON public.custody_operation_approvals
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

CREATE OR REPLACE FUNCTION public.guard_custody_operation_approvals_immutability()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'CUSTODY_APPROVAL_DELETE_FORBIDDEN'
      USING ERRCODE = 'P0001';
  END IF;

  IF NEW.id <> OLD.id
     OR NEW.operation_id <> OLD.operation_id
     OR NEW.operation_type <> OLD.operation_type
     OR NEW.intent_digest <> OLD.intent_digest
     OR NEW.initiator_user_id IS DISTINCT FROM OLD.initiator_user_id
     OR NEW.approver_user_id <> OLD.approver_user_id
     OR NEW.approver_role <> OLD.approver_role
     OR NEW.asset_code <> OLD.asset_code
     OR NEW.network_code <> OLD.network_code
     OR NEW.token_contract IS DISTINCT FROM OLD.token_contract
     OR NEW.source_address <> OLD.source_address
     OR NEW.destination_address <> OLD.destination_address
     OR NEW.amount_base_units <> OLD.amount_base_units
     OR NEW.max_fee_base_units <> OLD.max_fee_base_units
     OR NEW.aal2_verified_at <> OLD.aal2_verified_at
     OR NEW.aal2_evidence_method <> OLD.aal2_evidence_method
     OR NEW.aal2_evidence_ref <> OLD.aal2_evidence_ref
     OR NEW.approval_digest <> OLD.approval_digest
     OR NEW.approved_at <> OLD.approved_at
     OR NEW.expires_at <> OLD.expires_at THEN
    RAISE EXCEPTION 'CUSTODY_APPROVAL_IMMUTABLE_FIELDS'
      USING ERRCODE = 'P0001';
  END IF;

  IF NEW.revoked_by_user_id IS DISTINCT FROM OLD.revoked_by_user_id AND OLD.revoked_by_user_id IS NOT NULL THEN
    RAISE EXCEPTION 'CUSTODY_APPROVAL_REVOKER_IMMUTABLE' USING ERRCODE = 'P0001';
  END IF;

  IF NEW.revoked_by_user_id IS NOT NULL AND NEW.revoked_at IS NULL THEN
    RAISE EXCEPTION 'CUSTODY_APPROVAL_REVOKER_REQUIRES_REVOCATION' USING ERRCODE = 'P0001';
  END IF;

  IF OLD.revoked_at IS NOT NULL OR OLD.consumed_at IS NOT NULL THEN
    RAISE EXCEPTION 'CUSTODY_APPROVAL_ALREADY_FINALIZED'
      USING ERRCODE = 'P0001';
  END IF;

  RETURN NEW;
END
$$;

REVOKE ALL ON FUNCTION public.guard_custody_operation_approvals_immutability() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_guard_custody_operation_approvals_immutability ON public.custody_operation_approvals;
CREATE TRIGGER trg_guard_custody_operation_approvals_immutability
  BEFORE UPDATE OR DELETE ON public.custody_operation_approvals
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_custody_operation_approvals_immutability();

-- Records one verified non-support admin approval backed by database active-admin state and verified AAL2 evidence.
CREATE OR REPLACE FUNCTION public.record_authoritative_custody_approval(
  p_operation_id text,
  p_operation_type text,
  p_intent_digest text,
  p_initiator_user_id uuid,
  p_approver_user_id uuid,
  p_asset_code text,
  p_network_code text,
  p_token_contract text,
  p_source_address text,
  p_destination_address text,
  p_amount_base_units text,
  p_max_fee_base_units text,
  p_aal2_verified_at timestamptz,
  p_aal2_evidence_method text,
  p_aal2_evidence_ref text,
  p_expires_at timestamptz DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_profile public.profiles%ROWTYPE;
  v_role text;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_digest text := pg_catalog.lower(pg_catalog.btrim(COALESCE(p_intent_digest, '')));
  v_approval_digest text;
  -- Admin approval is short-lived even when a client supplies a later expiry.
  v_exp timestamptz := LEAST(
    COALESCE(p_expires_at, v_now + interval '15 minutes'),
    v_now + interval '15 minutes'
  );
  v_row public.custody_operation_approvals%ROWTYPE;
BEGIN
  IF p_approver_user_id IS NULL THEN
    RAISE EXCEPTION 'CUSTODY_APPROVAL_ADMIN_REQUIRED' USING ERRCODE = 'P0001';
  END IF;

  IF p_initiator_user_id IS NOT NULL AND p_initiator_user_id = p_approver_user_id THEN
    RAISE EXCEPTION 'CUSTODY_APPROVAL_SELF_APPROVAL_FORBIDDEN' USING ERRCODE = 'P0001';
  END IF;

  -- Serialize with configure_support_admin so a grant cannot change concurrently
  -- between the support-role check and durable approval insertion.
  PERFORM public.acquire_support_admin_actor_lock(p_approver_user_id);

  IF NOT public.is_active_full_admin_actor(p_approver_user_id) THEN
    RAISE EXCEPTION 'CUSTODY_APPROVAL_ADMIN_NOT_ACTIVE' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_profile FROM public.profiles WHERE id = p_approver_user_id;
  v_role := pg_catalog.lower(pg_catalog.btrim(COALESCE(v_profile.role::text, '')));

  IF EXISTS (
    SELECT 1
    FROM public.support_admin_grants AS g
    WHERE g.user_id = p_approver_user_id
      AND g.is_enabled IS TRUE
  ) THEN
    RAISE EXCEPTION 'CUSTODY_APPROVAL_ROLE_UNAUTHORIZED' USING ERRCODE = '42501';
  END IF;

  IF p_aal2_verified_at IS NULL
     OR p_aal2_verified_at > pg_catalog.clock_timestamp() + interval '5 seconds'
     OR p_aal2_verified_at < pg_catalog.clock_timestamp() - interval '12 hours' THEN
    RAISE EXCEPTION 'CUSTODY_APPROVAL_AAL2_STALE_OR_INVALID' USING ERRCODE = '42501';
  END IF;

  IF v_exp <= pg_catalog.clock_timestamp() THEN
    RAISE EXCEPTION 'CUSTODY_APPROVAL_EXPIRY_INVALID' USING ERRCODE = 'P0001';
  END IF;

  v_approval_digest := pg_catalog.encode(
    pg_catalog.sha256(
      pg_catalog.convert_to(
        pg_catalog.concat_ws(
          '|',
          'wayones-approval-v1',
          pg_catalog.btrim(p_operation_id),
          p_operation_type,
          v_digest,
          p_approver_user_id::text,
          pg_catalog.upper(pg_catalog.btrim(p_asset_code)),
          pg_catalog.upper(pg_catalog.btrim(p_network_code)),
          pg_catalog.btrim(p_destination_address),
          pg_catalog.btrim(p_amount_base_units),
          pg_catalog.btrim(p_max_fee_base_units),
          p_aal2_evidence_method,
          pg_catalog.btrim(p_aal2_evidence_ref)
        ),
        'UTF8'
      )
    ),
    'hex'
  );

  INSERT INTO public.custody_operation_approvals (
    operation_id, operation_type, intent_digest, initiator_user_id, approver_user_id,
    approver_role, asset_code, network_code, token_contract, source_address,
    destination_address, amount_base_units, max_fee_base_units, aal2_verified_at,
    aal2_evidence_method, aal2_evidence_ref, approval_digest, expires_at
  ) VALUES (
    pg_catalog.btrim(p_operation_id), p_operation_type, v_digest, p_initiator_user_id, p_approver_user_id,
    CASE WHEN v_role = '' THEN 'admin' ELSE v_role END,
    pg_catalog.upper(pg_catalog.btrim(p_asset_code)),
    pg_catalog.upper(pg_catalog.btrim(p_network_code)),
    NULLIF(pg_catalog.btrim(COALESCE(p_token_contract, '')), ''),
    pg_catalog.btrim(p_source_address),
    pg_catalog.btrim(p_destination_address),
    pg_catalog.btrim(p_amount_base_units),
    pg_catalog.btrim(p_max_fee_base_units),
    p_aal2_verified_at,
    p_aal2_evidence_method,
    pg_catalog.btrim(p_aal2_evidence_ref),
    v_approval_digest,
    v_exp
  )
  RETURNING * INTO v_row;

  RETURN pg_catalog.jsonb_build_object(
    'approval_id', v_row.id,
    'approver_id', v_row.approver_user_id,
    'approver_role', v_row.approver_role,
    'approval_digest', v_row.approval_digest,
    'aal2_verified_at', v_row.aal2_verified_at
  );
END
$$;

CREATE OR REPLACE FUNCTION public.revoke_authoritative_custody_approval(
  p_approval_id uuid,
  p_reason text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_updated integer := 0;
BEGIN
  UPDATE public.custody_operation_approvals
  SET revoked_at = pg_catalog.clock_timestamp(),
      revoked_reason = LEFT(COALESCE(NULLIF(pg_catalog.btrim(p_reason), ''), 'REVOKED_BY_ADMIN'), 250)
  WHERE id = p_approval_id
    AND revoked_at IS NULL
    AND consumed_at IS NULL;
  GET DIAGNOSTICS v_updated = ROW_COUNT;
  RETURN v_updated = 1;
END
$$;

-- Authoritatively computes required approvals from platform_settings + policy,
-- validates & locks matching unconsumed/unrevoked/unexpired admin approvals with active-admin & AAL2 checks,
-- marks them consumed atomically for `p_attestation_id`, and returns VerifiedAdminApprovalClaim[] JSON.
CREATE OR REPLACE FUNCTION public.consume_authoritative_custody_approvals(
  p_attestation_id text,
  p_operation_id text,
  p_operation_type text,
  p_intent_digest text,
  p_initiator_user_id uuid,
  p_asset_code text,
  p_network_code text,
  p_token_contract text,
  p_source_address text,
  p_destination_address text,
  p_amount_base_units text,
  p_max_fee_base_units text,
  p_usd_amount numeric DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_dual_threshold numeric;
  v_required integer := 1;
  v_claims jsonb := '[]'::jsonb;
  v_matched integer := 0;
  v_rec record;
  v_norm_net text := pg_catalog.upper(pg_catalog.btrim(COALESCE(p_network_code, '')));
  v_is_evm boolean := (pg_catalog.upper(pg_catalog.btrim(COALESCE(p_network_code, ''))) IN ('ERC20', 'BEP20'));
BEGIN
  IF NULLIF(pg_catalog.btrim(COALESCE(p_attestation_id, '')), '') IS NULL THEN
    RAISE EXCEPTION 'CUSTODY_APPROVAL_ATTESTATION_ID_REQUIRED' USING ERRCODE = 'P0001';
  END IF;

  -- Load the canonical singleton threshold under a row lock. Missing,
  -- null or invalid governance must never fall back to a permissive default.
  SELECT ps.withdrawal_approval_threshold_usd
  INTO v_dual_threshold
  FROM public.platform_settings ps
  WHERE ps.id = 1
  FOR SHARE;

  IF NOT FOUND OR v_dual_threshold IS NULL OR v_dual_threshold <= 0 THEN
    RAISE EXCEPTION 'CUSTODY_APPROVAL_THRESHOLD_UNAVAILABLE' USING ERRCODE = 'P0001';
  END IF;

  IF p_usd_amount IS NULL OR p_usd_amount <= 0 OR p_usd_amount >= v_dual_threshold THEN
    v_required := 2;
  ELSE
    v_required := 1;
  END IF;

  FOR v_rec IN
    SELECT a.*
    FROM public.custody_operation_approvals a
    WHERE a.operation_id = pg_catalog.btrim(p_operation_id)
      AND a.operation_type = p_operation_type
      AND pg_catalog.lower(a.intent_digest) = pg_catalog.lower(pg_catalog.btrim(p_intent_digest))
      AND pg_catalog.upper(a.asset_code) = pg_catalog.upper(pg_catalog.btrim(p_asset_code))
      AND pg_catalog.upper(a.network_code) = v_norm_net
      AND COALESCE(pg_catalog.lower(pg_catalog.btrim(a.token_contract)), '') = COALESCE(pg_catalog.lower(pg_catalog.btrim(p_token_contract)), '')
      AND (
        (v_is_evm AND pg_catalog.lower(a.source_address) = pg_catalog.lower(pg_catalog.btrim(p_source_address)))
        OR (NOT v_is_evm AND a.source_address = pg_catalog.btrim(p_source_address))
      )
      AND (
        (v_is_evm AND pg_catalog.lower(a.destination_address) = pg_catalog.lower(pg_catalog.btrim(p_destination_address)))
        OR (NOT v_is_evm AND a.destination_address = pg_catalog.btrim(p_destination_address))
      )
      AND a.amount_base_units = pg_catalog.btrim(p_amount_base_units)
      AND a.max_fee_base_units = pg_catalog.btrim(p_max_fee_base_units)
      AND (p_initiator_user_id IS NULL OR a.approver_user_id <> p_initiator_user_id)
      AND (a.initiator_user_id IS NULL OR a.approver_user_id <> a.initiator_user_id)
      AND a.revoked_at IS NULL
      AND a.consumed_at IS NULL
      AND a.expires_at > pg_catalog.clock_timestamp()
      AND a.aal2_verified_at >= pg_catalog.clock_timestamp() - interval '12 hours'
      AND a.aal2_verified_at <= pg_catalog.clock_timestamp() + interval '5 seconds'
      AND NOT EXISTS (
        SELECT 1
        FROM public.support_admin_grants AS support_grant
        WHERE support_grant.user_id = a.approver_user_id
          AND support_grant.is_enabled IS TRUE
      )
      AND public.is_active_full_admin_actor(a.approver_user_id)
    ORDER BY a.approved_at ASC
    FOR UPDATE OF a
  LOOP
    EXIT WHEN v_matched >= v_required;

    -- Serialize with configure_support_admin, then recheck the grant after
    -- obtaining the same transaction-scoped actor lock.
    PERFORM public.acquire_support_admin_actor_lock(v_rec.approver_user_id);
    IF EXISTS (
      SELECT 1
      FROM public.support_admin_grants AS support_grant
      WHERE support_grant.user_id = v_rec.approver_user_id
        AND support_grant.is_enabled IS TRUE
    ) OR NOT public.is_active_full_admin_actor(v_rec.approver_user_id) THEN
      CONTINUE;
    END IF;

    UPDATE public.custody_operation_approvals
    SET consumed_at = pg_catalog.clock_timestamp(),
        consumed_by_attestation_id = pg_catalog.btrim(p_attestation_id)
    WHERE id = v_rec.id;

    v_claims := v_claims || pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'approverId', v_rec.approver_user_id::text,
        'role', v_rec.approver_role,
        'approvalRecordId', v_rec.id::text,
        'aal2SessionVerifiedAtIso', pg_catalog.to_char(v_rec.aal2_verified_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
        'approvalDigest', v_rec.approval_digest
      )
    );
    v_matched := v_matched + 1;
  END LOOP;

  IF v_matched < v_required THEN
    RAISE EXCEPTION 'POLICY_ATTESTOR_AUTHORITATIVE_APPROVALS_INSUFFICIENT:required_%_matched_%', v_required, v_matched
      USING ERRCODE = 'P0001';
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'approvalsRequired', v_required,
    'approvedBy', v_claims
  );
END
$$;

REVOKE ALL ON FUNCTION public.record_authoritative_custody_approval(
  text, text, text, uuid, uuid, text, text, text, text, text, text, text, timestamptz, text, text, timestamptz
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_authoritative_custody_approval(
  text, text, text, uuid, uuid, text, text, text, text, text, text, text, timestamptz, text, text, timestamptz
) TO service_role;

REVOKE ALL ON FUNCTION public.revoke_authoritative_custody_approval(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.revoke_authoritative_custody_approval(uuid, text) TO service_role;

REVOKE ALL ON FUNCTION public.consume_authoritative_custody_approvals(
  text, text, text, text, uuid, text, text, text, text, text, text, text, numeric
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_authoritative_custody_approvals(
  text, text, text, text, uuid, text, text, text, text, text, text, text, numeric
) TO service_role;
