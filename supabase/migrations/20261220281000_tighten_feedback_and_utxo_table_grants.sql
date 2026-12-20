-- Remove browser table privileges that have no matching client policy or caller.
-- Workers continue to access UTXO reservations through the service-role client.
BEGIN;

DO $preflight$
DECLARE
  v_feedbacks oid := to_regclass('public.feedbacks');
  v_reservations oid := to_regclass('public.utxo_reservations');
  v_feedbacks_rls boolean;
  v_reservations_rls boolean;
BEGIN
  IF v_feedbacks IS NULL OR v_reservations IS NULL THEN
    RAISE EXCEPTION 'Expected feedbacks and utxo_reservations tables are required.';
  END IF;

  SELECT relrowsecurity INTO v_feedbacks_rls FROM pg_catalog.pg_class WHERE oid = v_feedbacks;
  SELECT relrowsecurity INTO v_reservations_rls FROM pg_catalog.pg_class WHERE oid = v_reservations;

  IF NOT v_feedbacks_rls OR NOT v_reservations_rls THEN
    RAISE EXCEPTION 'RLS must remain enabled on feedbacks and utxo_reservations.';
  END IF;

  IF NOT pg_catalog.has_table_privilege('service_role', v_feedbacks, 'INSERT')
     OR NOT pg_catalog.has_table_privilege('service_role', v_reservations, 'SELECT') THEN
    RAISE EXCEPTION 'Expected server-side feedback and UTXO reservation access is missing.';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'feedbacks'
      AND cmd IN ('INSERT', 'ALL')
      AND (roles && ARRAY['anon'::name, 'public'::name])
  ) THEN
    RAISE EXCEPTION 'An anonymous feedback insert policy exists; review before removing its table grant.';
  END IF;
END;
$preflight$;

REVOKE INSERT ON TABLE public.feedbacks FROM anon;
REVOKE SELECT ON TABLE public.utxo_reservations FROM anon, authenticated;

DO $verify$
BEGIN
  IF pg_catalog.has_table_privilege('anon', 'public.feedbacks', 'INSERT')
     OR pg_catalog.has_table_privilege('anon', 'public.utxo_reservations', 'SELECT')
     OR pg_catalog.has_table_privilege('authenticated', 'public.utxo_reservations', 'SELECT') THEN
    RAISE EXCEPTION 'Unnecessary browser table privilege remains after grant tightening.';
  END IF;

  IF NOT pg_catalog.has_table_privilege('service_role', 'public.feedbacks', 'INSERT')
     OR NOT pg_catalog.has_table_privilege('service_role', 'public.utxo_reservations', 'SELECT') THEN
    RAISE EXCEPTION 'Server-side feedback/UTXO reservation privileges changed unexpectedly.';
  END IF;
END;
$verify$;

COMMIT;
