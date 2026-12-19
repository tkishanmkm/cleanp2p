-- Reconcile the legacy staging schema with the current production access model.
-- Idempotent on the current production schema: legacy profile/nonce objects are
-- repaired only when the inspected old shape is present.
BEGIN;

-- Platform controls are service-role-only at row level. Public roles keep the
-- SELECT grant expected by Supabase/PostgREST, but the policy returns no rows.
ALTER TABLE public.platform_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.platform_settings FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.platform_settings TO anon, authenticated;
GRANT ALL ON TABLE public.platform_settings TO service_role;
DROP POLICY IF EXISTS "Enable all access for service role on platform_settings" ON public.platform_settings;
CREATE POLICY "Enable all access for service role on platform_settings"
  ON public.platform_settings FOR ALL TO service_role
  USING (true) WITH CHECK (true);

-- Nonce rows are private. Workers use the audited SECURITY DEFINER allocator;
-- no API role receives direct table privileges.
ALTER TABLE public.hot_wallet_nonces ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.hot_wallet_nonces FROM PUBLIC, anon, authenticated, service_role;
DROP POLICY IF EXISTS deny_all_hot_wallet_nonces ON public.hot_wallet_nonces;
CREATE POLICY deny_all_hot_wallet_nonces
  ON public.hot_wallet_nonces AS RESTRICTIVE FOR ALL TO PUBLIC
  USING (false) WITH CHECK (false);

-- Service-only administrator registry.
ALTER TABLE public.app_admins ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.app_admins FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.app_admins TO service_role;
DROP POLICY IF EXISTS "Admins can view admins table" ON public.app_admins;
DROP POLICY IF EXISTS app_admins_service_role_all ON public.app_admins;
CREATE POLICY app_admins_service_role_all
  ON public.app_admins FOR ALL TO service_role
  USING (true) WITH CHECK (true);

-- Wallet base tables permit owner-scoped reads only; mutations stay behind
-- trusted server/database functions and RLS.
ALTER TABLE public.wallets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.wallet_assets ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.wallets, public.wallet_assets FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.wallets, public.wallet_assets TO authenticated;
GRANT ALL ON TABLE public.wallets, public.wallet_assets TO service_role;

-- The old staging schema exposed user_wallets as a SECURITY DEFINER view.
-- Switch it to caller privileges so the owner-scoped base-table RLS applies.
DO $legacy_wallet_view$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = 'user_wallets' AND c.relkind = 'v'
  ) THEN
    ALTER VIEW public.user_wallets SET (security_invoker = true);
    REVOKE ALL ON TABLE public.user_wallets FROM PUBLIC, anon;
    GRANT SELECT ON TABLE public.user_wallets TO authenticated, service_role;
  END IF;
END;
$legacy_wallet_view$;

