-- WAYONES: database-level prelaunch interlocks for new P2P trade and ad creation.
-- The gate defaults closed and is held in a non-API schema with no role grants.
-- Enabling requires a separate DBA/migration action after independent production
-- custody, KYT, compliance, backup, and release verification.
-- Existing trades remain manageable: this migration only guards new trade INSERTs
-- and publication/activation of advertisements.

BEGIN;

CREATE SCHEMA IF NOT EXISTS private;
REVOKE ALL ON SCHEMA private FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE IF NOT EXISTS private.production_p2p_release_gate (
  id boolean PRIMARY KEY DEFAULT true CHECK (id IS TRUE),
  new_p2p_trades_enabled boolean NOT NULL DEFAULT false,
  p2p_advertisements_enabled boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp()
);

INSERT INTO private.production_p2p_release_gate (
  id,
  new_p2p_trades_enabled,
  p2p_advertisements_enabled,
  updated_at
)
VALUES (true, false, false, pg_catalog.clock_timestamp())
ON CONFLICT (id) DO UPDATE
  SET new_p2p_trades_enabled = false,
      p2p_advertisements_enabled = false,
      updated_at = pg_catalog.clock_timestamp();

ALTER TABLE private.production_p2p_release_gate ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.production_p2p_release_gate FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION private.assert_p2p_production_release(p_capability text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_enabled boolean := false;
BEGIN
  IF p_capability = 'new_trade' THEN
    SELECT g.new_p2p_trades_enabled
      INTO v_enabled
      FROM private.production_p2p_release_gate AS g
     WHERE g.id IS TRUE
     FOR SHARE;

    IF NOT FOUND OR v_enabled IS DISTINCT FROM TRUE THEN
      RAISE EXCEPTION 'New P2P trades are disabled by the database production release gate.'
        USING ERRCODE = '55000', DETAIL = 'PRODUCTION_P2P_TRADE_RELEASE_DISABLED';
    END IF;

    IF NOT EXISTS (
      SELECT 1 FROM public.system_settings AS s
       WHERE s.key = 'prevent_new_trades' AND s.value = 'false'::jsonb
    ) THEN
      RAISE EXCEPTION 'New P2P trades remain prevented by platform controls.'
        USING ERRCODE = '55000', DETAIL = 'PLATFORM_TRADING_DISABLED';
    END IF;

  ELSIF p_capability = 'advertisements' THEN
    SELECT g.p2p_advertisements_enabled
      INTO v_enabled
      FROM private.production_p2p_release_gate AS g
     WHERE g.id IS TRUE
     FOR SHARE;

    IF NOT FOUND OR v_enabled IS DISTINCT FROM TRUE THEN
      RAISE EXCEPTION 'P2P advertisement publication is disabled by the database production release gate.'
        USING ERRCODE = '55000', DETAIL = 'PRODUCTION_P2P_ADS_RELEASE_DISABLED';
    END IF;

    IF NOT EXISTS (
      SELECT 1 FROM public.system_settings AS s
       WHERE s.key = 'prevent_new_ads' AND s.value = 'false'::jsonb
    ) THEN
      RAISE EXCEPTION 'Advertisement publication remains prevented by platform controls.'
        USING ERRCODE = '55000', DETAIL = 'PLATFORM_AD_CREATION_DISABLED';
    END IF;

  ELSE
    RAISE EXCEPTION 'Unknown P2P production capability.'
      USING ERRCODE = '22023', DETAIL = 'PRODUCTION_P2P_CAPABILITY_UNKNOWN';
  END IF;

  -- Emergency, maintenance, and global-kill controls are independent backstops.
  IF NOT EXISTS (
    SELECT 1 FROM public.system_settings AS s
     WHERE s.key = 'emergency_mode' AND s.value = 'false'::jsonb
  ) OR NOT EXISTS (
    SELECT 1 FROM public.system_settings AS s
     WHERE s.key = 'maintenance_mode' AND s.value = 'false'::jsonb
  ) OR NOT EXISTS (
    SELECT 1 FROM public.platform_settings AS p
     WHERE p.id = 1 AND p.global_kill_switch_active IS FALSE
  ) THEN
    RAISE EXCEPTION 'P2P production release is blocked by emergency, maintenance, or global kill controls.'
      USING ERRCODE = '55000', DETAIL = 'PLATFORM_GLOBAL_RELEASE_BLOCKED';
  END IF;
END;
$function$;

REVOKE ALL ON FUNCTION private.assert_p2p_production_release(text)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION private.enforce_p2p_trade_production_release()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  PERFORM private.assert_p2p_production_release('new_trade');
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION private.enforce_p2p_trade_production_release()
  FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS trg_wayones_production_p2p_trade_release_gate ON public.trades;
CREATE TRIGGER trg_wayones_production_p2p_trade_release_gate
BEFORE INSERT ON public.trades
FOR EACH ROW
EXECUTE FUNCTION private.enforce_p2p_trade_production_release();

CREATE OR REPLACE FUNCTION private.enforce_p2p_advertisement_production_release()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_is_published boolean :=
    COALESCE(NEW.active, false)
    OR COALESCE(NEW.is_active, false)
    OR pg_catalog.lower(COALESCE(NEW.status::text, '')) IN ('active', 'published');
BEGIN
  IF v_is_published THEN
    PERFORM private.assert_p2p_production_release('advertisements');
  END IF;
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION private.enforce_p2p_advertisement_production_release()
  FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS trg_wayones_production_p2p_ad_release_gate ON public.ads;
CREATE TRIGGER trg_wayones_production_p2p_ad_release_gate
BEFORE INSERT OR UPDATE OF active, is_active, status ON public.ads
FOR EACH ROW
EXECUTE FUNCTION private.enforce_p2p_advertisement_production_release();

DROP TRIGGER IF EXISTS trg_wayones_production_p2p_ad_release_gate ON public.p2p_ads;
CREATE TRIGGER trg_wayones_production_p2p_ad_release_gate
BEFORE INSERT OR UPDATE OF active, is_active, status ON public.p2p_ads
FOR EACH ROW
EXECUTE FUNCTION private.enforce_p2p_advertisement_production_release();

COMMIT;
