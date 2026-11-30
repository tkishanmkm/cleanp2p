-- Canonicalize supported wallet addresses exactly like the app and serialize
-- cross-registry ownership checks so case variants cannot be claimed by
-- different accounts. Base58 remains case-sensitive (notably TRON).
BEGIN;

CREATE OR REPLACE FUNCTION public.normalize_custody_address_key(p_address text)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
STRICT
PARALLEL SAFE
SET search_path = ''
AS $function$
DECLARE
  v_address text := pg_catalog.btrim(p_address);
  v_lower text;
BEGIN
  IF v_address = '' OR pg_catalog.length(v_address) > 128 THEN
    RAISE EXCEPTION 'Invalid custody address length.'
      USING ERRCODE='22023';
  END IF;

  v_lower := pg_catalog.lower(v_address);

  IF v_address ~ '^0x[0-9a-fA-F]{40}$' THEN
    RETURN v_lower;
  END IF;

  IF v_lower ~ '^(bc1|tb1|bcrt1|ltc1)' THEN
    IF v_address <> v_lower AND v_address <> pg_catalog.upper(v_address) THEN
      RAISE EXCEPTION 'Mixed-case Bech32 custody addresses are invalid.'
        USING ERRCODE='22023';
    END IF;

    IF v_lower !~ '^(bc1|tb1|bcrt1|ltc1)[023456789acdefghjklmnpqrstuvwxyz]{11,}$' THEN
      RAISE EXCEPTION 'Invalid Bech32 custody address.'
        USING ERRCODE='22023';
    END IF;

    RETURN v_lower;
  END IF;

  IF v_address ~ '^[A-Za-z0-9]{20,128}$' THEN
    -- Base58Check is case-sensitive. Do not lowercase TRON, BTC/LTC Base58,
    -- or other case-sensitive address encodings.
    RETURN v_address;
  END IF;

  RAISE EXCEPTION 'Unsupported custody address format.'
    USING ERRCODE='22023';
END;
$function$;

