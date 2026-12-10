import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const migrationPath = path.join(root, 'supabase/migrations/20261210171249_wallet_custody_vault_secret_access.sql');

function findPgBin(name) {
  const exe = process.platform === 'win32' ? `${name}.exe` : name;
  const candidates = [
    process.env.PG_BIN_DIR ? path.join(process.env.PG_BIN_DIR, exe) : null,
    process.platform === 'win32' ? path.join('C:\\Program Files\\PostgreSQL\\17\\bin', exe) : null,
    process.platform === 'win32' ? path.join('C:\\Program Files\\PostgreSQL\\16\\bin', exe) : null,
    exe,
  ].filter(Boolean);

  for (const candidate of candidates) {
    if (candidate === exe || fs.existsSync(candidate)) return candidate;
  }
  throw new Error(`Could not locate PostgreSQL binary: ${exe}`);
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        server.close(() => reject(new Error('Unable to allocate loopback port.')));
        return;
      }
      const { port } = address;
      server.close(() => resolve(port));
    });
  });
}

function runBin(bin, args) {
  return execFileSync(bin, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

function runPgCtl(pgCtlBin, args) {
  return execFileSync(pgCtlBin, args, { encoding: 'utf8', stdio: 'ignore' });
}

function psqlArgs(port, dbName, sql) {
  return [
    '-h', '127.0.0.1',
    '-p', String(port),
    '-U', 'postgres',
    '-d', dbName,
    '-X',
    '-v', 'ON_ERROR_STOP=1',
    '-t', '-A',
    '-c', sql,
  ];
}

function psqlFileArgs(port, dbName, filePath) {
  return [
    '-h', '127.0.0.1',
    '-p', String(port),
    '-U', 'postgres',
    '-d', dbName,
    '-X',
    '-v', 'ON_ERROR_STOP=1',
    '-f', filePath,
  ];
}

const initdbBin = findPgBin('initdb');
const pgCtlBin = findPgBin('pg_ctl');
const psqlBin = findPgBin('psql');
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wayones-custody-vault-'));
const dataDir = path.join(tmpDir, 'data');
const logFile = path.join(tmpDir, 'postgres.log');
let port = 0;
let clusterStarted = false;

try {
  port = await getFreePort();
  runBin(initdbBin, ['-D', dataDir, '-U', 'postgres', '-A', 'trust', '--encoding=UTF8']);
  runPgCtl(pgCtlBin, ['-D', dataDir, '-l', logFile, '-o', `-p ${port} -k "" -c listen_addresses=127.0.0.1`, 'start']);
  clusterStarted = true;

  // 1. Negative preflight: missing vault schema fails closed
  runBin(psqlBin, psqlArgs(port, 'postgres', 'CREATE DATABASE neg_test;'));
  runBin(psqlBin, psqlArgs(port, 'neg_test', 'CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN;'));
  assert.throws(() => {
    runBin(psqlBin, psqlFileArgs(port, 'neg_test', migrationPath));
  }, /Supabase Vault tables\/views are required/);

  // 2. Positive fixture setup + migration apply (roles are cluster-wide)
  runBin(psqlBin, psqlArgs(port, 'postgres', 'CREATE DATABASE pos_test;'));
  runBin(psqlBin, psqlArgs(port, 'pos_test', `
    CREATE SCHEMA auth;
    CREATE SCHEMA vault;
    CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$ SELECT coalesce(current_setting('request.jwt.claim.role', true), current_setting('role', true), '') $$;
    CREATE TABLE vault.secrets (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      name text,
      description text,
      secret text,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE VIEW vault.decrypted_secrets AS
      SELECT id, name, description, secret, secret AS decrypted_secret, NULL::uuid AS key_id, NULL::bytea AS nonce, created_at, updated_at FROM vault.secrets;
    REVOKE ALL ON SCHEMA vault FROM PUBLIC, anon, authenticated;
    GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
  `));

  runBin(psqlBin, psqlFileArgs(port, 'pos_test', migrationPath));

  // Verify function owner, SECURITY DEFINER, search_path="", and ACLs
  const meta = runBin(psqlBin, psqlArgs(port, 'pos_test', `
    SELECT pg_catalog.pg_get_userbyid(p.proowner) || '|' ||
           p.prosecdef::text || '|' ||
           array_to_string(p.proconfig, ',') || '|' ||
           pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE')::text || '|' ||
           pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE')::text || '|' ||
           pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE')::text
    FROM pg_catalog.pg_proc p
    WHERE p.oid = pg_catalog.to_regprocedure('public.get_wallet_custody_vault_secret(text)');
  `)).trim();
  assert.equal(meta, 'postgres|true|search_path=""|true|false|false');

  // Seed synthetic-only non-production test values
  runBin(psqlBin, psqlArgs(port, 'pos_test', `
    INSERT INTO vault.secrets (name, secret) VALUES
      ('wayones_deposit_hd_mnemonic', 'test-synthetic-mnemonic-fixture-never-real'),
      ('wayones_evm_hot_wallet_private_key', '0x' || repeat('11', 32)),
      ('wayones_tron_hot_wallet_private_key', repeat('22', 32)),
      ('wayones_btc_hot_wallet_private_key', 'test-synthetic-btc-wif'),
      ('wayones_ltc_hot_wallet_private_key', 'test-synthetic-ltc-wif'),
      ('wayones_evm_hot_wallet_address', '0x1111111111111111111111111111111111111111'),
      ('wayones_tron_hot_wallet_address', 'T111111111111111111111111111111111'),
      ('wayones_btc_hot_wallet_address', 'bc1qtestsyntheticaddressfixture0000000'),
      ('wayones_ltc_hot_wallet_address', 'ltc1qtestsyntheticaddressfixture000000'),
      ('wayones_tron_api_key', 'test-synthetic-tron-api-key'),
      ('wayones_wallet_cron_token', 'restricted-non-custody-secret');
  `));

  // 3. Authorized service_role reads succeed for all 10 allowlisted names
  for (const name of [
    'wayones_deposit_hd_mnemonic',
    'wayones_evm_hot_wallet_private_key',
    'wayones_tron_hot_wallet_private_key',
    'wayones_btc_hot_wallet_private_key',
    'wayones_ltc_hot_wallet_private_key',
    'wayones_evm_hot_wallet_address',
    'wayones_tron_hot_wallet_address',
    'wayones_btc_hot_wallet_address',
    'wayones_ltc_hot_wallet_address',
    'wayones_tron_api_key',
  ]) {
    const out = runBin(psqlBin, psqlArgs(port, 'pos_test', `
      BEGIN;
      SET LOCAL ROLE service_role;
      SELECT public.get_wallet_custody_vault_secret('${name}');
      COMMIT;
    `)).trim();
    assert.ok(out.length > 0 && out !== 'restricted-non-custody-secret', `Expected value for ${name}`);
  }

  // 4. Non-allowlisted secret name rejected even as service_role
  assert.throws(() => {
    runBin(psqlBin, psqlArgs(port, 'pos_test', `
      BEGIN;
      SET LOCAL ROLE service_role;
      SELECT public.get_wallet_custody_vault_secret('wayones_wallet_cron_token');
      COMMIT;
    `));
  }, /Secret name is not on the wallet custody allowlist/);

  assert.throws(() => {
    runBin(psqlBin, psqlArgs(port, 'pos_test', `
      BEGIN;
      SET LOCAL ROLE service_role;
      SELECT public.get_wallet_custody_vault_secret('');
      COMMIT;
    `));
  }, /Secret name is not on the wallet custody allowlist/);

  // 5. Unauthorized anon and authenticated callers fail closed
  for (const role of ['anon', 'authenticated']) {
    assert.throws(() => {
      runBin(psqlBin, psqlArgs(port, 'pos_test', `
        BEGIN;
        SET LOCAL ROLE ${role};
        SELECT public.get_wallet_custody_vault_secret('wayones_tron_api_key');
        COMMIT;
      `));
    }, /permission denied for function get_wallet_custody_vault_secret/);
  }

  // Internal guard rejects direct non-service_role invocation even if granted execute in test
  assert.throws(() => {
    runBin(psqlBin, psqlArgs(port, 'pos_test', `
      SELECT public.get_wallet_custody_vault_secret('wayones_tron_api_key');
    `));
  }, /Service role required/);

  // 6. Duplicate Vault record fails closed cleanly
  runBin(psqlBin, psqlArgs(port, 'pos_test', `
    INSERT INTO vault.secrets (name, secret) VALUES ('wayones_tron_api_key', 'duplicate-conflict');
  `));
  assert.throws(() => {
    runBin(psqlBin, psqlArgs(port, 'pos_test', `
      BEGIN;
      SET LOCAL ROLE service_role;
      SELECT public.get_wallet_custody_vault_secret('wayones_tron_api_key');
      COMMIT;
    `));
  }, /Ambiguous duplicate custody secret record detected/);

  console.log('PASS: 20261210171249_wallet_custody_vault_secret_access.sql PG17 rehearsal passed all negative, ACL, and allowlist assertions.');
} finally {
  if (clusterStarted) {
    try {
      runPgCtl(pgCtlBin, ['-D', dataDir, '-m', 'fast', 'stop']);
    } catch {
      // ignore cleanup error
    }
  }
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
