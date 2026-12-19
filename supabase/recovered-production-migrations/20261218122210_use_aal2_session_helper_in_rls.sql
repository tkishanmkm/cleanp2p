-- Route TOTP-enrolled RLS checks through the central statement-level
-- AAL2 helper. Unenrolled users remain allowed; enrolled users must be AAL2.
-- This preserves the existing policy role/action scope and removes repeated
-- per-row auth.* initialization from the RLS expression.

BEGIN;

DO $preflight$
BEGIN
  IF to_regprocedure('public.assert_current_session_aal2(boolean)') IS NULL
     OR NOT pg_catalog.has_function_privilege('authenticated', 'public.assert_current_session_aal2(boolean)', 'EXECUTE') THEN
    RAISE EXCEPTION 'Required authenticated AAL2 session helper is unavailable.';
  END IF;
END;
$preflight$;

ALTER POLICY "Enforce AAL2 when TOTP enrolled (delete)" ON public.internal_transfers
  USING ((SELECT public.assert_current_session_aal2(false)));

ALTER POLICY "Enforce AAL2 when TOTP enrolled (insert)" ON public.internal_transfers
  WITH CHECK ((SELECT public.assert_current_session_aal2(false)));

ALTER POLICY "Enforce AAL2 when TOTP enrolled (update)" ON public.internal_transfers
  USING ((SELECT public.assert_current_session_aal2(false)))
  WITH CHECK ((SELECT public.assert_current_session_aal2(false)));

ALTER POLICY "Enforce AAL2 when TOTP enrolled (delete)" ON public.trades
  USING ((SELECT public.assert_current_session_aal2(false)));

ALTER POLICY "Enforce AAL2 when TOTP enrolled (insert)" ON public.trades
  WITH CHECK ((SELECT public.assert_current_session_aal2(false)));

ALTER POLICY "Enforce AAL2 when TOTP enrolled (update)" ON public.trades
  USING ((SELECT public.assert_current_session_aal2(false)))
  WITH CHECK ((SELECT public.assert_current_session_aal2(false)));

COMMIT;