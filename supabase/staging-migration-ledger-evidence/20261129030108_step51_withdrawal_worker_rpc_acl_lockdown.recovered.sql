-- RECOVERED STAGING-ONLY SOURCE; NOT PART OF THE DEFAULT SUPABASE MIGRATION CHAIN.
-- Provenance: exact recorded statements recovered read-only from
-- cleanp2p-staging (tazvjyrdondcrdrkggqe), schema_migrations version 20261129030108.
-- The original source file was unavailable locally. This reconstruction preserves
-- the recorded SQL statement text; it is not claimed byte-identical to the source file.
BEGIN;

-- These are legacy SECURITY DEFINER routines that can mutate withdrawal
-- liabilities, refund balances, or allocate global hot-wallet nonces.
-- Current workers call them with the trusted service_role key; browser/API
-- roles must not be able to invoke them directly.
REVOKE EXECUTE ON FUNCTION public.complete_onchain_withdrawal(uuid, text)
  FROM PUBLIC, anon, authenticated;

REVOKE EXECUTE ON FUNCTION public.process_failed_withdrawal(uuid, text)
  FROM PUBLIC, anon, authenticated;

REVOKE EXECUTE ON FUNCTION public.lock_funds_for_withdrawal(uuid, text, numeric)
  FROM PUBLIC, anon, authenticated;

REVOKE EXECUTE ON FUNCTION public.allocate_hot_wallet_nonce(text, text, bigint)
  FROM PUBLIC, anon, authenticated;

COMMIT;
