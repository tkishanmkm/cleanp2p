-- Disable obsolete non-idempotent admin balance adjustment overloads.
-- The audited wallet_assets RPC is retained; UI adjustment remains feature-gated.
BEGIN;

REVOKE EXECUTE ON FUNCTION public.admin_adjust_balance(varchar,uuid,varchar,varchar,numeric,text)
  FROM PUBLIC, anon, authenticated, service_role, supabase_auth_admin;
REVOKE EXECUTE ON FUNCTION public.admin_adjust_balance(text,uuid,varchar,varchar,numeric)
  FROM PUBLIC, anon, authenticated, service_role, supabase_auth_admin;
REVOKE EXECUTE ON FUNCTION public.admin_adjust_balance(text,uuid,text,text,numeric)
  FROM PUBLIC, anon, authenticated, service_role, supabase_auth_admin;
REVOKE EXECUTE ON FUNCTION public.admin_adjust_balance(uuid,uuid,text,text,numeric,text)
  FROM PUBLIC, anon, authenticated, service_role, supabase_auth_admin;

GRANT EXECUTE ON FUNCTION public.admin_adjust_balance(varchar,uuid,varchar,varchar,numeric,text) TO postgres;
GRANT EXECUTE ON FUNCTION public.admin_adjust_balance(text,uuid,varchar,varchar,numeric) TO postgres;
GRANT EXECUTE ON FUNCTION public.admin_adjust_balance(text,uuid,text,text,numeric) TO postgres;
GRANT EXECUTE ON FUNCTION public.admin_adjust_balance(uuid,uuid,text,text,numeric,text) TO postgres;

COMMENT ON FUNCTION public.admin_adjust_balance(varchar,uuid,varchar,varchar,numeric,text) IS
  'RETIRED: legacy non-idempotent admin balance adjustment. Use audited admin_adjust_wallet_asset_balance after its feature gate is approved.';
COMMENT ON FUNCTION public.admin_adjust_balance(text,uuid,varchar,varchar,numeric) IS
  'RETIRED: legacy non-idempotent admin balance adjustment. Use audited admin_adjust_wallet_asset_balance after its feature gate is approved.';
COMMENT ON FUNCTION public.admin_adjust_balance(text,uuid,text,text,numeric) IS
  'RETIRED: legacy non-idempotent admin balance adjustment. Use audited admin_adjust_wallet_asset_balance after its feature gate is approved.';
COMMENT ON FUNCTION public.admin_adjust_balance(uuid,uuid,text,text,numeric,text) IS
  'RETIRED: legacy non-idempotent admin balance adjustment. Use audited admin_adjust_wallet_asset_balance after its feature gate is approved.';

COMMIT;
