-- Combine owner and admin profile SELECT predicates to avoid duplicate
-- permissive-policy evaluation without changing who can read which rows.
BEGIN;
DO $profile_policy$
BEGIN
  IF to_regclass('public.profiles') IS NOT NULL THEN
    DROP POLICY IF EXISTS profiles_select_own ON public.profiles;
    DROP POLICY IF EXISTS profiles_select_admin ON public.profiles;
    DROP POLICY IF EXISTS profiles_select_owner_or_admin ON public.profiles;
    CREATE POLICY profiles_select_owner_or_admin
      ON public.profiles
      FOR SELECT
      TO authenticated
      USING (((SELECT auth.uid()) = id) OR (SELECT public.is_admin()));
  END IF;
END;
$profile_policy$;
NOTIFY pgrst, 'reload schema';
COMMIT;
