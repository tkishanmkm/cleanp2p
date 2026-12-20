-- Interim fail-closed lock for the pre-RPC custody signer schema.
-- The production signer is not released; service_role may inspect operations,
-- but no application role may directly create or rewrite signer state.
-- The later durable RPC state-machine migration remains the only write path.
BEGIN;

DO $preflight$
DECLARE
  v_ops oid := pg_catalog.to_regclass('public.custody_signer_operations');
  v_status_default text;
  v_status_constraint text;
BEGIN
  IF v_ops IS NULL THEN
    RAISE EXCEPTION 'CUSTODY_SIGNER_INTERIM_LOCK_TABLE_MISSING';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_class c
    WHERE c.oid = v_ops
      AND pg_catalog.pg_get_userbyid(c.relowner) = 'postgres'
      AND c.relrowsecurity
      AND c.relforcerowsecurity
  ) THEN
    RAISE EXCEPTION 'CUSTODY_SIGNER_INTERIM_LOCK_OWNER_OR_RLS_INVALID';
  END IF;

  SELECT c.column_default
    INTO v_status_default
  FROM information_schema.columns c
  WHERE c.table_schema = 'public'
    AND c.table_name = 'custody_signer_operations'
    AND c.column_name = 'status';

  IF v_status_default IS DISTINCT FROM '''SIGNED''::text' THEN
    RAISE EXCEPTION 'CUSTODY_SIGNER_INTERIM_LOCK_UNEXPECTED_STATUS_DEFAULT: %',
      COALESCE(v_status_default, '<missing>');
  END IF;

  SELECT pg_catalog.pg_get_constraintdef(c.oid)
    INTO v_status_constraint
  FROM pg_catalog.pg_constraint c
  WHERE c.conrelid = v_ops
    AND c.conname = 'custody_signer_operations_status_check';

  IF v_status_constraint IS NULL
     OR v_status_constraint NOT ILIKE '%SIGNED%'
     OR v_status_constraint NOT ILIKE '%BROADCASTED%'
     OR v_status_constraint NOT ILIKE '%CONFIRMED%'
     OR v_status_constraint NOT ILIKE '%REJECTED%'
     OR v_status_constraint NOT ILIKE '%FAILED%'
     OR v_status_constraint ILIKE '%RESERVED%'
     OR v_status_constraint ILIKE '%SIGNING%' THEN
    RAISE EXCEPTION 'CUSTODY_SIGNER_INTERIM_LOCK_UNEXPECTED_STATUS_CONSTRAINT: %',
      COALESCE(v_status_constraint, '<missing>');
  END IF;

  -- Do not use this interim lock once the durable database-owned RPC state
  -- machine and immutable audit schema have been installed.
  IF pg_catalog.to_regclass('public.custody_signer_audit_events') IS NOT NULL
     OR pg_catalog.to_regprocedure('public.reserve_custody_signer_operation_v2(text,text,text,text,uuid,text,text,text,text,text,text,text,text,text,text,text,timestamptz,text,smallint,text,text)') IS NOT NULL
     OR pg_catalog.to_regprocedure('public.record_custody_signer_outcome(uuid,text,text,text,text,smallint[],text)') IS NOT NULL
     OR pg_catalog.to_regprocedure('public.retire_interrupted_custody_signer_operations(text)') IS NOT NULL THEN
    RAISE EXCEPTION 'CUSTODY_SIGNER_INTERIM_LOCK_DURABLE_RPC_SCHEMA_ALREADY_PRESENT';
  END IF;

  IF NOT pg_catalog.has_table_privilege('service_role', v_ops, 'SELECT') THEN
    RAISE EXCEPTION 'CUSTODY_SIGNER_INTERIM_LOCK_SERVICE_READ_GRANT_MISSING';
  END IF;

  IF (SELECT count(*) FROM public.custody_signer_operations) <> 0 THEN
    RAISE EXCEPTION 'CUSTODY_SIGNER_INTERIM_LOCK_EXPECTED_EMPTY_OPERATIONS_TABLE';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_policies p
    WHERE p.schemaname = 'public'
      AND p.tablename = 'custody_signer_operations'
      AND p.policyname = 'custody_signer_operations_service_only'
      AND p.roles = ARRAY['service_role']::name[]
      AND p.cmd = 'ALL'
  ) THEN
    RAISE EXCEPTION 'CUSTODY_SIGNER_INTERIM_LOCK_SERVICE_RLS_POLICY_MISSING';
  END IF;

  -- Column-level grants survive table-level REVOKE, so stop if any exist;
  -- they must be individually reconciled rather than silently left in place.
  IF EXISTS (
    SELECT 1
    FROM pg_catalog.pg_attribute a
    WHERE a.attrelid = v_ops
      AND a.attnum > 0
      AND NOT a.attisdropped
      AND a.attacl IS NOT NULL
      AND (
        pg_catalog.has_column_privilege('anon', a.attrelid, a.attname, 'INSERT')
        OR pg_catalog.has_column_privilege('anon', a.attrelid, a.attname, 'UPDATE')
        OR pg_catalog.has_column_privilege('authenticated', a.attrelid, a.attname, 'INSERT')
        OR pg_catalog.has_column_privilege('authenticated', a.attrelid, a.attname, 'UPDATE')
        OR pg_catalog.has_column_privilege('service_role', a.attrelid, a.attname, 'INSERT')
        OR pg_catalog.has_column_privilege('service_role', a.attrelid, a.attname, 'UPDATE')
      )
  ) THEN
    RAISE EXCEPTION 'CUSTODY_SIGNER_INTERIM_LOCK_COLUMN_WRITE_GRANT_FOUND';
  END IF;
END;
$preflight$;

REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER
  ON TABLE public.custody_signer_operations
  FROM PUBLIC, anon, authenticated, service_role;

DO $postflight$
DECLARE
  v_ops oid := pg_catalog.to_regclass('public.custody_signer_operations');
BEGIN
  IF NOT pg_catalog.has_table_privilege('service_role', v_ops, 'SELECT')
     OR pg_catalog.has_table_privilege('service_role', v_ops, 'INSERT')
     OR pg_catalog.has_table_privilege('service_role', v_ops, 'UPDATE')
     OR pg_catalog.has_table_privilege('service_role', v_ops, 'DELETE')
     OR pg_catalog.has_table_privilege('service_role', v_ops, 'TRUNCATE')
     OR pg_catalog.has_table_privilege('service_role', v_ops, 'REFERENCES')
     OR pg_catalog.has_table_privilege('service_role', v_ops, 'TRIGGER')
     OR pg_catalog.has_table_privilege('anon', v_ops, 'SELECT')
     OR pg_catalog.has_table_privilege('anon', v_ops, 'INSERT')
     OR pg_catalog.has_table_privilege('anon', v_ops, 'UPDATE')
     OR pg_catalog.has_table_privilege('authenticated', v_ops, 'SELECT')
     OR pg_catalog.has_table_privilege('authenticated', v_ops, 'INSERT')
     OR pg_catalog.has_table_privilege('authenticated', v_ops, 'UPDATE') THEN
    RAISE EXCEPTION 'CUSTODY_SIGNER_INTERIM_LOCK_POSTFLIGHT_PRIVILEGE_REMAINS';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_catalog.pg_attribute a
    WHERE a.attrelid = v_ops
      AND a.attnum > 0
      AND NOT a.attisdropped
      AND a.attacl IS NOT NULL
      AND (
        pg_catalog.has_column_privilege('anon', a.attrelid, a.attname, 'INSERT')
        OR pg_catalog.has_column_privilege('anon', a.attrelid, a.attname, 'UPDATE')
        OR pg_catalog.has_column_privilege('authenticated', a.attrelid, a.attname, 'INSERT')
        OR pg_catalog.has_column_privilege('authenticated', a.attrelid, a.attname, 'UPDATE')
        OR pg_catalog.has_column_privilege('service_role', a.attrelid, a.attname, 'INSERT')
        OR pg_catalog.has_column_privilege('service_role', a.attrelid, a.attname, 'UPDATE')
      )
  ) THEN
    RAISE EXCEPTION 'CUSTODY_SIGNER_INTERIM_LOCK_POSTFLIGHT_COLUMN_WRITE_GRANT_REMAINS';
  END IF;
END;
$postflight$;

COMMENT ON TABLE public.custody_signer_operations IS
  'Pre-RPC custody operations are read-only to service_role. Direct application writes are disabled until the postgres-owned durable signer reservation/outcome/recovery RPC state machine is installed.';

COMMIT;
