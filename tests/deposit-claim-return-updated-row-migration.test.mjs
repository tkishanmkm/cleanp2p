import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import test from 'node:test';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sql = readFileSync(
  path.join(root, 'supabase', 'migrations', '20261128192214_fix_pending_deposit_claim_return_row.sql'),
  'utf8'
);

test('deposit claim RPC returns the post-update lease tuple, not a stale base-table snapshot', () => {
  assert.match(sql, /FOR UPDATE SKIP LOCKED/);
  assert.match(sql, /UPDATE public\.onchain_deposits AS d/);
  assert.match(sql, /confirmation_worker_id = p_owner_token/);
  assert.match(sql, /confirmation_lease_expires_at\s*=/);
  assert.match(sql, /RETURNING d\.\*/);
  assert.match(sql, /SELECT c\.\*\s+FROM claimed AS c/);
  assert.doesNotMatch(sql, /SELECT d\.\*\s+FROM public\.onchain_deposits AS d\s+JOIN claimed/i);
});

test('claim RPC keeps the bounded, service-role-only lease contract', () => {
  assert.match(sql, /least\(100, greatest\(1, coalesce\(p_limit, 10\)\)\)/i);
  assert.match(sql, /least\(900, greatest\(30, coalesce\(p_lease_seconds, 300\)\)\)/i);
  assert.match(sql, /auth\.role\(\) IS DISTINCT FROM 'service_role'/);
  assert.match(sql, /SET search_path = ''/);
  assert.match(sql, /REVOKE ALL ON FUNCTION public\.claim_pending_deposit_confirmations/);
  assert.match(sql, /GRANT EXECUTE ON FUNCTION public\.claim_pending_deposit_confirmations[\s\S]*TO service_role, postgres/);
  assert.match(sql, /COMMIT;\s*$/);
});
