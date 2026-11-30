import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const api = readFileSync('src/app/api/wallet/history/deposits/route.ts', 'utf8');
const page = readFileSync('src/app/(dashboard)/wallets/page.tsx', 'utf8');
const migration = readFileSync('supabase/migrations/20261129195113_publish_owner_scoped_deposit_history_realtime.sql', 'utf8');
const dbHelpers = readFileSync('src/lib/supabase/db.ts', 'utf8');

test('deposit history is bound to the verified session, never a caller-supplied user_id', () => {
  assert.match(api, /sessionClient\.auth\.getUser\(\)/);
  assert.match(api, /\.eq\('user_id', userId\)/);
  assert.match(page, /\/api\/wallet\/history\/deposits\?page=/);
  assert.doesNotMatch(page, /\/api\/wallet\/history\/deposits\?user_id=/);
  assert.doesNotMatch(dbHelpers, /getUserDeposits|export interface DepositRecord/);
});

test('deposit history uses canonical-first chain-output deduplication and a deterministic total ordering', () => {
  assert.match(api, /onchainResult\.rows/);
  assert.match(api, /legacyResult\.rows/);
  assert.match(api, /depositIdentityKey\(row, 'onchain'\)/);
  assert.match(api, /depositIdentityKey\(row, 'legacy'\)/);
  assert.match(api, /\.order\('created_at', \{ ascending: false \}\)/);
  assert.match(api, /\.order\('id', \{ ascending: true \}\)/);
  assert.match(api, /const networkOrder[\s\S]*const txOrder[\s\S]*const outputOrder[\s\S]*localeCompare/);
});

test('API and dashboard expose bounded pages, totals and truncation instead of silently stopping at page one', () => {
  assert.match(api, /Math\.min\(100, Number\.isFinite\(rawPage\)/);
  assert.match(api, /total_count: filtered\.length/);
  assert.match(api, /total_pages: Math\.ceil\(filtered\.length \/ limit\)/);
  assert.match(api, /truncated,/);
  assert.match(page, /depositPageSize = 100/);
  assert.match(page, /setDepositPage\(\(current\) => Math\.max\(1, current - 1\)\)/);
  assert.match(page, /setDepositPage\(\(current\) => Math\.min\(depositTotalPages, current \+ 1\)\)/);
  assert.match(page, /depositHistoryTruncated/);
});

test('dashboard refreshes deposit history from owner-filtered Realtime events and polling fallback', () => {
  assert.match(page, /event: 'INSERT', schema: 'public', table: 'onchain_deposits', filter: 'user_id=eq\.' \+ userId/);
  assert.match(page, /event: 'UPDATE', schema: 'public', table: 'onchain_deposits', filter: 'user_id=eq\.' \+ userId/);
  assert.match(page, /event: 'INSERT', schema: 'public', table: 'deposits', filter: 'user_id=eq\.' \+ userId/);
  assert.match(page, /event: 'UPDATE', schema: 'public', table: 'deposits', filter: 'user_id=eq\.' \+ userId/);
  assert.match(page, /window\.setInterval\(\(\) => \{ void refresh\(false\); \}, 30_000\)/);
  assert.match(page, /removeChannel\(channel\)/);
});

test('Realtime publication candidate refuses tables without authenticated owner RLS and excludes anon reads', () => {
  assert.match(migration, /relrowsecurity IS TRUE/);
  assert.match(migration, /has_table_privilege\('authenticated'[\s\S]*has_table_privilege\('anon'/);
  assert.match(migration, /polcmd IN \('r', '\*'\)/);
  assert.match(migration, /p\.polroles @> ARRAY\[0::oid\]/);
  assert.match(migration, /p\.polroles @> ARRAY\[\(SELECT oid FROM pg_catalog\.pg_roles WHERE rolname = 'authenticated'\)\]::oid\[\]/);
  assert.match(migration, /pg_catalog\.pg_get_expr\(p\.polqual, p\.polrelid\) ILIKE '%auth\.uid%'/);
  assert.match(migration, /auth\.uid/);
  assert.match(migration, /ALTER PUBLICATION supabase_realtime ADD TABLE public\.onchain_deposits/);
  assert.match(migration, /ALTER PUBLICATION supabase_realtime ADD TABLE public\.deposits/);
});
