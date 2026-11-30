-- Generic hot-wallet nonce helpers are internal implementation details.
-- Current operation-bound allocators serialize directly on hot_wallet_nonces;
-- they no longer call these legacy helper overloads. Keep helpers postgres-only.
BEGIN;

DO $dependencies$
DECLARE
    v_withdrawal_allocator regprocedure :=
        to_regprocedure('public.allocate_onchain_withdrawal_nonce(uuid,text,text,text,bigint)');
    v_gas_allocator regprocedure :=
        to_regprocedure('public.allocate_gas_funding_nonce(uuid,text,text,text,bigint)');
BEGIN
    IF to_regprocedure('public.allocate_hot_wallet_nonce(integer)') IS NULL
       OR to_regprocedure('public.allocate_hot_wallet_nonce(text,text,bigint)') IS NULL
       OR v_withdrawal_allocator IS NULL
       OR v_gas_allocator IS NULL THEN
        RAISE EXCEPTION 'Required hot-wallet nonce helpers or operation-bound allocators are missing';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM pg_catalog.pg_proc p
        WHERE p.oid IN (
            'public.allocate_hot_wallet_nonce(integer)'::regprocedure,
            'public.allocate_hot_wallet_nonce(text,text,bigint)'::regprocedure,
            v_withdrawal_allocator,
            v_gas_allocator
        )
          AND (
              p.prosecdef IS NOT TRUE
              OR pg_catalog.pg_get_userbyid(p.proowner) <> 'postgres'
              OR NOT ('search_path=""' = ANY(coalesce(p.proconfig, ARRAY[]::text[])))
          )
    ) THEN
        RAISE EXCEPTION 'Hot-wallet nonce functions must be postgres-owned SECURITY DEFINER routines with an empty search_path';
    END IF;

    IF pg_catalog.strpos(pg_catalog.pg_get_functiondef(v_withdrawal_allocator),
                         'public.allocate_hot_wallet_nonce(') > 0
       OR pg_catalog.strpos(pg_catalog.pg_get_functiondef(v_gas_allocator),
                            'public.allocate_hot_wallet_nonce(') > 0 THEN
        RAISE EXCEPTION 'Operation-bound nonce allocators unexpectedly call the retired generic helper; reconcile before revoking';
    END IF;
END;
$dependencies$;

ALTER FUNCTION public.allocate_hot_wallet_nonce(integer)
    SET search_path = '';
ALTER FUNCTION public.allocate_hot_wallet_nonce(text, text, bigint)
    SET search_path = '';

REVOKE ALL ON FUNCTION public.allocate_hot_wallet_nonce(integer)
    FROM PUBLIC, anon, authenticated, service_role, supabase_auth_admin;
REVOKE ALL ON FUNCTION public.allocate_hot_wallet_nonce(text, text, bigint)
    FROM PUBLIC, anon, authenticated, service_role, supabase_auth_admin;

GRANT EXECUTE ON FUNCTION public.allocate_hot_wallet_nonce(integer)
    TO postgres;
GRANT EXECUTE ON FUNCTION public.allocate_hot_wallet_nonce(text, text, bigint)
    TO postgres;

COMMENT ON FUNCTION public.allocate_hot_wallet_nonce(integer) IS
    'Internal-only hot-wallet nonce counter primitive. Use operation-bound withdrawal/gas-funding RPCs; direct API execution is revoked.';
COMMENT ON FUNCTION public.allocate_hot_wallet_nonce(text, text, bigint) IS
    'Internal-only hot-wallet nonce counter primitive. Use operation-bound withdrawal/gas-funding RPCs; direct API execution is revoked.';

NOTIFY pgrst, 'reload schema';

COMMIT;
