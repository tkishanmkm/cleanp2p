-- Replace the privileged public_profiles view with a separately stored,
-- allowlisted projection. This keeps the public API shape while removing the
-- SECURITY DEFINER view and preventing it from bypassing profiles RLS.
BEGIN;

DO $preflight$
DECLARE
  v_kind "char";
BEGIN
  SELECT c.relkind INTO v_kind
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relname = 'public_profiles';

  IF v_kind IS DISTINCT FROM 'v' THEN
    RAISE EXCEPTION 'Expected public.public_profiles to be the reviewed view; found %.', v_kind;
  END IF;

  IF to_regclass('public.public_profiles_projection') IS NOT NULL THEN
    RAISE EXCEPTION 'public.public_profiles_projection already exists; refusing to overwrite it.';
  END IF;

  IF to_regclass('public.profiles') IS NULL THEN
    RAISE EXCEPTION 'Required public.profiles table is missing.';
  END IF;

  IF NOT (
    SELECT count(*) = 33
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'profiles'
      AND column_name = ANY (ARRAY[
        'id', 'username', 'display_name', 'avatar_url', 'photo_url', 'country',
        'country_code', 'created_at', 'is_online', 'is_verified',
        'completed_trades', 'total_completed_trades', 'trade_volume',
        'total_volume_usd', 'total_traded_usd', 'positive_feedback',
        'negative_feedback', 'feedback_score', 'avg_payment_time_mins',
        'avg_payment_minutes', 'avg_pay_time', 'avg_release_time_mins',
        'avg_release_minutes', 'avg_release_time', 'merchant_tier',
        'status', 'account_status', 'is_banned', 'is_suspended',
        'is_restricted', 'is_on_hold', 'is_emergency_frozen', 'is_minor_restricted'
      ])
  ) THEN
    RAISE EXCEPTION 'Required profile projection columns are incomplete.';
  END IF;
END;
$preflight$;

-- Block concurrent profile writes across the backfill and trigger install
-- so a profile update cannot be lost between those two operations.
LOCK TABLE public.profiles IN SHARE ROW EXCLUSIVE MODE;

-- CTAS copies the exact output column names and types of the reviewed
-- public_profiles view without copying any underlying profile rows yet.
CREATE TABLE public.public_profiles_projection AS
SELECT * FROM public.public_profiles
WITH NO DATA;

ALTER TABLE public.public_profiles_projection
  ALTER COLUMN id SET NOT NULL;
ALTER TABLE public.public_profiles_projection
  ADD CONSTRAINT public_profiles_projection_pkey PRIMARY KEY (id);

-- Backfill the sanitized projection before replacing the view. This is
-- transactional, so readers never observe a missing public_profiles relation.
INSERT INTO public.public_profiles_projection
SELECT * FROM public.public_profiles;

DROP VIEW public.public_profiles;
ALTER TABLE public.public_profiles_projection RENAME TO public_profiles;
ALTER TABLE public.public_profiles OWNER TO postgres;

ALTER TABLE public.public_profiles ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.public_profiles FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.public_profiles TO anon, authenticated, service_role;

CREATE POLICY public_profiles_public_read
  ON public.public_profiles
  FOR SELECT TO anon, authenticated
  USING (true);

CREATE INDEX IF NOT EXISTS public_profiles_username_idx
  ON public.public_profiles (username);

