-- Keep custody signer operation transitions and their audit trail behind the
-- service-role-only SECURITY DEFINER RPC state machine.
-- The service role may inspect these records, but cannot create/forge or rewrite them.

BEGIN;

DO $preflight$
DECLARE
  v_ops oid := pg_catalog.to_regclass('public.custody_signer_operations');
  v_audit oid := pg_catalog.to_regclass('public.custody_signer_audit_events');
  v_status_default text;
  v_required record;
BEGIN
  IF v_ops IS NULL OR v_audit IS NULL THEN
    RAISE EXCEPTION 'CUSTODY_SIGNER_RPC_ONLY_PREFLIGHT_TABLE_MISSING';
  END IF;

  IF (SELECT pg_catalog.pg_get_userbyid(c.relowner) = 'postgres'
      AND c.relrowsecurity AND c.relforcerowsecurity
      FROM pg_catalog.pg_class c WHERE c.oid = v_ops) IS DISTINCT FROM TRUE
     OR (SELECT pg_catalog.pg_get_userbyid(c.relowner) = 'postgres'
         AND c.relrowsecurity AND c.relforcerowsecurity
         FROM pg_catalog.pg_class c WHERE c.oid = v_audit) IS DISTINCT FROM TRUE THEN
    RAISE EXCEPTION 'CUSTODY_SIGNER_RPC_ONLY_PREFLIGHT_OWNER_OR_RLS_INVALID';
  END IF;

  SELECT c.column_default
    INTO v_status_default
  FROM information_schema.columns c
  WHERE c.table_schema = 'public'
    AND c.table_name = 'custody_signer_operations'
    AND c.column_name = 'status';

  IF v_status_default IS NULL
     OR v_status_default NOT IN ('''SIGNED''::text', '''RESERVED''::text') THEN
    RAISE EXCEPTION 'CUSTODY_SIGNER_RPC_ONLY_PREFLIGHT_STATUS_DEFAULT_UNEXPECTED: %',
      COALESCE(v_status_default, '<missing>');
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_constraint c
    WHERE c.conrelid = v_ops
      AND c.conname = 'custody_signer_operations_status_check'
      AND pg_catalog.pg_get_constraintdef(c.oid) ILIKE '%RESERVED%'
      AND pg_catalog.pg_get_constraintdef(c.oid) ILIKE '%SIGNED%'
      AND pg_catalog.pg_get_constraintdef(c.oid) ILIKE '%SIGNING%'
  ) THEN
    RAISE EXCEPTION 'CUSTODY_SIGNER_RPC_ONLY_PREFLIGHT_STATUS_CONSTRAINT_INVALID';
  END IF;

  FOR v_required IN
    SELECT *
    FROM (VALUES
      ('public.reserve_custody_signer_operation_v2(text,text,text,text,uuid,text,text,text,text,text,text,text,text,text,text,text,timestamptz,text,smallint,text,text)'),
      ('public.record_custody_signer_outcome(uuid,text,text,text,text,smallint[],text)'),
      ('public.retire_interrupted_custody_signer_operations(text)'),
      ('public.check_custody_signer_durable_state_ready()')
    ) AS functions(signature)
  LOOP
    IF pg_catalog.to_regprocedure(v_required.signature) IS NULL
       OR NOT EXISTS (
          SELECT 1
          FROM pg_catalog.pg_proc p
          WHERE p.oid = pg_catalog.to_regprocedure(v_required.signature)
            AND p.prosecdef
            AND pg_catalog.pg_get_userbyid(p.proowner) = 'postgres'
       )
       OR NOT pg_catalog.has_function_privilege('service_role', pg_catalog.to_regprocedure(v_required.signature), 'EXECUTE')
       OR pg_catalog.has_function_privilege('anon', pg_catalog.to_regprocedure(v_required.signature), 'EXECUTE')
       OR pg_catalog.has_function_privilege('authenticated', pg_catalog.to_regprocedure(v_required.signature), 'EXECUTE') THEN
      RAISE EXCEPTION 'CUSTODY_SIGNER_RPC_ONLY_PREFLIGHT_RPC_CONTRACT_INVALID: %',
        v_required.signature;
    END IF;
  END LOOP;

  -- Browser roles must already have no table access. The service role's
  -- existing read/write grants are the only grants this migration narrows.
  IF pg_catalog.has_table_privilege('anon', v_ops, 'SELECT')
     OR pg_catalog.has_table_privilege('anon', v_ops, 'INSERT')
     OR pg_catalog.has_table_privilege('anon', v_ops, 'UPDATE')
     OR pg_catalog.has_table_privilege('anon', v_ops, 'DELETE')
     OR pg_catalog.has_table_privilege('anon', v_ops, 'TRUNCATE')
     OR pg_catalog.has_table_privilege('anon', v_ops, 'REFERENCES')
     OR pg_catalog.has_table_privilege('anon', v_ops, 'TRIGGER')
     OR pg_catalog.has_table_privilege('authenticated', v_ops, 'SELECT')
     OR pg_catalog.has_table_privilege('authenticated', v_ops, 'INSERT')
     OR pg_catalog.has_table_privilege('authenticated', v_ops, 'UPDATE')
     OR pg_catalog.has_table_privilege('authenticated', v_ops, 'DELETE')
     OR pg_catalog.has_table_privilege('authenticated', v_ops, 'TRUNCATE')
     OR pg_catalog.has_table_privilege('authenticated', v_ops, 'REFERENCES')
     OR pg_catalog.has_table_privilege('authenticated', v_ops, 'TRIGGER')
     OR pg_catalog.has_table_privilege('anon', v_audit, 'SELECT')
     OR pg_catalog.has_table_privilege('anon', v_audit, 'INSERT')
     OR pg_catalog.has_table_privilege('anon', v_audit, 'UPDATE')
     OR pg_catalog.has_table_privilege('anon', v_audit, 'DELETE')
     OR pg_catalog.has_table_privilege('anon', v_audit, 'TRUNCATE')
     OR pg_catalog.has_table_privilege('anon', v_audit, 'REFERENCES')
     OR pg_catalog.has_table_privilege('anon', v_audit, 'TRIGGER')
     OR pg_catalog.has_table_privilege('authenticated', v_audit, 'SELECT')
     OR pg_catalog.has_table_privilege('authenticated', v_audit, 'INSERT')
     OR pg_catalog.has_table_privilege('authenticated', v_audit, 'UPDATE')
     OR pg_catalog.has_table_privilege('authenticated', v_audit, 'DELETE')
     OR pg_catalog.has_table_privilege('authenticated', v_audit, 'TRUNCATE')
     OR pg_catalog.has_table_privilege('authenticated', v_audit, 'REFERENCES')
     OR pg_catalog.has_table_privilege('authenticated', v_audit, 'TRIGGER') THEN
    RAISE EXCEPTION 'CUSTODY_SIGNER_RPC_ONLY_PREFLIGHT_BROWSER_TABLE_ACCESS_FOUND';
  END IF;

  -- Table-level REVOKE does not remove independently granted column privileges.
  -- Browser roles must have no column access, even if table ACL checks look clean.
  IF EXISTS (
    SELECT 1
    FROM pg_catalog.pg_attribute a
    WHERE a.attrelid IN (v_ops, v_audit)
      AND a.attnum > 0
      AND NOT a.attisdropped
      AND (
        pg_catalog.has_column_privilege('anon', a.attrelid, a.attname, 'SELECT')
        OR pg_catalog.has_column_privilege('anon', a.attrelid, a.attname, 'INSERT')
        OR pg_catalog.has_column_privilege('anon', a.attrelid, a.attname, 'UPDATE')
        OR pg_catalog.has_column_privilege('anon', a.attrelid, a.attname, 'REFERENCES')
        OR pg_catalog.has_column_privilege('authenticated', a.attrelid, a.attname, 'SELECT')
        OR pg_catalog.has_column_privilege('authenticated', a.attrelid, a.attname, 'INSERT')
        OR pg_catalog.has_column_privilege('authenticated', a.attrelid, a.attname, 'UPDATE')
        OR pg_catalog.has_column_privilege('authenticated', a.attrelid, a.attname, 'REFERENCES')
      )
  ) THEN
    RAISE EXCEPTION 'CUSTODY_SIGNER_RPC_ONLY_PREFLIGHT_BROWSER_COLUMN_ACCESS_FOUND';
  END IF;

  IF NOT pg_catalog.has_table_privilege('service_role', v_ops, 'SELECT')
     OR NOT pg_catalog.has_table_privilege('service_role', v_audit, 'SELECT') THEN
    RAISE EXCEPTION 'CUSTODY_SIGNER_RPC_ONLY_PREFLIGHT_SERVICE_ROLE_READ_GRANT_MISSING';
  END IF;
