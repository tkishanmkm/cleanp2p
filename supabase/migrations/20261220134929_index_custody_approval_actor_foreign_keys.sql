-- Add targeted indexes for the three auth.users foreign keys on custody approvals.
-- This keeps user deletion checks and actor/audit lookups bounded as the
-- approval ledger grows; it does not relax RLS or change custody permissions.
BEGIN;

DO $preflight$
DECLARE
  v_table oid := pg_catalog.to_regclass('public.custody_operation_approvals');
  v_fk text;
  v_expected text[] := ARRAY[
    'FOREIGN KEY (approver_user_id) REFERENCES auth.users(id) ON DELETE RESTRICT',
    'FOREIGN KEY (initiator_user_id) REFERENCES auth.users(id) ON DELETE SET NULL',
    'FOREIGN KEY (revoked_by_user_id) REFERENCES auth.users(id) ON DELETE RESTRICT'
  ];
BEGIN
  IF v_table IS NULL THEN
    RAISE EXCEPTION 'CUSTODY_APPROVAL_ACTOR_INDEX_TABLE_MISSING';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_class c
    WHERE c.oid = v_table
      AND pg_catalog.pg_get_userbyid(c.relowner) = 'postgres'
      AND c.relrowsecurity
      AND c.relforcerowsecurity
  ) THEN
    RAISE EXCEPTION 'CUSTODY_APPROVAL_ACTOR_INDEX_OWNER_OR_RLS_MISMATCH';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM unnest(ARRAY['approver_user_id','initiator_user_id','revoked_by_user_id']) AS col(name)
    WHERE NOT EXISTS (
      SELECT 1
      FROM information_schema.columns c
      WHERE c.table_schema = 'public'
        AND c.table_name = 'custody_operation_approvals'
        AND c.column_name = col.name
        AND c.data_type = 'uuid'
    )
  ) THEN
    RAISE EXCEPTION 'CUSTODY_APPROVAL_ACTOR_INDEX_COLUMN_MISSING_OR_WRONG_TYPE';
  END IF;

  FOREACH v_fk IN ARRAY v_expected LOOP
    IF NOT EXISTS (
      SELECT 1
      FROM pg_catalog.pg_constraint c
      WHERE c.conrelid = v_table
        AND c.contype = 'f'
        AND pg_catalog.pg_get_constraintdef(c.oid) = v_fk
    ) THEN
      RAISE EXCEPTION 'CUSTODY_APPROVAL_ACTOR_INDEX_FOREIGN_KEY_MISMATCH: %', v_fk;
    END IF;
  END LOOP;
END;
$preflight$;

CREATE INDEX IF NOT EXISTS idx_custody_operation_approvals_approver_user_id
  ON public.custody_operation_approvals (approver_user_id);

CREATE INDEX IF NOT EXISTS idx_custody_operation_approvals_initiator_user_id
  ON public.custody_operation_approvals (initiator_user_id);

CREATE INDEX IF NOT EXISTS idx_custody_operation_approvals_revoked_by_user_id
  ON public.custody_operation_approvals (revoked_by_user_id);

DO $postflight$
DECLARE
  v_expected text[] := ARRAY[
    'idx_custody_operation_approvals_approver_user_id',
    'idx_custody_operation_approvals_initiator_user_id',
    'idx_custody_operation_approvals_revoked_by_user_id'
  ];
  v_name text;
BEGIN
  FOREACH v_name IN ARRAY v_expected LOOP
    IF NOT EXISTS (
      SELECT 1
      FROM pg_catalog.pg_class i
      JOIN pg_catalog.pg_index x ON x.indexrelid = i.oid
      JOIN pg_catalog.pg_am am ON am.oid = i.relam
      WHERE i.relnamespace = 'public'::regnamespace
        AND i.relname = v_name
        AND x.indrelid = 'public.custody_operation_approvals'::regclass
        AND x.indisvalid
        AND x.indisready
        AND NOT x.indisprimary
        AND x.indpred IS NULL
        AND am.amname = 'btree'
        AND pg_catalog.pg_get_indexdef(x.indexrelid) LIKE CASE v_name
          WHEN 'idx_custody_operation_approvals_approver_user_id' THEN '% USING btree (approver_user_id)'
          WHEN 'idx_custody_operation_approvals_initiator_user_id' THEN '% USING btree (initiator_user_id)'
          WHEN 'idx_custody_operation_approvals_revoked_by_user_id' THEN '% USING btree (revoked_by_user_id)'
          ELSE '__invalid_index_definition__'
        END
    ) THEN
      RAISE EXCEPTION 'CUSTODY_APPROVAL_ACTOR_INDEX_POSTFLIGHT_MISSING_OR_INVALID: %', v_name;
    END IF;
  END LOOP;
END;
$postflight$;

COMMIT;