-- The trigger mirrors only public trader-card fields. No email, phone, DOB,
-- postal address, KYC identifiers/documents, wallet addresses, 2FA secrets,
-- recovery hashes, or admin-security fields enter this table.
CREATE OR REPLACE FUNCTION public.sync_public_profile_projection()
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
    id,
    username,
    display_name,
    avatar_url,
    photo_url,
    country,
    country_code,
    created_at,
    is_online,
    is_verified,
    completed_trades,
    total_completed_trades,
    trade_volume,
    total_volume_usd,
    total_traded_usd,
    positive_feedback,
    negative_feedback,
    feedback_score,
    avg_payment_time_mins,
    avg_payment_minutes,
    avg_pay_time,
    avg_release_time_mins,
    avg_release_minutes,
    avg_release_time,
    merchant_tier,
    is_trading_eligible
  )
  VALUES (
    NEW.id,
    NEW.username,
    NEW.display_name,
    NEW.avatar_url,
    NEW.photo_url,
    NEW.country,
    NEW.country_code,
    NEW.created_at,
    NEW.is_online,
    NEW.is_verified,
    NEW.completed_trades,
    NEW.total_completed_trades,
    NEW.trade_volume,
    NEW.total_volume_usd,
    NEW.total_traded_usd,
    NEW.positive_feedback,
    NEW.negative_feedback,
    NEW.feedback_score,
    NEW.avg_payment_time_mins,
    NEW.avg_payment_minutes,
    NEW.avg_pay_time,
    NEW.avg_release_time_mins,
    NEW.avg_release_minutes,
    NEW.avg_release_time,
    NEW.merchant_tier,
    (
      LOWER(COALESCE(NEW.status::TEXT, '')) = 'active'
      AND LOWER(COALESCE(NEW.account_status, 'active')) = 'active'
      AND NOT COALESCE(NEW.is_banned, FALSE)
      AND NOT COALESCE(NEW.is_suspended, FALSE)
      AND NOT COALESCE(NEW.is_restricted, FALSE)
      AND NOT COALESCE(NEW.is_on_hold, FALSE)
      AND NOT COALESCE(NEW.is_emergency_frozen, FALSE)
      AND NOT COALESCE(NEW.is_minor_restricted, FALSE)
    )
  )
  ON CONFLICT (id) DO UPDATE SET
    username = EXCLUDED.username,
    display_name = EXCLUDED.display_name,
    avatar_url = EXCLUDED.avatar_url,
    photo_url = EXCLUDED.photo_url,
    country = EXCLUDED.country,
    country_code = EXCLUDED.country_code,
    created_at = EXCLUDED.created_at,
    is_online = EXCLUDED.is_online,
    is_verified = EXCLUDED.is_verified,
    completed_trades = EXCLUDED.completed_trades,
    total_completed_trades = EXCLUDED.total_completed_trades,
    trade_volume = EXCLUDED.trade_volume,
    total_volume_usd = EXCLUDED.total_volume_usd,
    total_traded_usd = EXCLUDED.total_traded_usd,
    positive_feedback = EXCLUDED.positive_feedback,
    negative_feedback = EXCLUDED.negative_feedback,
    feedback_score = EXCLUDED.feedback_score,
    avg_payment_time_mins = EXCLUDED.avg_payment_time_mins,
    avg_payment_minutes = EXCLUDED.avg_payment_minutes,
    avg_pay_time = EXCLUDED.avg_pay_time,
    avg_release_time_mins = EXCLUDED.avg_release_time_mins,
    avg_release_minutes = EXCLUDED.avg_release_minutes,
    avg_release_time = EXCLUDED.avg_release_time,
    merchant_tier = EXCLUDED.merchant_tier,
    is_trading_eligible = EXCLUDED.is_trading_eligible;

  RETURN NEW;
END;
$function$;

ALTER FUNCTION public.sync_public_profile_projection() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.sync_public_profile_projection()
  FROM PUBLIC, anon, authenticated, service_role, supabase_auth_admin;
GRANT EXECUTE ON FUNCTION public.sync_public_profile_projection() TO postgres;

DROP TRIGGER IF EXISTS trg_sync_public_profile_projection ON public.profiles;
CREATE TRIGGER trg_sync_public_profile_projection
AFTER INSERT OR UPDATE OR DELETE ON public.profiles
FOR EACH ROW
EXECUTE FUNCTION public.sync_public_profile_projection();

COMMENT ON TABLE public.public_profiles IS
  'Allowlisted public trader-card projection; synchronized by a server-owned profiles trigger. Contains no private identity or wallet data.';

NOTIFY pgrst, 'reload schema';
COMMIT;
