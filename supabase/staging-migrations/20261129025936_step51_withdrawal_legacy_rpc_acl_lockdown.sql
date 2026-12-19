-- STAGING-ONLY RECOVERED-EQUIVALENT SOURCE
-- Original operator artifact was not found in the repository or Git history.
-- Reconstructed on 2026-12-19 from the staging migration ledger, contemporaneous
-- Step 51 progress record, and the surviving catalog ACLs.
--
-- DO NOT run against production. Do not replay against the already-migrated
-- cleanp2p-staging project; version 20261129025936 is already recorded there.
-- Use only against a disposable staging-schema clone containing these exact
-- legacy function signatures.
--
-- Effect: remove client/public EXECUTE from four legacy request entrypoints
-- while preserving service_role EXECUTE for controlled backend maintenance.
-- No function body or financial data is modified.

BEGIN;

DO $step51_preflight$
DECLARE
  missing_signatures text;
  invalid_owners text;
BEGIN
  SELECT string_agg(required.signature, ', ')
    INTO missing_signatures
  FROM (VALUES
    ('public.request_withdrawal(text,text,text,numeric,text)'),
    ('public.request_withdrawal(uuid,text,text,numeric,numeric,text)'),
    ('public.request_withdrawal_v2(uuid,text,text,numeric,numeric,text)'),
    ('public.process_withdrawal_request(uuid,numeric,numeric,numeric,text,text)')
  ) AS required(signature)
  WHERE to_regprocedure(required.signature) IS NULL;

  IF missing_signatures IS NOT NULL THEN
    RAISE EXCEPTION 'STEP51_LEGACY_REQUEST_RPC_PREFLIGHT_MISSING: %', missing_signatures;
  END IF;

  SELECT string_agg(required.signature, ', ')
    INTO invalid_owners
  FROM (VALUES
    ('public.request_withdrawal(text,text,text,numeric,text)'),
    ('public.request_withdrawal(uuid,text,text,numeric,numeric,text)'),
    ('public.request_withdrawal_v2(uuid,text,text,numeric,numeric,text)'),
    ('public.process_withdrawal_request(uuid,numeric,numeric,numeric,text,text)')
  ) AS required(signature)
  JOIN pg_proc p ON p.oid = to_regprocedure(required.signature)
  WHERE NOT p.prosecdef
     OR pg_get_userbyid(p.proowner) <> 'postgres';

  IF invalid_owners IS NOT NULL THEN
    RAISE EXCEPTION 'STEP51_LEGACY_REQUEST_RPC_PREFLIGHT_OWNER_OR_SECURITY_MODE_INVALID: %', invalid_owners;
  END IF;
END;
$step51_preflight$;

REVOKE ALL ON FUNCTION public.request_withdrawal(text,text,text,numeric,text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.request_withdrawal(text,text,text,numeric,text)
  TO service_role;

REVOKE ALL ON FUNCTION public.request_withdrawal(uuid,text,text,numeric,numeric,text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.request_withdrawal(uuid,text,text,numeric,numeric,text)
  TO service_role;

REVOKE ALL ON FUNCTION public.request_withdrawal_v2(uuid,text,text,numeric,numeric,text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.request_withdrawal_v2(uuid,text,text,numeric,numeric,text)
  TO service_role;

REVOKE ALL ON FUNCTION public.process_withdrawal_request(uuid,numeric,numeric,numeric,text,text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.process_withdrawal_request(uuid,numeric,numeric,numeric,text,text)
  TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