-- Legacy staging was missing the public trader-card projection. Build an
-- allowlisted public table from fields that actually exist in this old schema.
-- Private profile fields (email, DOB, address, KYC, 2FA, admin and wallet
-- material) are never copied. Current production already has the reviewed
-- projection table, so this block is a no-op there.
DO $public_projection$
BEGIN
  IF to_regclass('public.public_profiles') IS NULL THEN
    CREATE TABLE public.public_profiles (
      id uuid PRIMARY KEY,
      username text,
      display_name text,
      avatar_url text,
      photo_url text,
      country text,
      country_code varchar,
      created_at timestamptz,
      is_online boolean,
      is_verified boolean,
      completed_trades integer,
      total_completed_trades integer,
      trade_volume numeric,
      total_volume_usd numeric,
      total_traded_usd numeric,
      positive_feedback integer,
      negative_feedback integer,
      feedback_score numeric,
      avg_payment_time_mins numeric,
      avg_payment_minutes numeric,
      avg_pay_time numeric,
      avg_release_time_mins numeric,
      avg_release_minutes numeric,
      avg_release_time numeric,
      merchant_tier text,
      is_trading_eligible boolean NOT NULL DEFAULT false
    );

    ALTER TABLE public.public_profiles ENABLE ROW LEVEL SECURITY;
    REVOKE ALL ON TABLE public.public_profiles FROM PUBLIC, anon, authenticated, service_role;
    GRANT SELECT ON TABLE public.public_profiles TO anon, authenticated, service_role;
    CREATE POLICY public_profiles_public_read
      ON public.public_profiles FOR SELECT TO anon, authenticated
      USING (true);
    CREATE INDEX public_profiles_username_idx ON public.public_profiles (username);

    INSERT INTO public.public_profiles (
      id, username, display_name, avatar_url, country, created_at, is_online,
      is_trading_eligible
    )
    SELECT
      p.id, p.username, p.display_name, p.avatar_url, p.country, p.created_at,
      COALESCE(p.is_online, false),
      NOT COALESCE(p.is_banned, false) AND NOT COALESCE(p.is_on_hold, false)
    FROM public.profiles p
    ON CONFLICT (id) DO NOTHING;

    CREATE FUNCTION public.sync_public_profile_projection()
    RETURNS trigger
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path = ''
    AS $function$
    BEGIN
      IF TG_OP = 'DELETE' THEN
        DELETE FROM public.public_profiles WHERE id = OLD.id;
        RETURN OLD;
      END IF;

      INSERT INTO public.public_profiles (
        id, username, display_name, avatar_url, country, created_at,
        is_online, is_trading_eligible
      )
      VALUES (
        NEW.id, NEW.username, NEW.display_name, NEW.avatar_url, NEW.country,
        NEW.created_at, COALESCE(NEW.is_online, false),
        NOT COALESCE(NEW.is_banned, false) AND NOT COALESCE(NEW.is_on_hold, false)
      )
      ON CONFLICT (id) DO UPDATE SET
        username = EXCLUDED.username,
        display_name = EXCLUDED.display_name,
        avatar_url = EXCLUDED.avatar_url,
        country = EXCLUDED.country,
        created_at = EXCLUDED.created_at,
        is_online = EXCLUDED.is_online,
        is_trading_eligible = EXCLUDED.is_trading_eligible;

      RETURN NEW;
    END;
    $function$;

    ALTER FUNCTION public.sync_public_profile_projection() OWNER TO postgres;
    REVOKE ALL ON FUNCTION public.sync_public_profile_projection()
      FROM PUBLIC, anon, authenticated, service_role, supabase_auth_admin;
    GRANT EXECUTE ON FUNCTION public.sync_public_profile_projection() TO postgres;

    CREATE TRIGGER trg_sync_public_profile_projection
      AFTER INSERT OR UPDATE OR DELETE ON public.profiles
      FOR EACH ROW EXECUTE FUNCTION public.sync_public_profile_projection();

    COMMENT ON TABLE public.public_profiles IS
      'Allowlisted public trader-card projection; excludes private identity, KYC, wallet and 2FA data.';
  END IF;
END;
$public_projection$;

-- The staging profile schema predates the production security columns and
-- projection. Lock only this legacy shape; production has is_admin and its
-- already-reviewed wider owner/admin column grants, so is left unchanged.
DO $legacy_profile_lockdown$
DECLARE
  v_grant record;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'profiles' AND column_name = 'is_admin'
  ) THEN
    ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;

    -- Remove both table-level and column-level client grants, including grants
    -- which would survive a table-level REVOKE.
    REVOKE ALL ON TABLE public.profiles FROM PUBLIC, anon, authenticated;
    FOR v_grant IN
      SELECT DISTINCT grantee, privilege_type, column_name
      FROM information_schema.column_privileges
      WHERE table_schema = 'public'
        AND table_name = 'profiles'
        AND grantee IN ('PUBLIC', 'anon', 'authenticated')
    LOOP
      EXECUTE format(
        'REVOKE %s (%I) ON TABLE public.profiles FROM %s',
        v_grant.privilege_type,
        v_grant.column_name,
        CASE WHEN v_grant.grantee = 'PUBLIC' THEN 'PUBLIC' ELSE format('%I', v_grant.grantee) END
      );
    END LOOP;

    GRANT SELECT (id, username, display_name, avatar_url, country, preferred_currency,
                  created_at, updated_at, is_online, last_seen_at)
      ON TABLE public.profiles TO authenticated;
    GRANT UPDATE (display_name, avatar_url, country, preferred_currency)
      ON TABLE public.profiles TO authenticated;
    GRANT ALL ON TABLE public.profiles TO service_role;

    DROP POLICY IF EXISTS "Public profiles are viewable by everyone" ON public.profiles;
    DROP POLICY IF EXISTS "Users can update own profile" ON public.profiles;
    DROP POLICY IF EXISTS profiles_select_own ON public.profiles;
    DROP POLICY IF EXISTS profiles_select_admin ON public.profiles;
    DROP POLICY IF EXISTS profiles_update_own ON public.profiles;

    CREATE POLICY profiles_select_own
      ON public.profiles FOR SELECT TO authenticated
      USING ((SELECT auth.uid()) = id);
    CREATE POLICY profiles_select_admin
      ON public.profiles FOR SELECT TO authenticated
      USING ((SELECT public.is_admin()));
    CREATE POLICY profiles_update_own
      ON public.profiles FOR UPDATE TO authenticated
      USING ((SELECT auth.uid()) = id)
      WITH CHECK ((SELECT auth.uid()) = id);
  END IF;
