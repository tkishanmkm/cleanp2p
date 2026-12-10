BEGIN;

-- The live table predates the tracked migration history. Do not recreate it,
-- seed rows, or change an existing operational configuration in this migration.
-- This preflight refuses to proceed if any legacy row needs human review.
DO $hot_wallet_config_preflight$
DECLARE
  v_unsupported_rows BIGINT;
  v_bad_threshold_rows BIGINT;
  v_duplicate_pairs BIGINT;
  v_schema_mismatch_rows BIGINT;
BEGIN
  IF pg_catalog.to_regclass('public.hot_wallet_config') IS NULL THEN
    RAISE EXCEPTION 'public.hot_wallet_config is missing; restore/reconcile the table definition before applying this migration.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'hot_wallet_config' AND column_name = 'asset_symbol'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'hot_wallet_config' AND column_name = 'network'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'hot_wallet_config' AND column_name = 'is_active'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'hot_wallet_config' AND column_name = 'min_refill_threshold'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'hot_wallet_config' AND column_name = 'target_operational_balance'
  ) THEN
    RAISE EXCEPTION 'hot_wallet_config schema differs from the inspected production contract; refusing automatic alteration.';
  END IF;

  -- Verify the complete seven-column contract, including types, nullability, defaults and no extra columns.
  WITH expected(column_name, formatted_type, is_not_null, default_expression) AS (
    VALUES
      ('id', 'uuid', TRUE, 'gen_random_uuid()'::text),
      ('asset_symbol', 'text', TRUE, NULL::text),
      ('network', 'text', TRUE, NULL::text),
      ('min_refill_threshold', 'numeric(28,8)', TRUE, '1000.0'::text),
      ('target_operational_balance', 'numeric(28,8)', TRUE, '10000.0'::text),
      ('is_active', 'boolean', TRUE, 'true'::text),
      ('updated_at', 'timestamp with time zone', TRUE, 'now()'::text)
  )
  SELECT count(*) INTO v_schema_mismatch_rows
  FROM expected e
  LEFT JOIN LATERAL (
    SELECT
      pg_catalog.format_type(a.atttypid, a.atttypmod) AS formatted_type,
      a.attnotnull AS is_not_null,
      pg_catalog.pg_get_expr(d.adbin, d.adrelid) AS default_expression
    FROM pg_catalog.pg_attribute a
    LEFT JOIN pg_catalog.pg_attrdef d
      ON d.adrelid = a.attrelid AND d.adnum = a.attnum
    WHERE a.attrelid = pg_catalog.to_regclass('public.hot_wallet_config')
      AND a.attname = e.column_name
      AND a.attnum > 0
      AND NOT a.attisdropped
  ) actual ON TRUE
  WHERE actual.formatted_type IS DISTINCT FROM e.formatted_type
     OR actual.is_not_null IS DISTINCT FROM e.is_not_null
     OR actual.default_expression IS DISTINCT FROM e.default_expression;

  v_schema_mismatch_rows := v_schema_mismatch_rows + (
    SELECT GREATEST(count(*) - 7, 0)
    FROM pg_catalog.pg_attribute
    WHERE attrelid = pg_catalog.to_regclass('public.hot_wallet_config')
      AND attnum > 0
      AND NOT attisdropped
  );

  IF v_schema_mismatch_rows > 0 THEN
    RAISE EXCEPTION 'hot_wallet_config has % column-contract mismatch(es); refusing automatic alteration.', v_schema_mismatch_rows;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint
    WHERE conrelid = pg_catalog.to_regclass('public.hot_wallet_config')
      AND conname = 'hot_wallet_config_pkey'
      AND contype = 'p'
      AND pg_catalog.pg_get_constraintdef(oid, TRUE) = 'PRIMARY KEY (id)'
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint
    WHERE conrelid = pg_catalog.to_regclass('public.hot_wallet_config')
      AND conname = 'hot_wallet_config_asset_symbol_key'
      AND contype = 'u'
      AND pg_catalog.pg_get_constraintdef(oid, TRUE) = 'UNIQUE (asset_symbol)'
  ) THEN
    RAISE EXCEPTION 'hot_wallet_config legacy primary/unique constraint contract differs; refusing automatic alteration.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_class c
    WHERE c.oid = pg_catalog.to_regclass('public.hot_wallet_config')
      AND c.relrowsecurity
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'hot_wallet_config'
      AND policyname = 'No public access'
      AND cmd = 'ALL'
      AND qual = 'false'
  ) THEN
    RAISE EXCEPTION 'hot_wallet_config RLS deny-all contract differs; refusing automatic alteration.';
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.role_table_grants
    WHERE table_schema = 'public'
      AND table_name = 'hot_wallet_config'
      AND grantee IN ('anon', 'authenticated', 'PUBLIC')
  ) THEN
    RAISE EXCEPTION 'hot_wallet_config has browser/public table grants; review privileges before altering the table.';
  END IF;

  SELECT count(*) INTO v_unsupported_rows
  FROM public.hot_wallet_config
  WHERE NOT (
    (network = 'ERC20' AND asset_symbol IN ('ETH', 'USDT')) OR
    (network = 'BEP20' AND asset_symbol IN ('BNB', 'USDT')) OR
    (network = 'TRC20' AND asset_symbol IN ('TRX', 'USDT')) OR
    (network = 'BTC' AND asset_symbol = 'BTC') OR
    (network = 'LTC' AND asset_symbol = 'LTC')
  );

  IF v_unsupported_rows > 0 THEN
    RAISE EXCEPTION 'hot_wallet_config contains % unsupported network/asset row(s); manual review is required.', v_unsupported_rows;
  END IF;

  SELECT count(*) INTO v_bad_threshold_rows
  FROM public.hot_wallet_config
  WHERE min_refill_threshold < 0
     OR target_operational_balance < min_refill_threshold;

  IF v_bad_threshold_rows > 0 THEN
    RAISE EXCEPTION 'hot_wallet_config contains % invalid threshold row(s); manual review is required.', v_bad_threshold_rows;
  END IF;

  SELECT count(*) INTO v_duplicate_pairs
  FROM (
    SELECT network, asset_symbol
    FROM public.hot_wallet_config
    GROUP BY network, asset_symbol
    HAVING count(*) > 1
  ) AS duplicate_pairs;

  IF v_duplicate_pairs > 0 THEN
    RAISE EXCEPTION 'hot_wallet_config contains duplicate chain/asset pairs; manual review is required.';
  END IF;
