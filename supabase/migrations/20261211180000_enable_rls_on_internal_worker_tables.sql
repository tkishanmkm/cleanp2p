-- Defense-in-depth: enable RLS and explicit deny-all policies on internal
-- worker and cron state tables while preserving postgres-owned SECURITY DEFINER
-- access for scheduled cron and confirmation-worker routines.
BEGIN;

DO $$
DECLARE
  v_table text;
  v_tables text[] := ARRAY[
    'wallet_cron_auth',
    'wallet_cron_state',
    'wallet_cron_runs',
    'deposit_confirmation_worker_auth',
    'deposit_confirmation_worker_requests'
  ];
BEGIN
  IF to_regnamespace('internal') IS NULL THEN
    RAISE EXCEPTION 'Required schema internal does not exist.';
  END IF;

  FOREACH v_table IN ARRAY v_tables LOOP
    IF to_regclass(format('internal.%I', v_table)) IS NULL THEN
      RAISE EXCEPTION 'Required internal table internal.% does not exist.', v_table;
    END IF;
  END LOOP;
END
$$;

REVOKE ALL ON SCHEMA internal FROM PUBLIC, anon, authenticated, service_role;

ALTER TABLE internal.wallet_cron_auth ENABLE ROW LEVEL SECURITY;
ALTER TABLE internal.wallet_cron_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE internal.wallet_cron_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE internal.deposit_confirmation_worker_auth ENABLE ROW LEVEL SECURITY;
ALTER TABLE internal.deposit_confirmation_worker_requests ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE
  internal.wallet_cron_auth,
  internal.wallet_cron_state,
  internal.wallet_cron_runs,
  internal.deposit_confirmation_worker_auth,
  internal.deposit_confirmation_worker_requests
FROM PUBLIC, anon, authenticated, service_role;

DROP POLICY IF EXISTS internal_wallet_cron_auth_deny_all ON internal.wallet_cron_auth;
CREATE POLICY internal_wallet_cron_auth_deny_all
  ON internal.wallet_cron_auth
  AS RESTRICTIVE
  FOR ALL
  TO PUBLIC
  USING (false)
  WITH CHECK (false);

DROP POLICY IF EXISTS internal_wallet_cron_state_deny_all ON internal.wallet_cron_state;
CREATE POLICY internal_wallet_cron_state_deny_all
  ON internal.wallet_cron_state
  AS RESTRICTIVE
  FOR ALL
  TO PUBLIC
  USING (false)
  WITH CHECK (false);

DROP POLICY IF EXISTS internal_wallet_cron_runs_deny_all ON internal.wallet_cron_runs;
CREATE POLICY internal_wallet_cron_runs_deny_all
  ON internal.wallet_cron_runs
  AS RESTRICTIVE
  FOR ALL
  TO PUBLIC
  USING (false)
  WITH CHECK (false);

DROP POLICY IF EXISTS internal_deposit_confirmation_worker_auth_deny_all ON internal.deposit_confirmation_worker_auth;
CREATE POLICY internal_deposit_confirmation_worker_auth_deny_all
  ON internal.deposit_confirmation_worker_auth
  AS RESTRICTIVE
  FOR ALL
  TO PUBLIC
  USING (false)
  WITH CHECK (false);

DROP POLICY IF EXISTS internal_deposit_confirmation_worker_requests_deny_all ON internal.deposit_confirmation_worker_requests;
CREATE POLICY internal_deposit_confirmation_worker_requests_deny_all
  ON internal.deposit_confirmation_worker_requests
  AS RESTRICTIVE
  FOR ALL
  TO PUBLIC
  USING (false)
  WITH CHECK (false);

COMMIT;
