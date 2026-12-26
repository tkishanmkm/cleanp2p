-- The legacy security-invoker wallet view is read-only for API roles.
BEGIN;
DO $view_guard$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relname='user_wallets' AND c.relkind='v'
  ) THEN
    REVOKE ALL ON TABLE public.user_wallets FROM PUBLIC, anon, authenticated, service_role;
    GRANT SELECT ON TABLE public.user_wallets TO authenticated, service_role;
  END IF;
END;
$view_guard$;
NOTIFY pgrst, 'reload schema';
COMMIT;
