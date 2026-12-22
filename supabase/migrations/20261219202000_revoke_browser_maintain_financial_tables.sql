-- Remove PostgreSQL 17 table-maintenance and anonymous transfer-read
-- privileges from browser roles without changing public ad browsing or the
-- authenticated participant-read / service-role write model for transfers.
BEGIN;

REVOKE MAINTAIN
  ON TABLE public.ads, public.p2p_ads, public.transfers
  FROM PUBLIC, anon, authenticated;

-- Anonymous users have no transfer-read policy and do not need the table ACL.
-- Keep authenticated participant reads and service_role access unchanged.
REVOKE SELECT
  ON TABLE public.transfers
  FROM PUBLIC, anon;

COMMIT;
