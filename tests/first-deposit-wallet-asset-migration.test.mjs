import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const migration = readFileSync(
  'supabase/migrations/20261211171812_initialize_wallet_asset_on_first_deposit.sql',
  'utf8',
);
const canonicalSource = readFileSync(
  'supabase/migrations/20261014032736_harden_process_deposit_atomic_existing_identity.sql',
  'utf8',
);

test('forward-only patch targets the exact canonical deposit RPC and fails closed on drift', () => {
  assert.match(migration, /to_regprocedure\([\s\S]*public\.process_deposit_atomic\(text,text,text,numeric,text,integer,bigint,text,text,integer,text\)/i);
  assert.match(migration, /pg_get_functiondef\(v_signature\)/i);
  assert.match(migration, /Expected exactly one unmodified wallet asset lookup block/i);
  assert.match(migration, /EXECUTE v_patched/i);
  assert.match(migration, /prosecdef/i);
  assert.match(migration, /v_owner <> 'postgres'/i);
  assert.match(migration, /v_config TEXT\[\]/i);
  assert.match(migration, /search_path=pg_catalog/i);
  assert.doesNotMatch(migration, /DROP FUNCTION/i);
});

test('first deposit initializes a zero-value row with unique-key conflict safety', () => {
  const insert = migration.indexOf('INSERT INTO public.wallet_assets (user_id, asset_symbol)');
  const select = migration.indexOf('SELECT id, balance', insert);
  assert.ok(insert > 0, 'missing wallet asset row must be initialized');
  assert.ok(select > insert, 'the inserted row must be selected and locked before credit');
  assert.match(migration, /ON CONFLICT \(user_id, asset_symbol\) DO NOTHING/i);
  assert.ok(migration.includes('-- The per-user/asset advisory lock plus unique key serializes concurrent'), 'advisory lock and unique index serialize concurrent first-row creation');
  assert.match(migration, /pg_advisory_xact_lock\([\s\S]*'wallet_asset:'/i);
  assert.match(migration, /ON CONFLICT \(user_id, asset_symbol\) DO NOTHING/i);
  assert.match(migration, /FOR UPDATE/i);
  assert.match(migration, /WALLET_ASSET_BALANCE_INVALID/);
  assert.match(migration, /a\.is_enabled IS TRUE/i);
  assert.doesNotMatch(migration, /UPDATE\s+public\.wallet_assets/i);
  assert.doesNotMatch(migration, /INSERT\s+INTO\s+public\.ledger_entries/i);
  assert.doesNotMatch(migration, /UPDATE\s+public\.(deposits|onchain_deposits)/i);
});

test('missing wallet rows with prior financial ledger history require manual reconciliation', () => {
  assert.match(migration, /FROM public\.ledger_entries AS le[\s\S]*le\.user_id = v_user_id[\s\S]*le\.asset[\s\S]*OR[\s\S]*le\.crypto/i);
  assert.match(migration, /WALLET_ASSET_REQUIRES_RECONCILIATION/);
  assert.match(migration, /manual reconciliation is required/i);
  assert.match(migration, /v_old_block TEXT[\s\S]*WALLET_ASSET_NOT_PROVISIONED/);
});

test('the patch matches the existing canonical wallet lookup block exactly', () => {
  const oldBlock = migration.match(/v_old_block TEXT := \$old\$([\s\S]*?)\$old\$;/)?.[1];
  assert.ok(oldBlock, 'migration must carry an exact preflight block');
  const normalizedSource = canonicalSource.replace(/\r\n/g, '\n');
  const normalizedOldBlock = oldBlock.replace(/\r\n/g, '\n');
  const liveSharedBlock = normalizedOldBlock.split('    -- Never turn a corrupted/null wallet balance')[0].trim();
  assert.ok(normalizedSource.includes(liveSharedBlock), 'preflight block must preserve the canonical advisory lock and row lookup');
  assert.match(oldBlock, /WALLET_ASSET_BALANCE_INVALID/);
  assert.match(oldBlock, /pg_advisory_xact_lock/);
  assert.match(migration, /Preserve the production corruption guard for both existing and new rows/);
  assert.match(migration, /WALLET_ASSET_REQUIRES_RECONCILIATION/);
  assert.match(migration, /WALLET_ASSET_BALANCE_INVALID/);
});

test('the patch preserves the existing credit, ledger and idempotency implementation', () => {
  assert.match(canonicalSource, /WHERE reference_id = v_deposit_id::TEXT/i);
  assert.match(canonicalSource, /UPDATE public\.wallet_assets\s+SET balance = v_new_balance/i);
  assert.match(canonicalSource, /INSERT INTO public\.ledger_entries/i);
  assert.match(canonicalSource, /'status',\s*'ALREADY_CREDITED'/i);
  assert.match(canonicalSource, /'status',\s*'CONFIRMED'/i);
  assert.match(migration, /v_old_block TEXT/);
  assert.match(migration, /v_new_block TEXT/);
});
