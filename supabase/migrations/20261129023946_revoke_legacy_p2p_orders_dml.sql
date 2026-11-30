-- The abandoned p2p_orders table is retained for historical reads only.
-- Prevent service-role code from writing legacy orders outside canonical trades.
BEGIN;

REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER
  ON TABLE public.p2p_orders
  FROM PUBLIC, anon, authenticated, service_role;

GRANT SELECT ON TABLE public.p2p_orders TO service_role;

COMMENT ON TABLE public.p2p_orders IS
  'RETIRED legacy orderbook. Historical read-only access for service_role; no direct DML. Current escrow and trade writes must use canonical trades RPCs.';

COMMIT;
