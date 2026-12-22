BEGIN;

-- Refuse to rewrite an unexpected production function or incomplete schema.
DO $preflight$
DECLARE
  v_base_oid oid;
  v_stage6_oid oid;
  v_runtime_helper_oid oid;
  v_base_definition text;
  v_stage6_definition text;
BEGIN
  IF pg_catalog.to_regclass('public.onchain_kyt_screenings') IS NULL THEN
    RAISE EXCEPTION 'LTC_DIDIT_KYT_PREFLIGHT_MISSING_AUDIT_TABLE';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_attribute
     WHERE attrelid = 'public.onchain_kyt_screenings'::regclass
       AND attname IN ('policy_version', 'provider_contract_version', 'canonical_outcome', 'raw_response_sha256', 'expires_at')
     GROUP BY attrelid HAVING pg_catalog.count(*) = 5
  ) THEN
    RAISE EXCEPTION 'LTC_DIDIT_KYT_PREFLIGHT_MISSING_EVIDENCE_COLUMNS';
  END IF;

  v_base_oid := pg_catalog.to_regprocedure('public.guard_onchain_deposit_credit_requires_kyt()')::oid;
  v_stage6_oid := pg_catalog.to_regprocedure('public.guard_onchain_deposit_credit_stage6_reorg_and_expiry()')::oid;
  v_runtime_helper_oid := pg_catalog.to_regprocedure('public.deposit_credit_runtime_controls_allow(text,text)')::oid;
  IF v_base_oid IS NULL OR v_stage6_oid IS NULL OR v_runtime_helper_oid IS NULL THEN
    RAISE EXCEPTION 'LTC_DIDIT_KYT_PREFLIGHT_MISSING_GUARD_FUNCTION';
  END IF;

  SELECT pg_catalog.pg_get_functiondef(v_base_oid) INTO v_base_definition;
  SELECT pg_catalog.pg_get_functiondef(v_stage6_oid) INTO v_stage6_definition;
  IF pg_catalog.strpos(v_base_definition, 'screening.provider_name = ''publicaml''') = 0
     OR pg_catalog.strpos(v_base_definition, 'screening.transaction_screening_reference IS NOT NULL') = 0
     OR pg_catalog.strpos(v_base_definition, 'screening.transaction_block_number = NEW.block_number') = 0
     OR pg_catalog.strpos(v_base_definition, 'WAYONES_DEPOSIT_RUNTIME_CONTROLS_V1') = 0
     OR pg_catalog.strpos(v_base_definition, 'deposit_credit_runtime_controls_allow(NEW.asset_symbol, NEW.network)') = 0 THEN
    RAISE EXCEPTION 'LTC_DIDIT_KYT_PREFLIGHT_BASE_GUARD_MISMATCH';
  END IF;
  IF pg_catalog.strpos(v_stage6_definition, 's.provider_name = ''publicaml''') = 0
     OR pg_catalog.strpos(v_stage6_definition, 's.block_hash IS NULL') = 0
     OR pg_catalog.strpos(v_stage6_definition, 's.expires_at IS NULL') = 0 THEN
    RAISE EXCEPTION 'LTC_DIDIT_KYT_PREFLIGHT_STAGE6_GUARD_MISMATCH';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger WHERE tgname = 'trg_onchain_deposit_credit_requires_kyt' AND tgrelid = 'public.onchain_deposits'::regclass AND tgfoid = v_base_oid AND NOT tgisinternal)
     OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger WHERE tgname = 'trg_guard_onchain_deposit_credit_stage6_reorg' AND tgrelid = 'public.onchain_deposits'::regclass AND tgfoid = v_stage6_oid AND NOT tgisinternal)
     OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger WHERE tgname = 'trg_guard_deposits_credit_stage6_reorg' AND tgrelid = 'public.deposits'::regclass AND tgfoid = v_stage6_oid AND NOT tgisinternal) THEN
    RAISE EXCEPTION 'LTC_DIDIT_KYT_PREFLIGHT_EXPECTED_TRIGGERS_MISSING';
  END IF;
END;
$preflight$;

