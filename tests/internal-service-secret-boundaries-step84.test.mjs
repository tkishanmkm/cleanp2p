import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const workerAuth = readFileSync('src/lib/security/worker-auth.ts', 'utf8');
const provisionRoute = readFileSync('src/app/api/internal/provision/route.ts', 'utf8');
const authProvisionRoute = readFileSync('src/app/api/auth/provision-wallets/route.ts', 'utf8');
const gasOracleRoute = readFileSync('src/app/api/internal/gas-oracle/route.ts', 'utf8');
const chainIngestRoute = readFileSync('src/app/api/internal/chain-ingest/route.ts', 'utf8');
const accountCleanupRoute = readFileSync('src/app/api/cron/process-account-deletion-cleanup/route.ts', 'utf8');
const envExample = readFileSync('.env.example', 'utf8');
const gitignore = readFileSync('.gitignore', 'utf8');

test('shared worker authentication requires at least 256-bit internal secrets and uses constant-time equality', () => {
  assert.match(workerAuth, /MIN_INTERNAL_SECRET_BYTES = 32/);
  assert.match(workerAuth, /const byteLength = Buffer\.byteLength\(normalized, 'utf8'\)/);
  assert.match(workerAuth, /byteLength >= MIN_INTERNAL_SECRET_BYTES && byteLength <= 4096/);
  assert.match(workerAuth, /filter\(isStrongInternalSecret\)/);
  assert.match(workerAuth, /timingSafeEqualString\(token, secret\)/);
  assert.match(workerAuth, /never logs secret values/i);
});

test('wallet provisioning uses its own high-entropy credential and does not reuse chain-ingest authentication', () => {
  assert.match(provisionRoute, /WALLET_PROVISIONING_SECRET/);
  assert.doesNotMatch(provisionRoute, /PROVISION_SERVICE_KEY|CHAIN_INGEST_SECRET/);
  assert.match(provisionRoute, /isStrongInternalSecret\(configuredSecret\)/);
  assert.match(provisionRoute, /timingSafeEqualString\(/);
  assert.doesNotMatch(provisionRoute, /CHAIN_INGEST_SECRET/);

  assert.match(authProvisionRoute, /WALLET_PROVISIONING_SECRET/);
  assert.doesNotMatch(authProvisionRoute, /PROVISION_SERVICE_KEY|CHAIN_INGEST_SECRET/);
  assert.match(authProvisionRoute, /isStrongInternalSecret\(configuredSecret\)/);
  assert.match(authProvisionRoute, /timingSafeEqualString\(/);
  assert.doesNotMatch(authProvisionRoute, /CHAIN_INGEST_SECRET/);
});

test('gas-oracle refresh requires a distinct high-entropy GAS_ORACLE_SECRET and timing-safe comparison', () => {
  assert.match(gasOracleRoute, /const configuredSecret = process\.env\.GAS_ORACLE_SECRET/);
  assert.match(gasOracleRoute, /isStrongInternalSecret\(configuredSecret\)/);
  assert.match(gasOracleRoute, /timingSafeEqualString\(providedSecret, configuredSecret\.trim\(\)\)/);
  assert.doesNotMatch(gasOracleRoute, /CHAIN_INGEST_SECRET|PROVISION_SERVICE_KEY/);
});

test('chain-ingest and account-cleanup use dedicated, high-entropy, timing-safe service credentials', () => {
  assert.match(chainIngestRoute, /const configuredSecret = process\.env\.CHAIN_INGEST_SECRET/);
  assert.match(chainIngestRoute, /isStrongInternalSecret\(configuredSecret\)/);
  assert.match(chainIngestRoute, /timingSafeEqualString\(providedSecret, configuredSecret\.trim\(\)\)/);
  assert.match(accountCleanupRoute, /allowedSecrets: \[process\.env\.ACCOUNT_DELETION_CLEANUP_SECRET\]/);
  assert.match(accountCleanupRoute, /verifyWorkerAuth\(request/);
  assert.match(accountCleanupRoute, /ACCOUNT_DELETION_CLEANUP_SECRET/);
});

test('checked-in environment template contains names only and real .env files are ignored', () => {
  for (const line of envExample.split(/\r?\n/)) {
    const match = /^\s*([A-Z][A-Z0-9_]*(?:SECRET|KEY|TOKEN|PASSWORD|MNEMONIC|PRIVATE_KEY)[A-Z0-9_]*)=(.*)$/.exec(line);
    if (match) assert.equal(match[2].trim(), '', `${match[1]} must have no checked-in value`);
  }
  assert.match(gitignore, /^\.env\s*$/m);
  assert.match(gitignore, /^\.env\.\*\s*$/m);
  assert.match(gitignore, /^!\.env\.example\s*$/m);
  assert.doesNotMatch(envExample, /^PROVISION_SERVICE_KEY=/m);
});
