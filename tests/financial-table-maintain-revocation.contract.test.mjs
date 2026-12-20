import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const sql = readFileSync(
  new URL("../supabase/migrations/20261220171000_revoke_browser_maintain_financial_table_privileges.sql", import.meta.url),
  "utf8",
);

test("financial table MAINTAIN revocation removes browser grants and inherited PUBLIC rights", () => {
  assert.match(sql, /REVOKE\s+MAINTAIN[\s\S]*?FROM\s+PUBLIC,\s*anon,\s*authenticated/i);
  assert.match(sql, /REVOKE\s+SELECT\s+ON\s+TABLE\s+public\.transfers\s+FROM\s+PUBLIC,\s*anon/i);
  assert.match(sql, /FINANCIAL_MAINTAIN_REVOKE_POSTFLIGHT_BROWSER_MAINTAIN_REMAINS/);
  assert.match(sql, /FINANCIAL_MAINTAIN_REVOKE_POSTFLIGHT_ANON_TRANSFER_READ_REMAINS/);
});

test("public ad reads, authenticated participant transfer reads and service writes are preflighted and retained", () => {
  assert.match(sql, /ads_public_active_read/);
  assert.match(sql, /p2p_ads_public_active_read/);
  assert.match(sql, /Users can view their sent and received transfers/);
  assert.match(sql, /has_table_privilege\('anon', v_ads, 'SELECT'\)/);
  assert.match(sql, /has_table_privilege\('authenticated', v_transfers, 'SELECT'\)/);
  assert.match(sql, /has_table_privilege\('service_role', v_transfers, 'INSERT'\)/);
  assert.match(sql, /has_table_privilege\('service_role', v_transfers, 'UPDATE'\)/);
});

test("migration does not alter RLS policies or grants needed by application roles", () => {
  assert.doesNotMatch(sql, /DROP\s+POLICY|CREATE\s+POLICY|DISABLE\s+ROW\s+LEVEL\s+SECURITY/i);
  assert.doesNotMatch(sql, /REVOKE\s+SELECT[\s\S]*?FROM\s+authenticated/i);
  assert.doesNotMatch(sql, /REVOKE\s+(?:ALL|INSERT|UPDATE|DELETE)[\s\S]*?service_role/i);
  assert.match(sql, /has_table_privilege\('service_role', v_ads, 'MAINTAIN'\)/);
});
