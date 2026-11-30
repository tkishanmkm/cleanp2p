-- Retire old service-role mutation entry points for the abandoned p2p_orders
-- model and superseded balance/escrow writers. The canonical trades/wallet_assets
-- RPCs remain available. PostgreSQL owner access is retained for controlled ops.
BEGIN;

REVOKE EXECUTE ON FUNCTION public.auto_cancel_expired_p2p_trades(integer)
  FROM PUBLIC, anon, authenticated, service_role, supabase_auth_admin;
REVOKE EXECUTE ON FUNCTION public.cancel_expired_trades()
  FROM PUBLIC, anon, authenticated, service_role, supabase_auth_admin;
REVOKE EXECUTE ON FUNCTION public.expire_unpaid_p2p_trades(integer)
  FROM PUBLIC, anon, authenticated, service_role, supabase_auth_admin;
REVOKE EXECUTE ON FUNCTION public.refund_p2p_escrow(uuid,uuid,numeric,text)
  FROM PUBLIC, anon, authenticated, service_role, supabase_auth_admin;

REVOKE EXECUTE ON FUNCTION public.complete_trade(uuid)
  FROM PUBLIC, anon, authenticated, service_role, supabase_auth_admin;
REVOKE EXECUTE ON FUNCTION public.complete_trade_atomic(uuid)
  FROM PUBLIC, anon, authenticated, service_role, supabase_auth_admin;
REVOKE EXECUTE ON FUNCTION public.credit_user_balance(uuid,text,text,numeric)
  FROM PUBLIC, anon, authenticated, service_role, supabase_auth_admin;
REVOKE EXECUTE ON FUNCTION public.refund_trade_escrow_to_seller(uuid,uuid,text)
  FROM PUBLIC, anon, authenticated, service_role, supabase_auth_admin;
REVOKE EXECUTE ON FUNCTION public.release_escrow_to_buyer(uuid)
  FROM PUBLIC, anon, authenticated, service_role, supabase_auth_admin;

GRANT EXECUTE ON FUNCTION public.auto_cancel_expired_p2p_trades(integer) TO postgres;
GRANT EXECUTE ON FUNCTION public.cancel_expired_trades() TO postgres;
GRANT EXECUTE ON FUNCTION public.expire_unpaid_p2p_trades(integer) TO postgres;
GRANT EXECUTE ON FUNCTION public.refund_p2p_escrow(uuid,uuid,numeric,text) TO postgres;
GRANT EXECUTE ON FUNCTION public.complete_trade(uuid) TO postgres;
GRANT EXECUTE ON FUNCTION public.complete_trade_atomic(uuid) TO postgres;
GRANT EXECUTE ON FUNCTION public.credit_user_balance(uuid,text,text,numeric) TO postgres;
GRANT EXECUTE ON FUNCTION public.refund_trade_escrow_to_seller(uuid,uuid,text) TO postgres;
GRANT EXECUTE ON FUNCTION public.release_escrow_to_buyer(uuid) TO postgres;

COMMENT ON FUNCTION public.auto_cancel_expired_p2p_trades(integer) IS
  'RETIRED: legacy p2p_orders flow. Service-role execution disabled; use canonical trades escrow workflow.';
COMMENT ON FUNCTION public.cancel_expired_trades() IS
  'RETIRED: legacy p2p_orders flow. Service-role execution disabled; use canonical trades escrow workflow.';
COMMENT ON FUNCTION public.expire_unpaid_p2p_trades(integer) IS
  'RETIRED: legacy p2p_orders flow. Service-role execution disabled; use canonical trades escrow workflow.';
COMMENT ON FUNCTION public.refund_p2p_escrow(uuid,uuid,numeric,text) IS
  'RETIRED: legacy p2p_orders refund writer. Service-role execution disabled; use canonical trades escrow workflow.';
COMMENT ON FUNCTION public.complete_trade(uuid) IS
  'RETIRED: superseded trade settlement writer. Service-role execution disabled; use canonical trades settlement RPCs.';
COMMENT ON FUNCTION public.complete_trade_atomic(uuid) IS
  'RETIRED: superseded trade settlement writer. Service-role execution disabled; use canonical trades settlement RPCs.';
COMMENT ON FUNCTION public.credit_user_balance(uuid,text,text,numeric) IS
  'RETIRED: superseded direct wallet credit writer. Service-role execution disabled; use canonical deposit RPC.';
COMMENT ON FUNCTION public.refund_trade_escrow_to_seller(uuid,uuid,text) IS
  'RETIRED: superseded escrow refund writer. Service-role execution disabled; use canonical trade cancellation/refund RPCs.';
COMMENT ON FUNCTION public.release_escrow_to_buyer(uuid) IS
  'RETIRED: superseded escrow release writer. Service-role execution disabled; use canonical trades escrow release RPC.';

NOTIFY pgrst, 'reload schema';
COMMIT;
