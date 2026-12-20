import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const migrationPath = join(
  process.cwd(),
  'supabase',
  'migrations',
  '20261220174930_harden_legacy_p2p_chat_sender_identity.sql',
);
const sql = readFileSync(migrationPath, 'utf8');

test('legacy P2P chat migration binds sender identity and removes anonymous access', () => {
  assert.match(sql, /REVOKE ALL PRIVILEGES[\s\S]*FROM PUBLIC, anon, authenticated/i);
  assert.match(sql, /GRANT SELECT, INSERT[\s\S]*TO authenticated/i);
  assert.match(sql, /CREATE POLICY p2p_chat_messages_insert_authenticated_sender[\s\S]*FOR INSERT[\s\S]*TO authenticated/i);
  assert.match(sql, /sender_id\s*=\s*\(SELECT auth\.uid\(\)\)/i);
  assert.match(sql, /t\.buyer_id\s*=\s*\(SELECT auth\.uid\(\)\)::text/i);
  assert.match(sql, /t\.seller_id\s*=\s*\(SELECT auth\.uid\(\)\)::text/i);
  assert.match(sql, /CREATE POLICY p2p_chat_messages_select_trade_participants[\s\S]*FOR SELECT[\s\S]*TO authenticated/i);
  assert.match(sql, /RLS must remain enabled/i);
  assert.match(sql, /Unexpected browser privilege remains/i);
  assert.match(sql, /Authenticated participant chat read\/write privileges were not preserved/i);
  assert.doesNotMatch(sql, /GRANT\s+ALL\s+PRIVILEGES[\s\S]*TO\s+(PUBLIC|anon|authenticated)/i);
});
