-- Keep profile owner authorization identical while evaluating auth.uid()
-- once per statement as an init plan instead of once per candidate row.
BEGIN;

DO $preflight$
DECLARE
  v_select text;
  v_update text;
  v_check text;
BEGIN
  SELECT qual INTO v_select
  FROM pg_policies
  WHERE schemaname='public' AND tablename='profiles'
    AND policyname='profiles_select_own' AND cmd='SELECT';

  SELECT qual, with_check INTO v_update, v_check
  FROM pg_policies
  WHERE schemaname='public' AND tablename='profiles'
    AND policyname='profiles_update_own' AND cmd='UPDATE';

  IF v_select IS DISTINCT FROM '((auth.uid() IS NOT NULL) AND (auth.uid() = id))'
     OR v_update IS DISTINCT FROM '((auth.uid() IS NOT NULL) AND (auth.uid() = id))'
     OR v_check IS DISTINCT FROM '((auth.uid() IS NOT NULL) AND (auth.uid() = id))' THEN
    RAISE EXCEPTION 'Profile owner policies differ from the reviewed preflight; refusing to replace them.';
  END IF;
END;
$preflight$;

DROP POLICY profiles_select_own ON public.profiles;
CREATE POLICY profiles_select_own
  ON public.profiles
  FOR SELECT
  TO authenticated
  USING ((SELECT auth.uid()) = id);

DROP POLICY profiles_update_own ON public.profiles;
CREATE POLICY profiles_update_own
  ON public.profiles
  FOR UPDATE
  TO authenticated
  USING ((SELECT auth.uid()) = id)
  WITH CHECK ((SELECT auth.uid()) = id);

COMMIT;
