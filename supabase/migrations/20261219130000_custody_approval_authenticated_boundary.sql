-- Separate human administrator approval recording/revocation from the isolated attestor service role.
-- The attestor may read and atomically consume approvals, but cannot create or revoke them.

ALTER TABLE public.custody_operation_approvals
  ADD COLUMN IF NOT EXISTS revoked_by_user_id uuid REFERENCES auth.users(id) ON DELETE RESTRICT;

REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER
  ON TABLE public.custody_operation_approvals
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.custody_operation_approvals TO service_role;

REVOKE ALL ON FUNCTION public.record_authoritative_custody_approval(
  text, text, text, uuid, uuid, text, text, text, text, text, text, text, timestamptz, text, text, timestamptz
) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.revoke_authoritative_custody_approval(uuid, text)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.record_authoritative_custody_approval_authenticated(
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
  p_expires_at timestamptz DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $$
DECLARE
  v_actor uuid := auth.uid();
  v_claims jsonb := auth.jwt();
  v_iat bigint;
  v_exp bigint;
  v_session_id text;
  v_verified_at timestamptz;
BEGIN
  IF auth.role() IS DISTINCT FROM 'authenticated' OR v_actor IS NULL THEN
    RAISE EXCEPTION 'CUSTODY_APPROVAL_AUTHENTICATED_IDENTITY_REQUIRED' USING ERRCODE = '42501';
  END IF;
  IF COALESCE(v_claims->>'aal', '') <> 'aal2' THEN
    RAISE EXCEPTION 'CUSTODY_APPROVAL_AAL2_REQUIRED' USING ERRCODE = '42501';
  END IF;
  IF NOT public.is_active_admin_identity(v_actor) THEN
    RAISE EXCEPTION 'CUSTODY_APPROVAL_ADMIN_NOT_ACTIVE' USING ERRCODE = '42501';
  END IF;
  v_session_id := NULLIF(pg_catalog.btrim(COALESCE(v_claims->>'session_id', '')), '');
  IF v_session_id IS NULL OR pg_catalog.length(v_session_id) < 16 THEN
    RAISE EXCEPTION 'CUSTODY_APPROVAL_AAL2_SESSION_EVIDENCE_MISSING' USING ERRCODE = '42501';
  END IF;
  BEGIN
    v_iat := NULLIF(v_claims->>'iat', '')::bigint;
    v_exp := NULLIF(v_claims->>'exp', '')::bigint;
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'CUSTODY_APPROVAL_AAL2_TOKEN_TIME_INVALID' USING ERRCODE = '42501';
  END;
  IF v_iat IS NULL OR v_exp IS NULL
     OR v_iat > pg_catalog.date_part('epoch', pg_catalog.clock_timestamp())::bigint + 5
     OR v_iat < pg_catalog.date_part('epoch', pg_catalog.clock_timestamp() - interval '12 hours')::bigint
     OR v_exp <= pg_catalog.date_part('epoch', pg_catalog.clock_timestamp())::bigint THEN
    RAISE EXCEPTION 'CUSTODY_APPROVAL_AAL2_TOKEN_STALE_OR_EXPIRED' USING ERRCODE = '42501';
  END IF;
  v_verified_at := pg_catalog.to_timestamp(v_iat::double precision);
  RETURN public.record_authoritative_custody_approval(
    p_operation_id, p_operation_type, p_intent_digest, p_initiator_user_id, v_actor,
    p_asset_code, p_network_code, p_token_contract, p_source_address, p_destination_address,
    p_amount_base_units, p_max_fee_base_units, v_verified_at, 'supabase_aal2_jwt', pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_session_id, 'UTF8')), 'hex'), p_expires_at
  );
END
$$;

CREATE OR REPLACE FUNCTION public.revoke_authoritative_custody_approval_authenticated(
  p_approval_id uuid,
  p_reason text
) RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $$
DECLARE
  v_actor uuid := auth.uid();
  v_claims jsonb := auth.jwt();
  v_iat bigint;
  v_exp bigint;
  v_updated integer := 0;
BEGIN
  IF auth.role() IS DISTINCT FROM 'authenticated' OR v_actor IS NULL
     OR COALESCE(v_claims->>'aal', '') <> 'aal2' THEN
    RAISE EXCEPTION 'CUSTODY_APPROVAL_AAL2_REQUIRED' USING ERRCODE = '42501';
  END IF;
  IF NOT public.is_active_admin_identity(v_actor) THEN
    RAISE EXCEPTION 'CUSTODY_APPROVAL_ADMIN_NOT_ACTIVE' USING ERRCODE = '42501';
  END IF;
  BEGIN
    v_iat := NULLIF(v_claims->>'iat', '')::bigint;
    v_exp := NULLIF(v_claims->>'exp', '')::bigint;
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'CUSTODY_APPROVAL_AAL2_TOKEN_TIME_INVALID' USING ERRCODE = '42501';
  END;
  IF v_iat IS NULL OR v_exp IS NULL
     OR v_iat > pg_catalog.date_part('epoch', pg_catalog.clock_timestamp())::bigint + 5
     OR v_iat < pg_catalog.date_part('epoch', pg_catalog.clock_timestamp() - interval '12 hours')::bigint
     OR v_exp <= pg_catalog.date_part('epoch', pg_catalog.clock_timestamp())::bigint
     OR pg_catalog.length(COALESCE(v_claims->>'session_id', '')) < 16 THEN
    RAISE EXCEPTION 'CUSTODY_APPROVAL_AAL2_TOKEN_STALE_OR_EXPIRED' USING ERRCODE = '42501';
  END IF;
  UPDATE public.custody_operation_approvals
  SET revoked_at = pg_catalog.clock_timestamp(),
      revoked_reason = pg_catalog.left(COALESCE(NULLIF(pg_catalog.btrim(p_reason), ''), 'REVOKED_BY_ADMIN'), 250),
      revoked_by_user_id = v_actor
  WHERE id = p_approval_id AND revoked_at IS NULL AND consumed_at IS NULL;
  GET DIAGNOSTICS v_updated = ROW_COUNT;
  RETURN v_updated = 1;
END
$$;

REVOKE ALL ON FUNCTION public.record_authoritative_custody_approval_authenticated(
  text, text, text, uuid, text, text, text, text, text, text, text, timestamptz
) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.record_authoritative_custody_approval_authenticated(
  text, text, text, uuid, text, text, text, text, text, text, text, timestamptz
) TO authenticated;

REVOKE ALL ON FUNCTION public.revoke_authoritative_custody_approval_authenticated(uuid, text)
  FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.revoke_authoritative_custody_approval_authenticated(uuid, text)
  TO authenticated;

COMMENT ON FUNCTION public.record_authoritative_custody_approval_authenticated(
  text, text, text, uuid, text, text, text, text, text, text, text, timestamptz
) IS 'Records custody approval using auth.uid() and signed Supabase JWT AAL2/session claims; isolated attestor service role cannot invoke.';
COMMENT ON FUNCTION public.revoke_authoritative_custody_approval_authenticated(uuid, text)
  IS 'Revokes custody approval using auth.uid() and signed Supabase JWT AAL2/session claims; records revoking administrator.';