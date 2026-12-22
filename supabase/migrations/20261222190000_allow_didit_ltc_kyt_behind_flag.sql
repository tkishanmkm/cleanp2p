BEGIN;

-- Default-deny release switch. This migration never enables Litecoin deposits.
INSERT INTO public.system_settings (key, value, updated_at)
VALUES ('didit_ltc_kyt_enabled', 'false'::jsonb, pg_catalog.clock_timestamp())
ON CONFLICT (key) DO UPDATE
  SET value = 'false'::jsonb,
      updated_at = pg_catalog.clock_timestamp();

CREATE OR REPLACE FUNCTION public.reject_ltc_onchain_deposits_disabled()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO ''
AS $function$
DECLARE
  v_is_ltc boolean;
  v_didit_enabled boolean := false;
BEGIN
  v_is_ltc :=
    pg_catalog.upper(pg_catalog.btrim(COALESCE(NEW.network, ''))) IN ('LTC', 'LITECOIN')
    OR pg_catalog.upper(pg_catalog.btrim(COALESCE(NEW.network_code, ''))) IN ('LTC', 'LITECOIN')
    OR pg_catalog.upper(pg_catalog.btrim(COALESCE(NEW.asset_symbol, ''))) IN ('LTC', 'LITECOIN')
    OR pg_catalog.upper(pg_catalog.btrim(COALESCE(NEW.asset_code, ''))) IN ('LTC', 'LITECOIN')
    OR pg_catalog.upper(pg_catalog.btrim(COALESCE(NEW.asset, ''))) IN ('LTC', 'LITECOIN');

  IF NOT v_is_ltc THEN
    RETURN NEW;
  END IF;

  SELECT COALESCE((setting.value #>> '{}')::boolean, false)
    INTO v_didit_enabled
    FROM public.system_settings AS setting
   WHERE setting.key = 'didit_ltc_kyt_enabled';

  IF NOT COALESCE(v_didit_enabled, false) THEN
    RAISE EXCEPTION 'LTC_ONCHAIN_DEPOSITS_DISABLED: Didit LTC KYT release flag is not enabled.'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.reject_ltc_onchain_deposits_disabled() FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.guard_onchain_deposit_credit_requires_kyt()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_needs_kyt BOOLEAN := FALSE;
  v_has_approval BOOLEAN := FALSE;
BEGIN
  IF TG_OP = 'INSERT' THEN
    v_needs_kyt := pg_catalog.upper(pg_catalog.btrim(COALESCE(NEW.status, ''))) IN ('CONFIRMED', 'CREDITED');
  ELSE
    v_needs_kyt :=
      pg_catalog.upper(pg_catalog.btrim(COALESCE(OLD.status, ''))) NOT IN ('CONFIRMED', 'CREDITED')
      AND pg_catalog.upper(pg_catalog.btrim(COALESCE(NEW.status, ''))) IN ('CONFIRMED', 'CREDITED');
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
       AND pg_catalog.upper(screening.network_code) = pg_catalog.upper(NEW.network)
       AND pg_catalog.upper(screening.asset_code) = pg_catalog.upper(NEW.asset_symbol)
       AND pg_catalog.lower(screening.tx_hash) = pg_catalog.lower(NEW.tx_hash)
       AND (
         (
           screening.provider_name = 'publicaml'
           AND screening.decision = 'APPROVED'
           AND screening.transaction_screening_reference IS NOT NULL
           AND pg_catalog.btrim(screening.transaction_screening_reference) <> ''
           AND screening.transaction_risk_score IS NOT NULL
           AND screening.transaction_decision = 'allow'
           AND screening.transaction_block_number = NEW.block_number
           AND pg_catalog.lower(screening.transaction_focus_address) = pg_catalog.lower(NEW.to_address)
           AND screening.evaluated_at >= pg_catalog.clock_timestamp() - INTERVAL '15 minutes'
           AND screening.evaluated_at <= pg_catalog.clock_timestamp() + INTERVAL '2 minutes'
         )
         OR
         (
           screening.provider_name = 'didit'
           AND pg_catalog.upper(NEW.network) = 'LTC'
           AND pg_catalog.upper(NEW.asset_symbol) = 'LTC'
           AND COALESCE((
             SELECT (setting.value #>> '{}')::boolean
               FROM public.system_settings AS setting
              WHERE setting.key = 'didit_ltc_kyt_enabled'
           ), false)
           AND screening.direction = 'deposit'
           AND screening.decision = 'APPROVED'
           AND screening.canonical_outcome = 'APPROVED'
           AND screening.transaction_decision = 'allow'
           AND screening.transaction_risk_score >= 10
           AND screening.transaction_risk_score < 25
           AND screening.transaction_risk_level = 'low'
           AND screening.transaction_screening_reference IS NOT NULL
           AND pg_catalog.btrim(screening.transaction_screening_reference) <> ''
           AND screening.screening_reference IS NOT NULL
           AND pg_catalog.btrim(screening.screening_reference) <> ''
           AND screening.transaction_block_number = NEW.block_number
           AND (
             CASE
               WHEN pg_catalog.lower(pg_catalog.btrim(screening.transaction_focus_address)) LIKE 'ltc1%'
                 THEN pg_catalog.lower(pg_catalog.btrim(screening.transaction_focus_address))
               ELSE pg_catalog.btrim(screening.transaction_focus_address)
             END
           ) = (
             CASE
               WHEN pg_catalog.lower(pg_catalog.btrim(NEW.to_address)) LIKE 'ltc1%'
                 THEN pg_catalog.lower(pg_catalog.btrim(NEW.to_address))
               ELSE pg_catalog.btrim(NEW.to_address)
             END
           )
           AND screening.evaluated_at >= pg_catalog.clock_timestamp() - INTERVAL '15 minutes'
           AND screening.evaluated_at <= pg_catalog.clock_timestamp() + INTERVAL '2 minutes'
           AND screening.expires_at IS NOT NULL
           AND screening.expires_at >= pg_catalog.clock_timestamp()
           AND screening.block_hash IS NOT NULL
           AND NEW.block_hash IS NOT NULL
           AND pg_catalog.lower(screening.block_hash) = pg_catalog.lower(NEW.block_hash)
           AND screening.raw_response_sha256 ~ '^[a-f0-9]{64}$'
           AND screening.policy_version = 'didit-ltc-kyt-2026-12-22'
           AND screening.provider_contract_version = 'didit-managed-crypto-screening-2026-12-17'
           AND screening.partial_evidence IS FALSE
           AND screening.deprecated_endpoint_detected IS FALSE
           AND COALESCE(pg_catalog.cardinality(screening.warnings), 0) = 0
           AND screening.reason_codes @> ARRAY['DIDIT_KYT_CLEAR']::text[]
           AND COALESCE(pg_catalog.cardinality(screening.counterparty_addresses), 0) > 0
           AND screening.token_contract IS NULL
           AND EXISTS (
             SELECT 1
               FROM pg_catalog.unnest(screening.participant_addresses) AS participant(address)
              WHERE (
                CASE
                  WHEN pg_catalog.lower(pg_catalog.btrim(participant.address)) LIKE 'ltc1%'
                    THEN pg_catalog.lower(pg_catalog.btrim(participant.address))
                  ELSE pg_catalog.btrim(participant.address)
                END
              ) = (
                CASE
                  WHEN pg_catalog.lower(pg_catalog.btrim(NEW.to_address)) LIKE 'ltc1%'
                    THEN pg_catalog.lower(pg_catalog.btrim(NEW.to_address))
                  ELSE pg_catalog.btrim(NEW.to_address)
                END
              )
           )
         )
       )
       AND EXISTS (
         SELECT 1
           FROM public.deposits AS credited_deposit
          WHERE credited_deposit.user_id = NEW.user_id
            AND pg_catalog.lower(credited_deposit.tx_hash) = pg_catalog.lower(NEW.tx_hash)
            AND pg_catalog.upper(credited_deposit.chain) = pg_catalog.upper(NEW.network)
            AND pg_catalog.upper(credited_deposit.token_symbol) = pg_catalog.upper(NEW.asset_symbol)
            AND pg_catalog.upper(credited_deposit.asset) = pg_catalog.upper(NEW.asset)
            AND credited_deposit.amount = NEW.amount
            AND (
              CASE
                WHEN pg_catalog.upper(NEW.network) IN ('ETH', 'ERC20', 'BEP20')
                  THEN pg_catalog.lower(pg_catalog.btrim(credited_deposit.to_address))
                ELSE pg_catalog.btrim(credited_deposit.to_address)
              END
            ) = (
              CASE
                WHEN pg_catalog.upper(NEW.network) IN ('ETH', 'ERC20', 'BEP20')
                  THEN pg_catalog.lower(pg_catalog.btrim(NEW.to_address))
                ELSE pg_catalog.btrim(NEW.to_address)
              END
            )
            AND credited_deposit.output_index = NEW.output_index
            AND credited_deposit.block_number = NEW.block_number
            -- UTXO inputs can have multiple source addresses; the legacy
            -- deposits.from_address column is intentionally empty for them.
            AND (
              pg_catalog.upper(NEW.network) IN ('BTC', 'LTC')
              OR EXISTS (
                SELECT 1
                  FROM pg_catalog.unnest(screening.counterparty_addresses) AS source(address)
                 WHERE pg_catalog.lower(pg_catalog.btrim(source.address)) = pg_catalog.lower(pg_catalog.btrim(credited_deposit.from_address))
              )
            )
       )
  )
  INTO v_has_approval;

  IF NOT v_has_approval THEN
    RAISE EXCEPTION 'ONCHAIN_KYT_APPROVAL_REQUIRED: deposit credit requires recent matching PublicAML evidence or explicitly enabled Didit Litecoin evidence.'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.guard_onchain_deposit_credit_requires_kyt() FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.guard_onchain_deposit_credit_stage6_reorg_and_expiry()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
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
      FROM public.onchain_kyt_screenings s
      WHERE s.operation_type = 'deposit'
        AND s.operation_id = NEW.id
        AND s.user_id = NEW.user_id
        AND pg_catalog.lower(pg_catalog.btrim(COALESCE(s.tx_hash, ''))) = v_tx_hash
        AND s.evaluated_at >= pg_catalog.now() - INTERVAL '15 minutes'
        AND (
          (
            s.provider_name = 'publicaml'
            AND s.decision = 'APPROVED'
            AND (s.canonical_outcome IS NULL OR s.canonical_outcome = 'APPROVED')
            AND (v_block_num IS NULL OR s.transaction_block_number = v_block_num)
            AND (v_dest = '' OR s.transaction_focus_address = v_dest)
            AND (s.expires_at IS NULL OR s.expires_at >= pg_catalog.now())
            AND (s.block_hash IS NULL OR v_block_hash IS NULL OR pg_catalog.lower(s.block_hash) = pg_catalog.lower(v_block_hash))
          )
          OR
          (
            s.provider_name = 'didit'
            AND pg_catalog.upper(s.network_code) = 'LTC'
            AND pg_catalog.upper(s.asset_code) = 'LTC'
            AND COALESCE((
              SELECT (setting.value #>> '{}')::boolean
                FROM public.system_settings AS setting
               WHERE setting.key = 'didit_ltc_kyt_enabled'
            ), false)
            AND s.direction = 'deposit'
            AND s.decision = 'APPROVED'
            AND s.canonical_outcome = 'APPROVED'
            AND s.transaction_decision = 'allow'
            AND s.transaction_risk_score >= 10
            AND s.transaction_risk_score < 25
            AND s.transaction_risk_level = 'low'
            AND s.transaction_screening_reference IS NOT NULL
            AND pg_catalog.btrim(s.transaction_screening_reference) <> ''
            AND s.screening_reference IS NOT NULL
            AND pg_catalog.btrim(s.screening_reference) <> ''
            AND v_block_num IS NOT NULL
            AND s.transaction_block_number = v_block_num
            AND v_dest <> ''
            AND (
              CASE
                WHEN pg_catalog.lower(pg_catalog.btrim(s.transaction_focus_address)) LIKE 'ltc1%'
                  THEN pg_catalog.lower(pg_catalog.btrim(s.transaction_focus_address))
                ELSE pg_catalog.btrim(s.transaction_focus_address)
              END
            ) = (
              CASE
                WHEN pg_catalog.lower(v_dest) LIKE 'ltc1%'
                  THEN pg_catalog.lower(v_dest)
                ELSE v_dest
              END
            )
            AND s.expires_at IS NOT NULL
            AND s.expires_at >= pg_catalog.now()
            AND s.block_hash IS NOT NULL
            AND v_block_hash IS NOT NULL
            AND pg_catalog.lower(s.block_hash) = pg_catalog.lower(v_block_hash)
            AND s.raw_response_sha256 ~ '^[a-f0-9]{64}$'
            AND s.policy_version = 'didit-ltc-kyt-2026-12-22'
            AND s.provider_contract_version = 'didit-managed-crypto-screening-2026-12-17'
            AND s.partial_evidence IS FALSE
            AND s.deprecated_endpoint_detected IS FALSE
            AND COALESCE(pg_catalog.cardinality(s.warnings), 0) = 0
            AND s.reason_codes @> ARRAY['DIDIT_KYT_CLEAR']::text[]
            AND COALESCE(pg_catalog.cardinality(s.counterparty_addresses), 0) > 0
            AND s.token_contract IS NULL
            AND EXISTS (
              SELECT 1
                FROM pg_catalog.unnest(s.participant_addresses) AS participant(address)
               WHERE (
                 CASE
                   WHEN pg_catalog.lower(pg_catalog.btrim(participant.address)) LIKE 'ltc1%'
                     THEN pg_catalog.lower(pg_catalog.btrim(participant.address))
                   ELSE pg_catalog.btrim(participant.address)
                 END
               ) = (
                 CASE
                   WHEN pg_catalog.lower(v_dest) LIKE 'ltc1%'
                     THEN pg_catalog.lower(v_dest)
                   ELSE v_dest
                 END
               )
            )
          )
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
    v_row_json := pg_catalog.to_jsonb(NEW);
    v_block_hash := NULLIF(pg_catalog.btrim(COALESCE(v_row_json->>'block_hash', '')), '');
    v_tx_hash := pg_catalog.lower(pg_catalog.btrim(COALESCE(NEW.tx_hash, '')));
    v_block_num := NEW.block_number;
    v_dest := pg_catalog.btrim(COALESCE(NEW.to_address, ''));

    SELECT EXISTS (
      SELECT 1
      FROM public.onchain_kyt_screenings s
      WHERE s.operation_type = 'deposit'
        AND s.user_id = NEW.user_id
        AND pg_catalog.lower(pg_catalog.btrim(COALESCE(s.tx_hash, ''))) = v_tx_hash
        AND s.evaluated_at >= pg_catalog.now() - INTERVAL '15 minutes'
        AND (
          (
            s.provider_name = 'publicaml'
            AND s.decision = 'APPROVED'
            AND (s.canonical_outcome IS NULL OR s.canonical_outcome = 'APPROVED')
            AND (v_block_num IS NULL OR s.transaction_block_number = v_block_num)
            AND (v_dest = '' OR s.transaction_focus_address = v_dest)
            AND (s.expires_at IS NULL OR s.expires_at >= pg_catalog.now())
            AND (s.block_hash IS NULL OR v_block_hash IS NULL OR pg_catalog.lower(s.block_hash) = pg_catalog.lower(v_block_hash))
          )
          OR
          (
            s.provider_name = 'didit'
            AND pg_catalog.upper(s.network_code) = 'LTC'
            AND pg_catalog.upper(s.asset_code) = 'LTC'
            AND pg_catalog.upper(NEW.chain) = 'LTC'
            AND pg_catalog.upper(NEW.token_symbol) = 'LTC'
            AND COALESCE((
              SELECT (setting.value #>> '{}')::boolean
                FROM public.system_settings AS setting
               WHERE setting.key = 'didit_ltc_kyt_enabled'
            ), false)
            AND s.direction = 'deposit'
            AND s.decision = 'APPROVED'
            AND s.canonical_outcome = 'APPROVED'
            AND s.transaction_decision = 'allow'
            AND s.transaction_risk_score >= 10
            AND s.transaction_risk_score < 25
            AND s.transaction_risk_level = 'low'
            AND s.transaction_screening_reference IS NOT NULL
            AND pg_catalog.btrim(s.transaction_screening_reference) <> ''
            AND s.screening_reference IS NOT NULL
            AND pg_catalog.btrim(s.screening_reference) <> ''
            AND v_block_num IS NOT NULL
            AND s.transaction_block_number = v_block_num
            AND v_dest <> ''
            AND (
              CASE
                WHEN pg_catalog.lower(pg_catalog.btrim(s.transaction_focus_address)) LIKE 'ltc1%'
                  THEN pg_catalog.lower(pg_catalog.btrim(s.transaction_focus_address))
                ELSE pg_catalog.btrim(s.transaction_focus_address)
              END
            ) = (
              CASE
                WHEN pg_catalog.lower(v_dest) LIKE 'ltc1%'
                  THEN pg_catalog.lower(v_dest)
                ELSE v_dest
              END
            )
            AND s.expires_at IS NOT NULL
            AND s.expires_at >= pg_catalog.now()
            AND s.block_hash IS NOT NULL
            AND v_block_hash IS NOT NULL
            AND pg_catalog.lower(s.block_hash) = pg_catalog.lower(v_block_hash)
            AND s.raw_response_sha256 ~ '^[a-f0-9]{64}$'
            AND s.policy_version = 'didit-ltc-kyt-2026-12-22'
            AND s.provider_contract_version = 'didit-managed-crypto-screening-2026-12-17'
            AND s.partial_evidence IS FALSE
            AND s.deprecated_endpoint_detected IS FALSE
            AND COALESCE(pg_catalog.cardinality(s.warnings), 0) = 0
            AND s.reason_codes @> ARRAY['DIDIT_KYT_CLEAR']::text[]
            AND COALESCE(pg_catalog.cardinality(s.counterparty_addresses), 0) > 0
            AND s.token_contract IS NULL
            AND EXISTS (
              SELECT 1
                FROM pg_catalog.unnest(s.participant_addresses) AS participant(address)
               WHERE (
                 CASE
                   WHEN pg_catalog.lower(pg_catalog.btrim(participant.address)) LIKE 'ltc1%'
                     THEN pg_catalog.lower(pg_catalog.btrim(participant.address))
                   ELSE pg_catalog.btrim(participant.address)
                 END
               ) = (
                 CASE
                   WHEN pg_catalog.lower(v_dest) LIKE 'ltc1%'
                     THEN pg_catalog.lower(v_dest)
                   ELSE v_dest
                 END
               )
            )
          )
        )
    ) INTO v_valid_stage6;

    IF NOT v_valid_stage6 THEN
      RAISE EXCEPTION 'STAGE6_KYT_BLOCK_HASH_OR_EXPIRY_GATE_FAILED'
        USING ERRCODE = 'P0001';
    END IF;
  END IF;

  RETURN NEW;
END
$function$;

REVOKE ALL ON FUNCTION public.guard_onchain_deposit_credit_stage6_reorg_and_expiry() FROM PUBLIC, anon, authenticated, service_role;

COMMIT;
