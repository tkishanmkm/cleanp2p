-- The historical cancellation RPC mutates deprecated wallets and can create unfunded/duplicate refunds.
BEGIN;
REVOKE ALL ON FUNCTION public.cancel_trade_and_release_escrow(UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.cancel_trade_and_release_escrow(UUID, TEXT)
  TO postgres;
COMMENT ON FUNCTION public.cancel_trade_and_release_escrow(UUID, TEXT) IS
  'RETIRED: legacy cancellation writer targets deprecated wallets/available/locked fields. Use cancel_p2p_trade through the canonical trusted server path.';
COMMIT;
