import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { assessFinancialTestEnvironment } from './financial-test-gate.mjs';

const gate = assessFinancialTestEnvironment(process.env);
const required = process.argv.includes('--required');
if (!gate.ready) {
  const message = 'A dedicated disposable Supabase database is not configured. Missing/invalid entries: ' + gate.missing.join(', ');
  if (required) {
    console.error('[BLOCKED] ' + message);
    process.exit(1);
  }
  console.warn('[SKIPPED] ' + message + '. No financial data was mutated. Run npm run test:financial-integration only after configuring a separate disposable test project.');
  process.exit(0);
}

const require = createRequire(import.meta.url);
const tsxCli = require.resolve('tsx/cli');
const tests = [
  'tests/p2p-trade-flow.test.ts',
  'tests/canonical-deposit-cutover.test.ts',
  'tests/security-verification.test.ts',
];
for (const file of tests) {
  console.log('[FINANCIAL INTEGRATION] ' + file);
  const result = spawnSync(process.execPath, [tsxCli, file], {
    cwd: process.cwd(),
    env: process.env,
    stdio: 'inherit',
  });
  if (result.error) {
    console.error('Could not start ' + file + ': ' + result.error.message);
    process.exit(1);
  }
  if (result.status !== 0) process.exit(result.status ?? 1);
}
console.log('[PASS] All disposable-database financial integration suites completed.');
