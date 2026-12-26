import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const transferRoute = readFileSync('src/app/api/wallet/transfer/route.ts', 'utf8');
const tradeActionsRoute = readFileSync('src/app/api/trades/[tradeId]/actions/route.ts', 'utf8');

test('internal transfers expose only allowlisted static SQL domain errors', () => {
  assert.match(transferRoute, /SAFE_TRANSFER_REJECTION_MESSAGES/);
  assert.match(transferRoute, /Object\.prototype\.hasOwnProperty\.call\(SAFE_TRANSFER_REJECTION_MESSAGES, candidateCode\)/);
  assert.match(transferRoute, /code:\s*'TRANSFER_RPC_ERROR'/);
  assert.doesNotMatch(transferRoute, /error:\s*errorMsg/);
  assert.doesNotMatch(transferRoute, /error:\s*transferData\?\.error/);
  assert.doesNotMatch(transferRoute, /rpcError\.message/);
  assert.match(transferRoute, /safeErrorLabel\(rpcError\)/);
  assert.match(transferRoute, /safeErrorLabel\(feeError\)/);
  assert.match(transferRoute, /safeErrorLabel\(err\)/);
});

test('P2P trade paid/release/cancel actions never log or return database exception messages', () => {
  assert.match(tradeActionsRoute, /safeErrorLabel/);
  assert.doesNotMatch(tradeActionsRoute, /rpcError\?\.message/);
  assert.doesNotMatch(tradeActionsRoute, /rpcData\?\.message/);
  assert.doesNotMatch(tradeActionsRoute, /errorMsg/);
  assert.doesNotMatch(tradeActionsRoute, /console\.(?:error|warn)\([^\n]*,\s*(?:err|notifErr|msgErr)\s*\)/);
  assert.match(tradeActionsRoute, /mark_p2p_trade_paid RPC failed safely\./);
  assert.match(tradeActionsRoute, /Trade action handler failed safely\./);
  assert.match(tradeActionsRoute, /Escrow released successfully\./);
  assert.match(tradeActionsRoute, /Trade cancelled successfully\./);
});
