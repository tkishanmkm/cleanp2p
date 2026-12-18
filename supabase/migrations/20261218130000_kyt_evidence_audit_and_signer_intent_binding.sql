-- Stage 6: Extended PublicAML KYT Evidence Audit, Reorg Block-Hash Binding,
-- and Custody Signer Intent / Fresh-KYT Enforcement Boundary.
-- Strictly additive & idempotent on top of 20261217130000_publicaml_kyt_audit_and_deposit_credit_gate.sql.

ALTER TABLE IF EXISTS public.onchain_deposits
  ADD COLUMN IF NOT EXISTS block_hash text;

ALTER TABLE IF EXISTS public.deposits
  ADD COLUMN IF NOT EXISTS block_hash text;

ALTER TABLE public.onchain_kyt_screenings
  ADD COLUMN IF NOT EXISTS canonical_outcome text,
  ADD COLUMN IF NOT EXISTS policy_version text,
  ADD COLUMN IF NOT EXISTS provider_contract_version text,
  ADD COLUMN IF NOT EXISTS raw_response_sha256 text,
  ADD COLUMN IF NOT EXISTS sanitized_evidence jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS risk_path_status text,
  ADD COLUMN IF NOT EXISTS warnings text[] NOT NULL DEFAULT ARRAY[]::text[],
  ADD COLUMN IF NOT EXISTS partial_evidence boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS deprecated_endpoint_detected boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS participant_addresses text[] NOT NULL DEFAULT ARRAY[]::text[],
  ADD COLUMN IF NOT EXISTS block_hash text,
  ADD COLUMN IF NOT EXISTS token_contract text,
  ADD COLUMN IF NOT EXISTS expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS idempotency_key text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'onchain_kyt_screenings_canonical_outcome_check'
      AND conrelid = 'public.onchain_kyt_screenings'::regclass
  ) THEN
    ALTER TABLE public.onchain_kyt_screenings
      ADD CONSTRAINT onchain_kyt_screenings_canonical_outcome_check
      CHECK (
        canonical_outcome IS NULL
        OR canonical_outcome IN ('APPROVED', 'REVIEW', 'BLOCKED', 'UNAVAILABLE')
      );
  END IF;
END
$$;

