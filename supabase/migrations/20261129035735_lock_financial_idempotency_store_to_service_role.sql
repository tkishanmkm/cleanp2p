BEGIN;

-- Idempotency fingerprints and saved operation receipts are internal financial
-- control data. The application only accesses them through service-role RPCs.
ALTER TABLE public.financial_idempotency_keys ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can read own idempotency keys"
  ON public.financial_idempotency_keys;

REVOKE ALL PRIVILEGES ON TABLE public.financial_idempotency_keys
  FROM PUBLIC, anon, authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE
  ON TABLE public.financial_idempotency_keys
  TO service_role;

COMMIT;
