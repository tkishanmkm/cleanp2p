import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import test from 'node:test';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sql = readFileSync(
  path.join(root, 'supabase', 'migrations', '20261128183432_harden_wallet_address_registry_client_grants.sql'),
  'utf8'
).replace(/\r\n/g, '\n');

test('custody address registries revoke all direct browser writes and anonymous reads', () => {
  for (const table of ['wallets', 'user_deposit_addresses', 'deposit_addresses']) {
    assert.ok(sql.includes('REVOKE ALL PRIVILEGES ON TABLE public.' + table));
    assert.ok(sql.includes('FROM PUBLIC, anon, authenticated'));
    assert.ok(sql.includes('GRANT SELECT ON TABLE public.' + table + ' TO authenticated'));
    assert.ok(sql.includes('GRANT ALL PRIVILEGES ON TABLE public.' + table + ' TO service_role'));
  }
  assert.doesNotMatch(sql, /GRANT\s+(?:ALL|INSERT|UPDATE|DELETE)\b[^;]*\bTO\s+(?:PUBLIC|anon|authenticated)/i);
});

test('wallet address read policies are restricted to authenticated owners', () => {
  assert.ok(sql.includes('"Users can view own wallets"\n  ON public.wallets\n  FOR SELECT TO authenticated'));
  assert.ok(sql.includes('"Users can view their own user deposit addresses"\n  ON public.user_deposit_addresses\n  FOR SELECT TO authenticated'));
  assert.ok(sql.includes('USING ((SELECT auth.uid()) = user_id)'));
  assert.ok(sql.includes('USING (user_id = (SELECT auth.uid()))'));
  assert.ok(sql.includes('Service Role full access'));
  assert.ok(sql.includes("NOTIFY pgrst, 'reload schema'"));
  assert.match(sql, /COMMIT;\s*$/);
});