-- Litecoin's managed KYT adapter is Didit/Merkle Science, not PublicAML.
-- Accept that provider only for LTC/LTC, with the exact adapter contract,
-- canonical approval, a hashed response, and an unexpired screening record.
-- All other networks remain pinned to PublicAML. This does not enable LTC,
-- custody signing, deposits, withdrawals, or any production capability.
CREATE OR REPLACE FUNCTION public.onchain_kyt_provider_allowed_for_network(
  p_network_code text,
  p_asset_code text,
  p_provider_name text,
  p_policy_version text,
  p_provider_contract_version text,
  p_canonical_outcome text,
  p_raw_response_sha256 text,
  p_expires_at timestamptz
)
RETURNS boolean
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT CASE
    WHEN upper(btrim(coalesce(p_network_code, ''))) = 'LTC'
      OR upper(btrim(coalesce(p_asset_code, ''))) = 'LTC'
    THEN
      upper(btrim(coalesce(p_network_code, ''))) = 'LTC'
      AND upper(btrim(coalesce(p_asset_code, ''))) = 'LTC'
      AND lower(btrim(coalesce(p_provider_name, ''))) = 'didit'
      AND p_policy_version = 'didit-kyt-2026-12-21'
      AND p_provider_contract_version = 'didit-transaction-monitoring-v3'
      AND p_canonical_outcome = 'APPROVED'
      AND p_raw_response_sha256 ~ '^[0-9a-fA-F]{64}$'
      AND p_expires_at IS NOT NULL
      AND p_expires_at >= pg_catalog.clock_timestamp()
    ELSE lower(btrim(coalesce(p_provider_name, ''))) = 'publicaml'
  END;
$function$;

ALTER FUNCTION public.onchain_kyt_provider_allowed_for_network(text, text, text, text, text, text, text, timestamptz) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.onchain_kyt_provider_allowed_for_network(text, text, text, text, text, text, text, timestamptz) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.guard_onchain_deposit_credit_requires_kyt()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_needs_kyt boolean := false;
  v_has_approval boolean := false;