CREATE UNIQUE INDEX IF NOT EXISTS idx_onchain_kyt_screenings_idempotency_key
  ON public.onchain_kyt_screenings (idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_onchain_kyt_screenings_op_block_hash
  ON public.onchain_kyt_screenings (operation_type, operation_id, block_hash, evaluated_at DESC);

-- Additive Stage 6 trigger enforcing block-hash reorg invalidation, evidence expiry,
-- and canonical_outcome='APPROVED' consistency on top of the existing 20261217130000 KYT trigger.
CREATE OR REPLACE FUNCTION public.guard_onchain_deposit_credit_stage6_reorg_and_expiry()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
DECLARE
  v_row_json jsonb;
  v_block_hash text;
  v_tx_hash text;
  v_block_num bigint;
  v_dest text;
  v_valid_stage6 boolean := false;
BEGIN
  IF TG_TABLE_NAME = 'onchain_deposits' THEN
    IF NEW.status NOT IN ('CONFIRMED', 'CREDITED') THEN
      RETURN NEW;
    END IF;
    v_row_json := to_jsonb(NEW);
    v_block_hash := NULLIF(BTRIM(COALESCE(v_row_json->>'block_hash', '')), '');
    v_tx_hash := LOWER(BTRIM(COALESCE(NEW.tx_hash, '')));
    v_block_num := NEW.block_number;
    v_dest := BTRIM(COALESCE(NEW.to_address, NEW.address, ''));

    SELECT EXISTS (
      SELECT 1
      FROM public.onchain_kyt_screenings s
      WHERE s.operation_type = 'deposit'
        AND s.operation_id = NEW.id
        AND s.user_id = NEW.user_id
        AND s.provider_name = 'publicaml'
        AND s.decision = 'APPROVED'
        AND (s.canonical_outcome IS NULL OR s.canonical_outcome = 'APPROVED')
        AND LOWER(BTRIM(COALESCE(s.tx_hash, ''))) = v_tx_hash
        AND (v_block_num IS NULL OR s.transaction_block_number = v_block_num)
        AND (v_dest = '' OR s.transaction_focus_address = v_dest)
        AND s.evaluated_at >= now() - interval '15 minutes'
        AND (s.expires_at IS NULL OR s.expires_at >= now())
        AND (
          s.block_hash IS NULL
          OR v_block_hash IS NULL
          OR LOWER(s.block_hash) = LOWER(v_block_hash)
        )
    ) INTO v_valid_stage6;

    IF NOT v_valid_stage6 THEN
      RAISE EXCEPTION 'STAGE6_KYT_BLOCK_HASH_OR_EXPIRY_GATE_FAILED'
        USING ERRCODE = 'P0001';
    END IF;
  ELSIF TG_TABLE_NAME = 'deposits' THEN
    IF NEW.status NOT IN ('confirmed', 'credited') THEN
      RETURN NEW;
    END IF;
    v_row_json := to_jsonb(NEW);
    v_block_hash := NULLIF(BTRIM(COALESCE(v_row_json->>'block_hash', '')), '');
    v_tx_hash := LOWER(BTRIM(COALESCE(NEW.tx_hash, '')));
    v_block_num := NEW.block_number;
    v_dest := BTRIM(COALESCE(NEW.to_address, ''));

    SELECT EXISTS (
      SELECT 1
      FROM public.onchain_kyt_screenings s
      WHERE s.operation_type = 'deposit'
        AND s.user_id = NEW.user_id
        AND s.provider_name = 'publicaml'
        AND s.decision = 'APPROVED'
        AND (s.canonical_outcome IS NULL OR s.canonical_outcome = 'APPROVED')
        AND LOWER(BTRIM(COALESCE(s.tx_hash, ''))) = v_tx_hash
        AND (v_block_num IS NULL OR s.transaction_block_number = v_block_num)
        AND (v_dest = '' OR s.transaction_focus_address = v_dest)
        AND s.evaluated_at >= now() - interval '15 minutes'
        AND (s.expires_at IS NULL OR s.expires_at >= now())
        AND (
          s.block_hash IS NULL
          OR v_block_hash IS NULL
          OR LOWER(s.block_hash) = LOWER(v_block_hash)
        )
    ) INTO v_valid_stage6;

    IF NOT v_valid_stage6 THEN
      RAISE EXCEPTION 'STAGE6_KYT_BLOCK_HASH_OR_EXPIRY_GATE_FAILED'
        USING ERRCODE = 'P0001';
    END IF;
  END IF;

  RETURN NEW;
END
$$;

REVOKE ALL ON FUNCTION public.guard_onchain_deposit_credit_stage6_reorg_and_expiry() FROM PUBLIC, anon, authenticated;

DO $$
BEGIN
  IF to_regclass('public.onchain_deposits') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS trg_guard_onchain_deposit_credit_stage6_reorg ON public.onchain_deposits;
    CREATE TRIGGER trg_guard_onchain_deposit_credit_stage6_reorg
      BEFORE INSERT OR UPDATE ON public.onchain_deposits
      FOR EACH ROW
      EXECUTE FUNCTION public.guard_onchain_deposit_credit_stage6_reorg_and_expiry();
  END IF;

  IF to_regclass('public.deposits') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS trg_guard_deposits_credit_stage6_reorg ON public.deposits;
    CREATE TRIGGER trg_guard_deposits_credit_stage6_reorg
      BEFORE INSERT OR UPDATE ON public.deposits
      FOR EACH ROW
      EXECUTE FUNCTION public.guard_onchain_deposit_credit_stage6_reorg_and_expiry();
  END IF;
END
$$;

-- Durable Custody Signer Intent & KYT Binding Audit Ledger
CREATE TABLE IF NOT EXISTS public.custody_signer_operations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id text NOT NULL UNIQUE,
  operation_id text NOT NULL,
  idempotency_key text NOT NULL UNIQUE,
  operation_type text NOT NULL CHECK (
    operation_type IN (
      'WITHDRAWAL',
      'SWEEP',
      'GAS_FUNDING',
      'RESOURCE_DELEGATION',
      'RESOURCE_UNDELEGATION'
    )
  ),
  user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  network_code text NOT NULL CHECK (network_code IN ('BTC', 'LTC', 'ERC20', 'BEP20', 'TRC20')),
  asset_code text NOT NULL CHECK (asset_code IN ('BTC', 'LTC', 'ETH', 'BNB', 'TRX', 'USDT')),
  token_contract text,
  source_address text NOT NULL,
  destination_address text NOT NULL,
  amount_base_units text NOT NULL,
  max_fee_base_units text NOT NULL,
  intent_digest text NOT NULL,
  key_id text NOT NULL,
  signer_provider text NOT NULL,
  kyt_screening_id uuid NOT NULL REFERENCES public.onchain_kyt_screenings(id) ON DELETE RESTRICT,
  tx_hash text,
  status text NOT NULL DEFAULT 'SIGNED' CHECK (
    status IN ('SIGNED', 'BROADCASTED', 'CONFIRMED', 'REJECTED', 'FAILED')
  ),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  CONSTRAINT custody_signer_operations_op_digest_uniq UNIQUE (operation_id, intent_digest)
);

