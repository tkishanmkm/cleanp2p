-- RECOVERED STAGING-ONLY SOURCE; NOT PART OF THE DEFAULT SUPABASE MIGRATION CHAIN.
-- Provenance: exact recorded statements recovered read-only from
-- cleanp2p-staging (tazvjyrdondcrdrkggqe), schema_migrations version 20261129025936.
-- The original source file was unavailable locally. This reconstruction preserves
-- the recorded SQL statement text; it is not claimed byte-identical to the source file.
BEGIN;

-- These legacy entry points predate the canonical service-only idempotent
-- withdrawal gateway. They either accept a caller-supplied user id or bypass
-- current KYC/account eligibility checks. The web/API roles must not invoke them.
REVOKE EXECUTE ON FUNCTION public.request_withdrawal(text, text, text, numeric, text)
  FROM PUBLIC, anon, authenticated;

REVOKE EXECUTE ON FUNCTION public.request_withdrawal(uuid, text, text, numeric, numeric, text)
  FROM PUBLIC, anon, authenticated;

REVOKE EXECUTE ON FUNCTION public.request_withdrawal_v2(uuid, text, text, numeric, numeric, text)
  FROM PUBLIC, anon, authenticated;

REVOKE EXECUTE ON FUNCTION public.process_withdrawal_request(uuid, numeric, numeric, numeric, text, text)
  FROM PUBLIC, anon, authenticated;

COMMIT;