BEGIN
  IF TG_OP = 'INSERT' THEN
    v_needs_kyt := upper(btrim(coalesce(NEW.status, ''))) IN ('CONFIRMED', 'CREDITED');
  ELSE
    v_needs_kyt :=
      upper(btrim(coalesce(OLD.status, ''))) NOT IN ('CONFIRMED', 'CREDITED')
      AND upper(btrim(coalesce(NEW.status, ''))) IN ('CONFIRMED', 'CREDITED');
  END IF;

  IF NOT v_needs_kyt THEN
    RETURN NEW;
  END IF;

  SELECT EXISTS (
    SELECT 1
      FROM public.onchain_kyt_screenings AS screening
     WHERE screening.operation_type = 'deposit'
       AND screening.operation_id = NEW.id
       AND screening.user_id = NEW.user_id
       AND upper(screening.network_code) = upper(NEW.network)
       AND upper(screening.asset_code) = upper(NEW.asset_symbol)
       AND lower(screening.tx_hash) = lower(NEW.tx_hash)
       AND public.onchain_kyt_provider_allowed_for_network(
         screening.network_code, screening.asset_code, screening.provider_name,
         screening.policy_version, screening.provider_contract_version,
         screening.canonical_outcome, screening.raw_response_sha256, screening.expires_at
       )
       AND screening.decision = 'APPROVED'
       AND screening.transaction_screening_reference IS NOT NULL
       AND btrim(screening.transaction_screening_reference) <> ''
       AND screening.transaction_risk_score IS NOT NULL
       AND screening.transaction_decision = 'allow'
       AND screening.transaction_block_number = NEW.block_number
       AND lower(screening.transaction_focus_address) = lower(NEW.to_address)
       AND (upper(screening.network_code) <> 'LTC' OR (
         screening.block_hash IS NOT NULL AND NEW.block_hash IS NOT NULL
         AND lower(screening.block_hash) = lower(NEW.block_hash)
         AND pg_catalog.cardinality(screening.participant_addresses) > 0
         AND screening.partial_evidence IS FALSE
         AND screening.deprecated_endpoint_detected IS FALSE
         AND pg_catalog.cardinality(screening.warnings) = 0
       ))
       AND screening.evaluated_at >= pg_catalog.clock_timestamp() - INTERVAL '15 minutes'
       AND screening.evaluated_at <= pg_catalog.clock_timestamp() + INTERVAL '2 minutes'
       AND EXISTS (
         SELECT 1
           FROM public.deposits AS credited_deposit
          WHERE credited_deposit.user_id = NEW.user_id
            AND lower(credited_deposit.tx_hash) = lower(NEW.tx_hash)
            AND upper(credited_deposit.chain) = upper(NEW.network)
            AND upper(credited_deposit.token_symbol) = upper(NEW.asset_symbol)
            AND upper(credited_deposit.asset) = upper(NEW.asset)
            AND credited_deposit.amount = NEW.amount
            AND (CASE
                   WHEN upper(NEW.network) IN ('ETH', 'ERC20', 'BEP20')
                   THEN lower(btrim(credited_deposit.to_address))
                   ELSE btrim(credited_deposit.to_address)
                 END) = (CASE
                   WHEN upper(NEW.network) IN ('ETH', 'ERC20', 'BEP20')
                   THEN lower(btrim(NEW.to_address))
                   ELSE btrim(NEW.to_address)
                 END)
            AND credited_deposit.output_index = NEW.output_index
            AND credited_deposit.block_number = NEW.block_number
            AND (
              upper(NEW.network) IN ('BTC', 'LTC')
              OR EXISTS (
                SELECT 1
                  FROM pg_catalog.unnest(screening.counterparty_addresses) AS source(address)
                 WHERE lower(btrim(source.address)) = lower(btrim(credited_deposit.from_address))
              )
            )
       )
  ) INTO v_has_approval;

  IF NOT v_has_approval THEN
    RAISE EXCEPTION 'ONCHAIN_KYT_APPROVAL_REQUIRED: deposit credit requires recent matching network-approved address and transaction screening.'
      USING ERRCODE = '23514';
  END IF;

  -- WAYONES_DEPOSIT_RUNTIME_CONTROLS_V1
  IF NOT public.deposit_credit_runtime_controls_allow(NEW.asset_symbol, NEW.network) THEN
    RAISE EXCEPTION 'DEPOSIT_PROCESSING_DISABLED: global kill switch or exact asset/network deposit control is closed.'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$function$;

