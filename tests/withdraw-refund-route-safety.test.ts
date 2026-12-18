import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

const route = readFileSync('src/app/api/withdraw/refund/route.ts', 'utf8');
const executable = route
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/^\s*\/\/.*$/gm, '');
assert.match(executable, /verifyWorkerAuth/);
assert.match(executable, /if \(!auth\.authorized\)/);
assert.match(executable, /LEGACY_WITHDRAWAL_REFUND_DISABLED/);
assert.match(executable, /status: 410/);
assert.match(executable, /Use the canonical lease-fenced worker or admin review workflow/);
assert.doesNotMatch(executable, /getSupabaseAdminClient|createClient|\.rpc\(|process_failed_withdrawal/);
assert.match(executable, /allowedSecrets: \[[\s\S]*WITHDRAWAL_WORKER_SECRET[\s\S]*WORKER_SECRET/);
console.log('PASS: legacy refund route rejects unauthenticated requests and returns 410 without any financial mutation path.');