END;
$hot_wallet_config_preflight$;

-- Asset symbols can legitimately recur on different networks (for example,
-- USDT on ERC20, BEP20 and TRC20). The pair is the operational identity.
ALTER TABLE public.hot_wallet_config
  DROP CONSTRAINT IF EXISTS hot_wallet_config_asset_symbol_key;

ALTER TABLE public.hot_wallet_config
  ADD CONSTRAINT hot_wallet_config_network_asset_symbol_key
  UNIQUE (network, asset_symbol);

ALTER TABLE public.hot_wallet_config
  ADD CONSTRAINT hot_wallet_config_supported_network_asset_pair
  CHECK (
    (network = 'ERC20' AND asset_symbol IN ('ETH', 'USDT')) OR
    (network = 'BEP20' AND asset_symbol IN ('BNB', 'USDT')) OR
    (network = 'TRC20' AND asset_symbol IN ('TRX', 'USDT')) OR
    (network = 'BTC' AND asset_symbol = 'BTC') OR
    (network = 'LTC' AND asset_symbol = 'LTC')
  );

ALTER TABLE public.hot_wallet_config
  ADD CONSTRAINT hot_wallet_config_thresholds_nonnegative
  CHECK (
    min_refill_threshold >= 0
    AND target_operational_balance >= min_refill_threshold
  );

-- A newly inserted configuration must never become active implicitly.
-- Existing is_active values are preserved exactly.
ALTER TABLE public.hot_wallet_config
  ALTER COLUMN is_active SET DEFAULT FALSE;

COMMENT ON TABLE public.hot_wallet_config IS
  'Private, read-only hot-wallet monitoring configuration. One row per canonical network/asset pair; never stores signing credentials or wallet addresses.';

COMMENT ON COLUMN public.hot_wallet_config.network IS
  'Canonical network code: ERC20, BEP20, TRC20, BTC or LTC.';

COMMENT ON COLUMN public.hot_wallet_config.asset_symbol IS
  'Native asset or supported token symbol for the specified network. Repeated symbols across different networks are valid.';

COMMENT ON COLUMN public.hot_wallet_config.is_active IS
  'Enables read-only balance monitoring only. Does not authorize gas refills, signing, broadcasts, sweeps or withdrawals. Defaults to false.';

COMMIT;