ALTER FUNCTION public.guard_onchain_deposit_credit_requires_kyt() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.guard_onchain_deposit_credit_requires_kyt() FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.guard_onchain_deposit_credit_stage6_reorg_and_expiry()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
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
    v_row_json := pg_catalog.to_jsonb(NEW);
    v_block_hash := NULLIF(pg_catalog.btrim(COALESCE(v_row_json->>'block_hash', '')), '');
    v_tx_hash := pg_catalog.lower(pg_catalog.btrim(COALESCE(NEW.tx_hash, '')));
    v_block_num := NEW.block_number;
    v_dest := pg_catalog.btrim(COALESCE(NEW.to_address, NEW.address, ''));

    SELECT EXISTS (
      SELECT 1
      FROM public.onchain_kyt_screenings AS s
      WHERE s.operation_type = 'deposit'
        AND s.operation_id = NEW.id
        AND s.user_id = NEW.user_id
        AND public.onchain_kyt_provider_allowed_for_network(
          s.network_code, s.asset_code, s.provider_name, s.policy_version,
          s.provider_contract_version, s.canonical_outcome, s.raw_response_sha256, s.expires_at
        )
        AND s.decision = 'APPROVED'
        AND (s.canonical_outcome IS NULL OR s.canonical_outcome = 'APPROVED')
        AND pg_catalog.lower(pg_catalog.btrim(COALESCE(s.tx_hash, ''))) = v_tx_hash
        AND (v_block_num IS NULL OR s.transaction_block_number = v_block_num)
        AND (v_dest = '' OR s.transaction_focus_address = v_dest)
        AND (upper(s.network_code) <> 'LTC' OR (
          s.block_hash IS NOT NULL AND v_block_hash IS NOT NULL
          AND pg_catalog.lower(s.block_hash) = pg_catalog.lower(v_block_hash)
          AND pg_catalog.cardinality(s.participant_addresses) > 0
          AND s.partial_evidence IS FALSE
          AND s.deprecated_endpoint_detected IS FALSE
          AND pg_catalog.cardinality(s.warnings) = 0
        ))
        AND s.evaluated_at >= pg_catalog.now() - interval '15 minutes'
        AND (s.expires_at IS NULL OR s.expires_at >= pg_catalog.now())
        AND (s.block_hash IS NULL OR v_block_hash IS NULL OR pg_catalog.lower(s.block_hash) = pg_catalog.lower(v_block_hash))
    ) INTO v_valid_stage6;

    IF NOT v_valid_stage6 THEN
      RAISE EXCEPTION 'STAGE6_KYT_BLOCK_HASH_OR_EXPIRY_GATE_FAILED'
        USING ERRCODE = 'P0001';
    END IF;
  ELSIF TG_TABLE_NAME = 'deposits' THEN
    IF NEW.status NOT IN ('confirmed', 'credited') THEN
      RETURN NEW;
    END IF;
    v_row_json := pg_catalog.to_jsonb(NEW);
    v_block_hash := NULLIF(pg_catalog.btrim(COALESCE(v_row_json->>'block_hash', '')), '');
    v_tx_hash := pg_catalog.lower(pg_catalog.btrim(COALESCE(NEW.tx_hash, '')));
    v_block_num := NEW.block_number;
    v_dest := pg_catalog.btrim(COALESCE(NEW.to_address, ''));

    SELECT EXISTS (
      SELECT 1
      FROM public.onchain_kyt_screenings AS s
      WHERE s.operation_type = 'deposit'
        AND s.user_id = NEW.user_id
        AND public.onchain_kyt_provider_allowed_for_network(
          s.network_code, s.asset_code, s.provider_name, s.policy_version,
          s.provider_contract_version, s.canonical_outcome, s.raw_response_sha256, s.expires_at
        )
        AND s.decision = 'APPROVED'
        AND (s.canonical_outcome IS NULL OR s.canonical_outcome = 'APPROVED')
        AND pg_catalog.lower(pg_catalog.btrim(COALESCE(s.tx_hash, ''))) = v_tx_hash
        AND (v_block_num IS NULL OR s.transaction_block_number = v_block_num)
        AND (v_dest = '' OR s.transaction_focus_address = v_dest)
        AND (upper(s.network_code) <> 'LTC' OR (
          s.block_hash IS NOT NULL AND v_block_hash IS NOT NULL
          AND pg_catalog.lower(s.block_hash) = pg_catalog.lower(v_block_hash)
          AND pg_catalog.cardinality(s.participant_addresses) > 0
          AND s.partial_evidence IS FALSE
          AND s.deprecated_endpoint_detected IS FALSE
          AND pg_catalog.cardinality(s.warnings) = 0
        ))
        AND s.evaluated_at >= pg_catalog.now() - interval '15 minutes'
        AND (s.expires_at IS NULL OR s.expires_at >= pg_catalog.now())
        AND (s.block_hash IS NULL OR v_block_hash IS NULL OR pg_catalog.lower(s.block_hash) = pg_catalog.lower(v_block_hash))
    ) INTO v_valid_stage6;

    IF NOT v_valid_stage6 THEN
      RAISE EXCEPTION 'STAGE6_KYT_BLOCK_HASH_OR_EXPIRY_GATE_FAILED'
        USING ERRCODE = 'P0001';
    END IF;
  END IF;

  RETURN NEW;
END;
$function$;

ALTER FUNCTION public.guard_onchain_deposit_credit_stage6_reorg_and_expiry() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.guard_onchain_deposit_credit_stage6_reorg_and_expiry() FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON TABLE public.onchain_kyt_screenings IS
  'Append-only service-role KYT audit. Deposit credit requires fresh, network-specific provider approval and exact transaction evidence; public/client roles have no access.';

COMMIT;
