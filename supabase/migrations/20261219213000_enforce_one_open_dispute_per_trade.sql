-- Enforce one open dispute per trade at the database boundary.
-- The canonical raise_trade_dispute RPC already locks the parent trade row;
-- this unique partial index also protects trusted service-role/manual writers.
BEGIN;

DO $preflight$
BEGIN
  IF pg_catalog.to_regclass('public.disputes') IS NULL THEN
    RAISE EXCEPTION 'The disputes table is required for the single-open-case invariant';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.disputes
    WHERE status = 'open'::public.dispute_status
      AND trade_id IS NOT NULL
    GROUP BY trade_id
    HAVING COUNT(*) > 1
  ) THEN
    RAISE EXCEPTION 'Duplicate open dispute cases exist; reconcile them before enabling the unique index'
      USING ERRCODE = '23505',
            DETAIL = 'DUPLICATE_OPEN_DISPUTES_REQUIRE_MANUAL_RECONCILIATION';
  END IF;
END;
$preflight$;

CREATE UNIQUE INDEX IF NOT EXISTS disputes_one_open_per_trade_uidx
  ON public.disputes (trade_id)
  WHERE status = 'open'::public.dispute_status
    AND trade_id IS NOT NULL;

DO $postconditions$
DECLARE
  v_index_oid oid;
BEGIN
  SELECT i.indexrelid
    INTO v_index_oid
    FROM pg_catalog.pg_index i
    JOIN pg_catalog.pg_class idx ON idx.oid = i.indexrelid
    JOIN pg_catalog.pg_class tbl ON tbl.oid = i.indrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = tbl.relnamespace
   WHERE n.nspname = 'public'
     AND tbl.relname = 'disputes'
     AND idx.relname = 'disputes_one_open_per_trade_uidx'
     AND i.indisunique IS TRUE
     AND i.indisvalid IS TRUE
     AND pg_catalog.pg_get_expr(i.indpred, i.indrelid) ILIKE '%status = ''open''%'
     AND pg_catalog.pg_get_expr(i.indpred, i.indrelid) ILIKE '%trade_id IS NOT NULL%';

  IF v_index_oid IS NULL THEN
    RAISE EXCEPTION 'Single-open-dispute unique index postcondition failed';
  END IF;
END;
$postconditions$;

COMMIT;