ALTER FUNCTION public.normalize_custody_address_key(text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.normalize_custody_address_key(text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.normalize_custody_address_key(text)
  TO service_role, postgres;

DO $preflight$
BEGIN
  IF to_regclass('public.wallets') IS NULL
     OR to_regclass('public.deposit_addresses') IS NULL
     OR to_regclass('public.user_deposit_addresses') IS NULL
     OR to_regclass('public.profiles') IS NULL THEN
    RAISE EXCEPTION 'One or more custody address registry tables are missing.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_class WHERE oid='public.wallets'::regclass AND relrowsecurity
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_class WHERE oid='public.deposit_addresses'::regclass AND relrowsecurity
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_class WHERE oid='public.user_deposit_addresses'::regclass AND relrowsecurity
  ) THEN
    RAISE EXCEPTION 'RLS must remain enabled on every custody address registry.';
  END IF;

  IF EXISTS (
    SELECT public.normalize_custody_address_key(address)
    FROM public.wallets
    GROUP BY public.normalize_custody_address_key(address)
    HAVING count(*) > 1
  ) OR EXISTS (
    SELECT public.normalize_custody_address_key(address)
    FROM public.deposit_addresses
    GROUP BY public.normalize_custody_address_key(address)
    HAVING count(*) > 1
  ) OR EXISTS (
    SELECT
      public.normalize_custody_address_key(address),
      COALESCE(NULLIF(pg_catalog.upper(pg_catalog.btrim(network_code)), ''),
               pg_catalog.upper(network::text))
    FROM public.user_deposit_addresses
    GROUP BY
      public.normalize_custody_address_key(address),
      COALESCE(NULLIF(pg_catalog.upper(pg_catalog.btrim(network_code)), ''),
               pg_catalog.upper(network::text))
    HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'Existing duplicate canonical address keys must be reconciled before applying this migration.';
  END IF;

  IF EXISTS (
    SELECT address_key
    FROM (
      SELECT public.normalize_custody_address_key(w.address) AS address_key, w.user_id
        FROM public.wallets AS w
      UNION ALL
      SELECT public.normalize_custody_address_key(d.address), d.user_id
        FROM public.deposit_addresses AS d
      UNION ALL
      SELECT public.normalize_custody_address_key(u.address), u.user_id
        FROM public.user_deposit_addresses AS u
      UNION ALL
      SELECT public.normalize_custody_address_key(p.evm_deposit_address), p.id
        FROM public.profiles AS p WHERE p.evm_deposit_address IS NOT NULL
      UNION ALL
      SELECT public.normalize_custody_address_key(p.tron_deposit_address), p.id
        FROM public.profiles AS p WHERE p.tron_deposit_address IS NOT NULL
      UNION ALL
      SELECT public.normalize_custody_address_key(p.btc_deposit_address), p.id
        FROM public.profiles AS p WHERE p.btc_deposit_address IS NOT NULL
      UNION ALL
      SELECT public.normalize_custody_address_key(p.ltc_deposit_address), p.id
        FROM public.profiles AS p WHERE p.ltc_deposit_address IS NOT NULL
    ) AS all_address_owners
    GROUP BY address_key
    HAVING count(DISTINCT user_id) > 1
  ) THEN
    RAISE EXCEPTION 'Existing cross-registry owner conflicts must be quarantined before applying this migration.';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname IN (
      'trg_wallets_cross_registry_owner_guard',
      'trg_deposit_addresses_cross_registry_owner_guard',
      'trg_user_deposit_addresses_cross_registry_owner_guard',
      'trg_profiles_cross_registry_owner_guard'
    ) AND NOT tgisinternal
  ) THEN
    RAISE EXCEPTION 'A canonical address owner guard trigger name is already in use.';
  END IF;
END;
$preflight$;

-- wallets and deposit_addresses contain one canonical row per chain family.
CREATE UNIQUE INDEX IF NOT EXISTS uq_wallets_canonical_address
  ON public.wallets (public.normalize_custody_address_key(address));

CREATE UNIQUE INDEX IF NOT EXISTS uq_deposit_addresses_canonical_address
  ON public.deposit_addresses (public.normalize_custody_address_key(address));

-- Correct the old lower(address) index: that incorrectly treated Base58
-- addresses as case-insensitive. EVM/Bech32 aliases canonicalize; Base58 does not.
DROP INDEX IF EXISTS public.idx_user_deposit_addresses_canonical;
CREATE UNIQUE INDEX idx_user_deposit_addresses_canonical
  ON public.user_deposit_addresses (
    public.normalize_custody_address_key(address),
    NULLIF(pg_catalog.upper(pg_catalog.btrim(network_code)), '')
  );

CREATE OR REPLACE FUNCTION public.enforce_canonical_deposit_address_owner()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $function$
DECLARE
  v_owner_id uuid;
  v_row_id uuid;
  v_addresses text[];
  v_address text;
  v_address_key text;
BEGIN
  IF TG_TABLE_NAME = 'profiles' THEN
    v_owner_id := NEW.id;
    v_row_id := NEW.id;
    v_addresses := ARRAY[
      NEW.evm_deposit_address,
      NEW.tron_deposit_address,
      NEW.btc_deposit_address,
      NEW.ltc_deposit_address
    ];
  ELSE
    v_owner_id := NEW.user_id;
    v_row_id := NEW.id;
    v_addresses := ARRAY[NEW.address];
  END IF;

  IF v_owner_id IS NULL THEN
    RAISE EXCEPTION 'Custody address owner is required.'
      USING ERRCODE='23502';
  END IF;

  FOREACH v_address IN ARRAY v_addresses LOOP
    IF v_address IS NULL OR pg_catalog.btrim(v_address) = '' THEN
      CONTINUE;
    END IF;

    v_address_key := public.normalize_custody_address_key(v_address);

    -- A transaction-level normalized-address lock serializes case variants,
    -- including concurrent provisioning attempts for different users.
    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('custody-address-owner:' || v_address_key, 0)
    );

    IF EXISTS (
      SELECT 1
        FROM public.wallets AS w
       WHERE public.normalize_custody_address_key(w.address) = v_address_key
         AND w.user_id IS DISTINCT FROM v_owner_id
         AND (TG_TABLE_NAME <> 'wallets' OR w.id IS DISTINCT FROM v_row_id)
      UNION ALL
      SELECT 1
        FROM public.deposit_addresses AS d
       WHERE public.normalize_custody_address_key(d.address) = v_address_key
         AND d.user_id IS DISTINCT FROM v_owner_id
         AND (TG_TABLE_NAME <> 'deposit_addresses' OR d.id IS DISTINCT FROM v_row_id)
      UNION ALL
      SELECT 1
        FROM public.user_deposit_addresses AS u
       WHERE public.normalize_custody_address_key(u.address) = v_address_key
         AND u.user_id IS DISTINCT FROM v_owner_id
         AND (TG_TABLE_NAME <> 'user_deposit_addresses' OR u.id IS DISTINCT FROM v_row_id)
      UNION ALL
      SELECT 1
        FROM public.profiles AS p
       WHERE p.id IS DISTINCT FROM v_owner_id
         AND (
           (p.evm_deposit_address IS NOT NULL
             AND public.normalize_custody_address_key(p.evm_deposit_address) = v_address_key)
           OR (p.tron_deposit_address IS NOT NULL
             AND public.normalize_custody_address_key(p.tron_deposit_address) = v_address_key)
           OR (p.btc_deposit_address IS NOT NULL
             AND public.normalize_custody_address_key(p.btc_deposit_address) = v_address_key)
           OR (p.ltc_deposit_address IS NOT NULL
             AND public.normalize_custody_address_key(p.ltc_deposit_address) = v_address_key)
         )
    ) THEN
      RAISE EXCEPTION 'Custody address is already associated with another account.'
        USING ERRCODE='23505',
              DETAIL='DEPOSIT_ADDRESS_OWNER_CONFLICT';
    END IF;
  END LOOP;

  RETURN NEW;
