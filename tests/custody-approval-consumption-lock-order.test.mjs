import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = process.cwd();
const migration = readFileSync(join(root, 'supabase/migrations/20261220340000_serialize_custody_approval_consumption.sql'), 'utf8');
const source = readFileSync(join(root, 'supabase/migrations/20261219150000_custody_atomic_withdrawal_approval_policy.sql'), 'utf8');

test('custody approval consumption serializes actor locks before approval row locks', () => {
  const replacement = migration.split('$replacement$')[1] || '';
  assert.ok(migration.includes('public.acquire_support_admin_actor_lock(v_actor_id)'));
  assert.ok(replacement.indexOf('FOR v_actor_id IN') < replacement.indexOf('FOR v_rec IN'));
  assert.ok(replacement.includes('ORDER BY a.approver_user_id'));
  assert.ok(migration.includes('CUSTODY_APPROVAL_CONSUMER_LOCK_ORDER_PATCH_ANCHOR_MISSING'));
  assert.ok(migration.includes("'service_role'"));
  assert.ok(migration.includes("'authenticated'"));
  assert.ok(migration.includes("'anon'"));
});

test("the base consumer's quorum failure remains an exception in the same SQL transaction", () => {
  assert.ok(source.includes("RAISE EXCEPTION 'POLICY_ATTESTOR_AUTHORITATIVE_APPROVALS_INSUFFICIENT"));
  assert.ok(source.includes('consumed_by_attestation_id = pg_catalog.btrim(p_attestation_id)'));
});