CREATE INDEX IF NOT EXISTS idx_custody_signer_operations_op_id
  ON public.custody_signer_operations (operation_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_custody_signer_operations_kyt_id
  ON public.custody_signer_operations (kyt_screening_id);

ALTER TABLE public.custody_signer_operations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.custody_signer_operations FORCE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.custody_signer_operations FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.custody_signer_operations TO service_role;

DROP POLICY IF EXISTS custody_signer_operations_service_only ON public.custody_signer_operations;
CREATE POLICY custody_signer_operations_service_only
  ON public.custody_signer_operations
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

CREATE OR REPLACE FUNCTION public.guard_custody_signer_operation_requires_fresh_approved_kyt()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
DECLARE
  v_kyt_valid boolean := false;
BEGIN
  -- Keep Litecoin strictly blocked at the signing persistence boundary.
  IF UPPER(COALESCE(NEW.network_code, '')) = 'LTC' OR UPPER(COALESCE(NEW.asset_code, '')) = 'LTC' THEN
    RAISE EXCEPTION 'LTC_CUSTODY_SIGNING_DISABLED'
      USING ERRCODE = 'P0001';
  END IF;

  IF NEW.expires_at IS NULL OR NEW.expires_at <= now() THEN
    RAISE EXCEPTION 'CUSTODY_SIGNER_INTENT_EXPIRED'
      USING ERRCODE = 'P0001';
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public.onchain_kyt_screenings s
    WHERE s.id = NEW.kyt_screening_id
      AND s.provider_name = 'publicaml'
      AND s.decision = 'APPROVED'
      AND (s.canonical_outcome IS NULL OR s.canonical_outcome = 'APPROVED')
      AND s.evaluated_at >= now() - interval '15 minutes'
      AND (s.expires_at IS NULL OR s.expires_at >= now())
      AND (
        UPPER(COALESCE(s.network_code, '')) = UPPER(NEW.network_code)
        OR (UPPER(NEW.network_code) = 'ERC20' AND UPPER(COALESCE(s.network_code, '')) = 'ETH')
        OR (UPPER(NEW.network_code) = 'BEP20' AND UPPER(COALESCE(s.network_code, '')) IN ('BSC', 'BNB'))
        OR (UPPER(NEW.network_code) = 'TRC20' AND UPPER(COALESCE(s.network_code, '')) = 'TRON')
      )
      AND (
        NEW.operation_type <> 'WITHDRAWAL'
        OR EXISTS (
          SELECT 1
          FROM unnest(COALESCE(s.counterparty_addresses, ARRAY[]::text[])) AS cp(addr)
          WHERE (
            UPPER(NEW.network_code) IN ('ERC20', 'BEP20')
            AND LOWER(BTRIM(cp.addr)) = LOWER(BTRIM(NEW.destination_address))
          ) OR (
            UPPER(NEW.network_code) NOT IN ('ERC20', 'BEP20')
            AND BTRIM(cp.addr) = BTRIM(NEW.destination_address)
          )
        )
      )
  ) INTO v_kyt_valid;

  IF NOT v_kyt_valid THEN
    RAISE EXCEPTION 'CUSTODY_SIGNER_KYT_GATE_FAILED'
      USING ERRCODE = 'P0001';
  END IF;

  RETURN NEW;
END
$$;

REVOKE ALL ON FUNCTION public.guard_custody_signer_operation_requires_fresh_approved_kyt() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_guard_custody_signer_ops_fresh_approved_kyt ON public.custody_signer_operations;
CREATE TRIGGER trg_guard_custody_signer_ops_fresh_approved_kyt
  BEFORE INSERT ON public.custody_signer_operations
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_custody_signer_operation_requires_fresh_approved_kyt();