END;
$function$;

ALTER FUNCTION public.enforce_canonical_deposit_address_owner() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.enforce_canonical_deposit_address_owner()
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.enforce_canonical_deposit_address_owner()
  TO service_role, postgres;

CREATE TRIGGER trg_wallets_cross_registry_owner_guard
BEFORE INSERT OR UPDATE OF user_id,address
ON public.wallets
FOR EACH ROW
EXECUTE FUNCTION public.enforce_canonical_deposit_address_owner();

CREATE TRIGGER trg_deposit_addresses_cross_registry_owner_guard
BEFORE INSERT OR UPDATE OF user_id,address
ON public.deposit_addresses
FOR EACH ROW
EXECUTE FUNCTION public.enforce_canonical_deposit_address_owner();

CREATE TRIGGER trg_user_deposit_addresses_cross_registry_owner_guard
BEFORE INSERT OR UPDATE OF user_id,address
ON public.user_deposit_addresses
FOR EACH ROW
EXECUTE FUNCTION public.enforce_canonical_deposit_address_owner();

CREATE TRIGGER trg_profiles_cross_registry_owner_guard
BEFORE INSERT OR UPDATE OF evm_deposit_address,tron_deposit_address,
  btc_deposit_address,ltc_deposit_address
ON public.profiles
FOR EACH ROW
EXECUTE FUNCTION public.enforce_canonical_deposit_address_owner();

COMMENT ON FUNCTION public.normalize_custody_address_key(text) IS
  'Canonicalizes EVM and valid Bech32 addresses case-insensitively while preserving Base58 case.';

COMMENT ON FUNCTION public.enforce_canonical_deposit_address_owner() IS
  'Transaction-serializes and rejects cross-owner address collisions across wallets, both deposit registries and profile address mirrors.';

NOTIFY pgrst, 'reload schema';
COMMIT;
