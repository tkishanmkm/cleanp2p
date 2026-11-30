import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const migration = readFileSync(
  'supabase/migrations/20261130112911_retire_unused_legacy_withdrawal_http_dispatch.sql',
  'utf8'
);

test('legacy withdrawal HTTP dispatcher is retired only after caller preflight', () => {
  assert.match(migration, /to_regprocedure\('public\.trigger_withdrawal_worker\(\)'\)/);
  assert.match(migration, /pg_trigger t[\s\S]*?t\.tgfoid = v_function/);
  assert.match(migration, /pg_proc p[\s\S]*?p\.prosrc ILIKE '%trigger_withdrawal_worker%'/);
  assert.match(migration, /cron\.job j[\s\S]*?j\.command ILIKE '%trigger_withdrawal_worker%'/);
  assert.match(migration, /pg_event_trigger e[\s\S]*?e\.evtfoid = v_function/);
  assert.match(migration, /DROP FUNCTION public\.trigger_withdrawal_worker\(\)/);
  assert.doesNotMatch(migration, /DROP FUNCTION[^;]*CASCADE/i);
});
