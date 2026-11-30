import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const route = readFileSync('src/app/api/admin/reconcile/route.ts', 'utf8');

test('admin reconciliation is authenticated but fail-closed while legacy wallet schema is incompatible', () => {
  assert.match(route, /verifyWorkerAuth\(req/);
  assert.match(route, /verifyServerAdmin\(req\)/);
  assert.match(route, /LEDGER_RECONCILIATION_UNAVAILABLE/);
  assert.match(route, /status:\s*503/);
  assert.doesNotMatch(route, /runFinancialReconciliation/);
  assert.doesNotMatch(route, /\.from\(['"]wallet_assets['"]\)\s*\.update/);
  assert.doesNotMatch(route, /\.from\(['"]ledger_entries['"]\)\s*\.insert/);
});
