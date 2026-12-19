-- STAGING-ONLY RECOVERED-EQUIVALENT SOURCE
-- Original operator artifact was not found in the repository or Git history.
-- Reconstructed on 2026-12-19 from the staging migration ledger, contemporaneous
-- Step 51 progress record, and the surviving catalog ACLs, taking the later
-- 20261216071932 staging-schema hardening migration into account.
--
-- DO NOT run against production. Do not replay against the already-migrated
-- cleanp2p-staging project; version 20261129030108 is already recorded there.
-- Use only against a disposable staging-schema clone containing these exact
-- legacy function signatures.
--
-- Effect at Step 51: remove client/public EXECUTE from legacy worker-side
-- withdrawal completion/refund/fund-lock and nonce allocator functions while
-- preserving service_role EXECUTE for controlled backend maintenance.
-- The later 20261216071932 staging hardening migration further revokes
-- service_role from allocate_hot_wallet_nonce and makes it owner-only.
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
    ('public.complete_onchain_withdrawal(uuid,text)'),
    ('public.process_failed_withdrawal(uuid,text)'),
    ('public.lock_funds_for_withdrawal(uuid,text,numeric)'),
    ('public.allocate_hot_wallet_nonce(text,text,bigint)')
  ) AS required(signature)
  WHERE to_regprocedure(required.signature) IS NULL;

  IF missing_signatures IS NOT NULL THEN
    RAISE EXCEPTION 'STEP51_WITHDRAWAL_WORKER_RPC_PREFLIGHT_MISSING: %', missing_signatures;
  END IF;

  SELECT string_agg(required.signature, ', ')
    INTO invalid_owners
  FROM (VALUES
    ('public.complete_onchain_withdrawal(uuid,text)'),
    ('public.process_failed_withdrawal(uuid,text)'),
    ('public.lock_funds_for_withdrawal(uuid,text,numeric)'),
    ('public.allocate_hot_wallet_nonce(text,text,bigint)')
  ) AS required(signature)
  JOIN pg_proc p ON p.oid = to_regprocedure(required.signature)
  WHERE NOT p.prosecdef
     OR pg_get_userbyid(p.proowner) <> 'postgres';

  IF invalid_owners IS NOT NULL THEN
    RAISE EXCEPTION 'STEP51_WITHDRAWAL_WORKER_RPC_PREFLIGHT_OWNER_OR_SECURITY_MODE_INVALID: %', invalid_owners;
  END IF;
END;
$step51_preflight$;

REVOKE ALL ON FUNCTION public.complete_onchain_withdrawal(uuid,text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.complete_onchain_withdrawal(uuid,text)
  TO service_role;

REVOKE ALL ON FUNCTION public.process_failed_withdrawal(uuid,text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.process_failed_withdrawal(uuid,text)
  TO service_role;

REVOKE ALL ON FUNCTION public.lock_funds_for_withdrawal(uuid,text,numeric)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.lock_funds_for_withdrawal(uuid,text,numeric)
  TO service_role;

REVOKE ALL ON FUNCTION public.allocate_hot_wallet_nonce(text,text,bigint)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.allocate_hot_wallet_nonce(text,text,bigint)
  TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