END;
$preflight$;

-- The service process invokes only RPCs. SECURITY DEFINER functions owned by
-- postgres remain the sole path that mutates signer operation state.
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER
  ON TABLE public.custody_signer_operations
  FROM PUBLIC, anon, authenticated, service_role;

-- Audit events are emitted by the database-owned reservation/outcome RPCs.
-- Keep trusted read-only diagnostics, but do not let service_role forge events.
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER
  ON TABLE public.custody_signer_audit_events
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.custody_signer_audit_events TO service_role;

-- Missing status must never silently mean "already signed".
ALTER TABLE public.custody_signer_operations
  ALTER COLUMN status SET DEFAULT 'RESERVED';

DO $postflight$
DECLARE
  v_ops oid := pg_catalog.to_regclass('public.custody_signer_operations');
  v_audit oid := pg_catalog.to_regclass('public.custody_signer_audit_events');
  v_status_default text;
BEGIN
  SELECT c.column_default
    INTO v_status_default
  FROM information_schema.columns c
  WHERE c.table_schema = 'public'
    AND c.table_name = 'custody_signer_operations'
    AND c.column_name = 'status';

  -- Detect column-level write grants that table-level privilege checks cannot see.
  IF EXISTS (
    SELECT 1
    FROM pg_catalog.pg_attribute a
    WHERE a.attrelid IN (v_ops, v_audit)
      AND a.attnum > 0
      AND NOT a.attisdropped
      AND (
        pg_catalog.has_column_privilege('anon', a.attrelid, a.attname, 'SELECT')
        OR pg_catalog.has_column_privilege('anon', a.attrelid, a.attname, 'INSERT')
        OR pg_catalog.has_column_privilege('anon', a.attrelid, a.attname, 'UPDATE')
        OR pg_catalog.has_column_privilege('anon', a.attrelid, a.attname, 'REFERENCES')
        OR pg_catalog.has_column_privilege('authenticated', a.attrelid, a.attname, 'SELECT')
        OR pg_catalog.has_column_privilege('authenticated', a.attrelid, a.attname, 'INSERT')
        OR pg_catalog.has_column_privilege('authenticated', a.attrelid, a.attname, 'UPDATE')
        OR pg_catalog.has_column_privilege('authenticated', a.attrelid, a.attname, 'REFERENCES')
        OR pg_catalog.has_column_privilege('service_role', a.attrelid, a.attname, 'INSERT')
        OR pg_catalog.has_column_privilege('service_role', a.attrelid, a.attname, 'UPDATE')
        OR pg_catalog.has_column_privilege('service_role', a.attrelid, a.attname, 'REFERENCES')
      )
  ) THEN
    RAISE EXCEPTION 'CUSTODY_SIGNER_RPC_ONLY_POSTFLIGHT_COLUMN_PRIVILEGE_FOUND';
  END IF;

  IF v_status_default <> '''RESERVED''::text'
     OR pg_catalog.has_table_privilege('service_role', v_ops, 'INSERT')
     OR pg_catalog.has_table_privilege('service_role', v_ops, 'UPDATE')
     OR pg_catalog.has_table_privilege('service_role', v_ops, 'DELETE')
     OR pg_catalog.has_table_privilege('service_role', v_ops, 'TRUNCATE')
     OR pg_catalog.has_table_privilege('service_role', v_ops, 'REFERENCES')
     OR pg_catalog.has_table_privilege('service_role', v_ops, 'TRIGGER')
     OR NOT pg_catalog.has_table_privilege('service_role', v_ops, 'SELECT')
     OR pg_catalog.has_table_privilege('service_role', v_audit, 'INSERT')
     OR pg_catalog.has_table_privilege('service_role', v_audit, 'UPDATE')
     OR pg_catalog.has_table_privilege('service_role', v_audit, 'DELETE')
     OR pg_catalog.has_table_privilege('service_role', v_audit, 'TRUNCATE')
     OR pg_catalog.has_table_privilege('service_role', v_audit, 'REFERENCES')
     OR pg_catalog.has_table_privilege('service_role', v_audit, 'TRIGGER')
     OR NOT pg_catalog.has_table_privilege('service_role', v_audit, 'SELECT')
     OR pg_catalog.has_table_privilege('anon', v_ops, 'SELECT')
     OR pg_catalog.has_table_privilege('anon', v_ops, 'INSERT')
     OR pg_catalog.has_table_privilege('anon', v_ops, 'UPDATE')
     OR pg_catalog.has_table_privilege('anon', v_ops, 'DELETE')
     OR pg_catalog.has_table_privilege('anon', v_ops, 'TRUNCATE')
     OR pg_catalog.has_table_privilege('anon', v_ops, 'REFERENCES')
     OR pg_catalog.has_table_privilege('anon', v_ops, 'TRIGGER')
     OR pg_catalog.has_table_privilege('authenticated', v_ops, 'SELECT')
     OR pg_catalog.has_table_privilege('authenticated', v_ops, 'INSERT')
     OR pg_catalog.has_table_privilege('authenticated', v_ops, 'UPDATE')
     OR pg_catalog.has_table_privilege('authenticated', v_ops, 'DELETE')
     OR pg_catalog.has_table_privilege('authenticated', v_ops, 'TRUNCATE')
     OR pg_catalog.has_table_privilege('authenticated', v_ops, 'REFERENCES')
     OR pg_catalog.has_table_privilege('authenticated', v_ops, 'TRIGGER')
     OR pg_catalog.has_table_privilege('anon', v_audit, 'SELECT')
     OR pg_catalog.has_table_privilege('anon', v_audit, 'INSERT')
     OR pg_catalog.has_table_privilege('anon', v_audit, 'UPDATE')
     OR pg_catalog.has_table_privilege('anon', v_audit, 'DELETE')
     OR pg_catalog.has_table_privilege('anon', v_audit, 'TRUNCATE')
     OR pg_catalog.has_table_privilege('anon', v_audit, 'REFERENCES')
     OR pg_catalog.has_table_privilege('anon', v_audit, 'TRIGGER')
     OR pg_catalog.has_table_privilege('authenticated', v_audit, 'SELECT')
     OR pg_catalog.has_table_privilege('authenticated', v_audit, 'INSERT')
     OR pg_catalog.has_table_privilege('authenticated', v_audit, 'UPDATE')
     OR pg_catalog.has_table_privilege('authenticated', v_audit, 'DELETE')
     OR pg_catalog.has_table_privilege('authenticated', v_audit, 'TRUNCATE')
     OR pg_catalog.has_table_privilege('authenticated', v_audit, 'REFERENCES')
     OR pg_catalog.has_table_privilege('authenticated', v_audit, 'TRIGGER') THEN
    RAISE EXCEPTION 'CUSTODY_SIGNER_RPC_ONLY_POSTCONDITION_FAILED';
  END IF;
END;
$postflight$;

COMMENT ON TABLE public.custody_signer_operations IS
  'Canonical custody intent/session state. Mutations are restricted to postgres-owned service-role-only SECURITY DEFINER reservation/outcome/recovery RPCs; service_role direct access is read-only.';

COMMENT ON TABLE public.custody_signer_audit_events IS
  'Immutable custody signer audit events. Inserts are restricted to postgres-owned reservation/outcome/recovery RPCs; service_role may read but cannot forge or alter audit entries.';

COMMIT;