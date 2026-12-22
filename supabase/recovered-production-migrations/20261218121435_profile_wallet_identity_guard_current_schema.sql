-- Profile wallet identity guard adapted to the live Wayones schema.
-- The retired 20261118154249 candidate expects obsolete wallet columns and
-- user_deposit_addresses.wallet_id; it is intentionally not replayed here.
-- This guard protects only profile-owned wallet_index and HD address identity.

BEGIN;

CREATE SCHEMA IF NOT EXISTS private;

CREATE OR REPLACE FUNCTION private.guard_profile_wallet_identity()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $function$
BEGIN
  IF NEW.wallet_index IS NOT NULL
     AND (NEW.wallet_index < 1 OR NEW.wallet_index > 2147483647) THEN
    RAISE EXCEPTION 'Wallet index must be a positive signed 32-bit integer.'
      USING ERRCODE = '23514';
  END IF;

  -- Authenticated clients must never assign or rewrite server-managed wallet
  -- identity. Signup/provisioning runs as postgres; trusted services may use
  -- the service_role.
  IF current_user NOT IN ('postgres', 'service_role') THEN
    IF TG_OP = 'INSERT' THEN
      IF NEW.wallet_index IS NOT NULL
         OR nullif(pg_catalog.btrim(NEW.evm_deposit_address), '') IS NOT NULL
         OR nullif(pg_catalog.btrim(NEW.tron_deposit_address), '') IS NOT NULL
         OR nullif(pg_catalog.btrim(NEW.btc_deposit_address), '') IS NOT NULL
         OR nullif(pg_catalog.btrim(NEW.ltc_deposit_address), '') IS NOT NULL THEN
        RAISE EXCEPTION 'Wallet identity fields can only be assigned by the trusted provisioning path.'
          USING ERRCODE = '42501';
      END IF;
    ELSIF (
      OLD.wallet_index IS DISTINCT FROM NEW.wallet_index
      OR OLD.evm_deposit_address IS DISTINCT FROM NEW.evm_deposit_address
      OR OLD.tron_deposit_address IS DISTINCT FROM NEW.tron_deposit_address
      OR OLD.btc_deposit_address IS DISTINCT FROM NEW.btc_deposit_address
      OR OLD.ltc_deposit_address IS DISTINCT FROM NEW.ltc_deposit_address
    ) THEN
      RAISE EXCEPTION 'Wallet identity fields can only be changed by the trusted provisioning path.'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF OLD.id IS DISTINCT FROM NEW.id THEN
      RAISE EXCEPTION 'A profile primary-key identity cannot be changed.'
        USING ERRCODE = '23514';
    END IF;

    IF OLD.wallet_index IS NOT NULL
       AND NEW.wallet_index IS DISTINCT FROM OLD.wallet_index THEN
      RAISE EXCEPTION 'An assigned profile wallet_index is immutable.'
        USING ERRCODE = '23514';
    END IF;

    IF nullif(pg_catalog.btrim(OLD.evm_deposit_address), '') IS NOT NULL
       AND pg_catalog.lower(pg_catalog.btrim(NEW.evm_deposit_address))
           IS DISTINCT FROM pg_catalog.lower(pg_catalog.btrim(OLD.evm_deposit_address)) THEN
      RAISE EXCEPTION 'An assigned profile EVM deposit address is immutable.'
        USING ERRCODE = '23514';
    END IF;

    IF nullif(pg_catalog.btrim(OLD.tron_deposit_address), '') IS NOT NULL
       AND pg_catalog.btrim(NEW.tron_deposit_address)
           IS DISTINCT FROM pg_catalog.btrim(OLD.tron_deposit_address) THEN
      RAISE EXCEPTION 'An assigned profile TRON deposit address is immutable.'
        USING ERRCODE = '23514';
    END IF;

    IF nullif(pg_catalog.btrim(OLD.btc_deposit_address), '') IS NOT NULL
       AND pg_catalog.btrim(NEW.btc_deposit_address)
           IS DISTINCT FROM pg_catalog.btrim(OLD.btc_deposit_address) THEN
      RAISE EXCEPTION 'An assigned profile BTC deposit address is immutable.'
        USING ERRCODE = '23514';
    END IF;

    IF nullif(pg_catalog.btrim(OLD.ltc_deposit_address), '') IS NOT NULL
       AND pg_catalog.btrim(NEW.ltc_deposit_address)
           IS DISTINCT FROM pg_catalog.btrim(OLD.ltc_deposit_address) THEN
      RAISE EXCEPTION 'An assigned profile LTC deposit address is immutable.'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NEW;
END;
$function$;

ALTER FUNCTION private.guard_profile_wallet_identity() OWNER TO postgres;
REVOKE ALL PRIVILEGES ON FUNCTION private.guard_profile_wallet_identity()
  FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS wayones_profile_wallet_identity_guard ON public.profiles;
CREATE TRIGGER wayones_profile_wallet_identity_guard
  BEFORE INSERT OR UPDATE OF
    id,
    wallet_index,
    evm_deposit_address,
    tron_deposit_address,
    btc_deposit_address,
    ltc_deposit_address
  ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION private.guard_profile_wallet_identity();

DO $verify_profile_wallet_identity_guard$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_trigger t
    JOIN pg_catalog.pg_class c ON c.oid=t.tgrelid
    JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public'
      AND c.relname='profiles'
      AND t.tgname='wayones_profile_wallet_identity_guard'
      AND NOT t.tgisinternal
      AND t.tgenabled IN ('O','A')
  ) THEN
    RAISE EXCEPTION 'Profile wallet identity guard trigger installation verification failed.';
  END IF;
END;
$verify_profile_wallet_identity_guard$;

COMMIT;