import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const migration = readFileSync(
  new URL('../supabase/migrations/20261201152333_restore_canonical_p2p_expiry_cron.sql', import.meta.url),
  'utf8',
);

test('scheduled P2P expiry targets the canonical trades RPC, not legacy p2p_orders cleanup', () => {
  assert.match(migration, /public\.cancel_expired_p2p_trades\(\)/);
  assert.match(migration, /public\.expire_p2p_trade\(uuid\)/);
  assert.match(migration, /cron\.alter_job/);
  assert.match(migration, /active\s*:=\s*TRUE/i);
  assert.doesNotMatch(migration, /v_command[^;]*auto_cancel_expired_p2p_trades/);
  assert.match(migration, /idx_trades_expiration_unpaid/);
});
