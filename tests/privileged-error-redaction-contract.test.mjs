import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path) => readFileSync(path, 'utf8');
const sources = {
  platformGuard: read('src/lib/platform-guard.ts'),
  platformSettings: read('src/lib/platform-settings.ts'),
  escrowService: read('src/lib/services/escrowService.ts'),
  bulkActions: read('src/lib/platform-bulk-actions.ts'),
  providers: read('src/lib/blockchain/providers.ts'),
  gasOracle: read('src/lib/gas-oracle.ts'),
};

test('platform control failures retain fail-closed behaviour without exposing raw database exceptions', () => {
  assert.match(sources.platformGuard, /safeErrorLabel/);
  assert.match(sources.platformGuard, /Failed to fetch settings; applying fail-closed policy\.["']/);
  assert.match(sources.platformSettings, /Failed to fetch required controls\.["']/);
  assert.match(sources.platformSettings, /throw new Error\(["']Platform controls unavailable["']\)/);
  assert.doesNotMatch(sources.platformGuard, /console\.(?:error|warn)\([^\n]*,\s*err\s*\)/);
  assert.doesNotMatch(sources.platformSettings, /console\.(?:error|warn)\([^\n]*,\s*err\s*\)/);
});

test('escrow RPC failures do not return Postgres messages to trade clients', () => {
  assert.match(sources.escrowService, /safeErrorLabel/);
  assert.match(sources.escrowService, /initiate_trade_with_escrow RPC failed\.["']/);
  assert.match(sources.escrowService, /throw new Error\(['"]Failed to initiate trade with escrow\.['"]\)/);
  assert.doesNotMatch(sources.escrowService, /error\.message/);
  assert.doesNotMatch(sources.escrowService, /data\?\.message/);
});

test('bulk admin RPC errors and exceptions are sanitized before returning to admin clients', () => {
  assert.match(sources.bulkActions, /safeErrorLabel/);
  assert.doesNotMatch(sources.bulkActions, /rpcErr\.message/);
  assert.doesNotMatch(sources.bulkActions, /rpcData\?\.error/);
  assert.doesNotMatch(sources.bulkActions, /err\.message/);
  assert.doesNotMatch(sources.bulkActions, /console\.error\([^\n]*,\s*(?:rpcErr|err)\s*\)/);
  assert.match(sources.bulkActions, /Atomic operation failed\.["']/);
});

test('chain fee estimation logs labels, not full RPC/provider exceptions', () => {
  assert.match(sources.providers, /safeErrorLabel/);
  assert.match(sources.gasOracle, /safeErrorLabel/);
  assert.doesNotMatch(sources.providers, /console\.warn\([^\n]*,\s*err\s*\)/);
  assert.doesNotMatch(sources.gasOracle, /console\.(?:error|warn)\([^\n]*,\s*err\s*\)/);
});
