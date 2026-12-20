import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

const sql = readFileSync(
  new URL("../supabase/migrations/20261220121500_revoke_direct_custody_signer_table_writes.sql", import.meta.url),
  "utf8",
);

test("interim custody lock applies only to the empty pre-RPC production schema", () => {
  assert.match(sql, /CUSTODY_SIGNER_INTERIM_LOCK_TABLE_MISSING/);
  assert.match(sql, /CUSTODY_SIGNER_INTERIM_LOCK_OWNER_OR_RLS_INVALID/);
  assert.match(sql, /CUSTODY_SIGNER_INTERIM_LOCK_DURABLE_RPC_SCHEMA_ALREADY_PRESENT/);
  assert.match(sql, /CUSTODY_SIGNER_INTERIM_LOCK_EXPECTED_EMPTY_OPERATIONS_TABLE/);
  assert.match(sql, /custody_signer_operations_service_only/);
  assert.ok(sql.includes("'''SIGNED''::text'"));
  assert.match(sql, /CUSTODY_SIGNER_INTERIM_LOCK_UNEXPECTED_STATUS_CONSTRAINT/);
});

test("service role keeps read-only access while all direct mutation privileges are removed", () => {
  assert.match(sql, /REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER[\s\S]*?FROM PUBLIC, anon, authenticated, service_role/);
  assert.match(sql, /has_table_privilege\('service_role', v_ops, 'SELECT'\)/);
  for (const privilege of ["INSERT", "UPDATE", "DELETE", "TRUNCATE", "REFERENCES", "TRIGGER"]) {
    assert.ok(sql.includes("has_table_privilege('service_role', v_ops, '" + privilege + "')"));
  }
  assert.match(sql, /CUSTODY_SIGNER_INTERIM_LOCK_POSTFLIGHT_PRIVILEGE_REMAINS/);
});

test("no column-level write grants survive the interim table-level revocation", () => {
  assert.match(sql, /has_column_privilege\('service_role', a\.attrelid, a\.attname, 'INSERT'\)/);
  assert.match(sql, /a\.attacl IS NOT NULL/);
  assert.match(sql, /has_column_privilege\('service_role', a\.attrelid, a\.attname, 'UPDATE'\)/);
  assert.match(sql, /CUSTODY_SIGNER_INTERIM_LOCK_COLUMN_WRITE_GRANT_FOUND/);
  assert.match(sql, /CUSTODY_SIGNER_INTERIM_LOCK_POSTFLIGHT_COLUMN_WRITE_GRANT_REMAINS/);
  assert.match(sql, /COMMENT ON TABLE public\.custody_signer_operations/);
});
