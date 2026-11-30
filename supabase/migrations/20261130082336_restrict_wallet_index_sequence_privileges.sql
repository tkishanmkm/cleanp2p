-- Prevent public API roles from advancing the custodial wallet index sequence.
-- The SECURITY DEFINER profile trigger remains the signup allocation path;
-- trusted backend service_role retains USAGE for controlled maintenance.
REVOKE ALL ON SEQUENCE public.user_wallet_index_seq
  FROM PUBLIC, anon, authenticated;

GRANT USAGE ON SEQUENCE public.user_wallet_index_seq
  TO service_role;
