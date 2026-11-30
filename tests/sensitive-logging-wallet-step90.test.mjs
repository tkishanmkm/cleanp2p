import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const files = [
  'src/jobs/confirmationsWorker.ts',
  'src/jobs/depositIntegrityWorker.ts',
  'src/jobs/withdrawalWorker.ts',
  'src/jobs/sweeperWorker.ts',
  'src/app/api/webhooks/deposit/route.ts',
];
const forbiddenValues = [
  'txHash', 'tx_hash', 'depositAddress', 'HOT_WALLET_ADDRESS',
  'existingTxHash', 'deterministicTxHash', 'result.txHash', 'rpcErr.message',
];
const errorVariables = ['broadcastErr', 'rebroadcastErr', 'qErr', 'depositErr', 'utxoErr'];

function getConsoleCalls(file) {
  const source = readFileSync(file, 'utf8');
  const kind = file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, kind);
  const calls = [];
  function visit(node) {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) &&
        ts.isIdentifier(node.expression.expression) && node.expression.expression.text === 'console') {
      calls.push(node.arguments.map((arg) => arg.getText(sf)).join(' '));
    }
    ts.forEachChild(node, visit);
  }
  visit(sf);
  return calls;
}

test('wallet worker and deposit webhook logs never include user deposit addresses or transaction hashes', () => {
  for (const file of files) {
    for (const args of getConsoleCalls(file)) {
      for (const name of forbiddenValues) {
        assert.equal(args.includes(name), false, file + ': sensitive identifier found in console arguments: ' + name);
      }
    }
  }
});

test('provider exception logging records only error class names, never raw exception objects or messages', () => {
  for (const file of files) {
    for (const args of getConsoleCalls(file)) {
      for (const name of errorVariables) {
        if (new RegExp("\\\\b" + name + "\\\\b").test(args)) {
          assert.ok(args.includes(name + " instanceof Error ? " + name + ".name : 'UnknownError'"),
            file + ': provider exception is allowed only as its class name');
          assert.equal(args.includes(name + '.message'), false, file + ': raw provider exception message is logged');
        }
      }
    }
  }
});

test('deposit webhook logs neither transaction hashes nor raw database RPC messages', () => {
  const webhook = readFileSync('src/app/api/webhooks/deposit/route.ts', 'utf8');
  assert.doesNotMatch(webhook, /console\.error\([^\n]*txHash/);
  assert.doesNotMatch(webhook, /console\.error\([^\n]*rpcErr\.message/);
  assert.doesNotMatch(webhook, /error:\s*rpcErr\.message/);
  assert.doesNotMatch(webhook, /error\?\.message/);
  assert.doesNotMatch(webhook, /console\.error\([^\n]*,\s*error\s*\)/);
  const balance = readFileSync('src/app/api/wallet/balance/route.ts', 'utf8');
  assert.doesNotMatch(balance, /console\.error\([^\n]*,\s*err\s*\)/);
  assert.doesNotMatch(balance, /error:\s*err\.message/);
  const confirmations = readFileSync('src/jobs/confirmationsWorker.ts', 'utf8');
  assert.doesNotMatch(confirmations, /console\.error\([^\n]*,\s*err\s*\)/);
});

console.log('PASS: wallet worker and deposit webhook logging redaction contracts.');
