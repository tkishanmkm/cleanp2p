import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const source = readFileSync('src/lib/security/reconciliation.ts', 'utf8');

test('legacy reconciliation implementation fails closed instead of querying retired schema', () => {
  assert.match(source, /@deprecated[\s\S]*former routine queried removed wallet_assets and[\s\S]*ledger_entries columns/);
  assert.match(source, /export async function runFinancialReconciliation[\s\S]*throw new Error\([\s\S]*Legacy financial reconciliation is disabled/);
  assert.doesNotMatch(source, /\.from\(['"]wallet_assets['"]\)[\s\S]*?\.select\([\s\S]*?available/);
});