END;
$legacy_profile_lockdown$;

-- Disable legacy SECURITY DEFINER balance-credit and escrow RPCs that accept
-- caller-chosen financial identities/amounts. Current production keeps these
-- old signatures owner-only.
DO $legacy_financial_rpcs$
DECLARE
  v_function regprocedure;
BEGIN
  FOR v_function IN
    SELECT p.oid::regprocedure
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname = ANY (ARRAY[
        'check_is_admin', 'complete_trade', 'credit_user_deposit',
        'handle_new_user', 'ingest_and_credit_deposit',
        'process_confirmed_deposit', 'resolve_system_alert'
      ])
  LOOP
    EXECUTE format(
      'REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role',
      v_function
    );
  END LOOP;

  -- Production-compatible service-only internal helpers. Auth signup triggers
  -- invoke handle_new_user as the table/function owner, not through PostgREST.
  IF to_regprocedure('public.check_is_admin(uuid,uuid)') IS NOT NULL THEN
    GRANT EXECUTE ON FUNCTION public.check_is_admin(uuid,uuid) TO service_role;
    ALTER FUNCTION public.check_is_admin(uuid,uuid) SET search_path = '';
  END IF;
  IF to_regprocedure('public.handle_new_user()') IS NOT NULL THEN
    GRANT EXECUTE ON FUNCTION public.handle_new_user() TO service_role;
    ALTER FUNCTION public.handle_new_user() SET search_path = '';
  END IF;
  IF to_regprocedure('public.resolve_system_alert(uuid,uuid)') IS NOT NULL THEN
    GRANT EXECUTE ON FUNCTION public.resolve_system_alert(uuid,uuid) TO service_role;
    ALTER FUNCTION public.resolve_system_alert(uuid,uuid) SET search_path = '';
  END IF;

  -- The obsolete nonce allocator accepts arbitrary network/address inputs and
  -- is owner-only in production. Workers must use the newer leased allocators.
  IF to_regprocedure('public.allocate_hot_wallet_nonce(text,text,bigint)') IS NOT NULL THEN
    REVOKE ALL ON FUNCTION public.allocate_hot_wallet_nonce(text,text,bigint)
      FROM PUBLIC, anon, authenticated, service_role;
    ALTER FUNCTION public.allocate_hot_wallet_nonce(text,text,bigint) SET search_path = '';
  END IF;
END;
$legacy_financial_rpcs$;

-- Authenticated-only identity-bound helpers remain callable through PostgREST.
REVOKE ALL ON FUNCTION public.is_admin() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_admin() TO authenticated, service_role;
ALTER FUNCTION public.is_admin() SET search_path = '';

REVOKE ALL ON FUNCTION public.set_my_presence(boolean) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.set_my_presence(boolean) TO authenticated;
ALTER FUNCTION public.set_my_presence(boolean) SET search_path = '';

NOTIFY pgrst, 'reload schema';
COMMIT;
