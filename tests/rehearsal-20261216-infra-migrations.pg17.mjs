import { PG17_BIN_DIR, pg17Binary } from "./pg17-runtime.mjs";
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';

const PG_BIN = PG17_BIN_DIR;
const HAS_PG17 = existsSync(pg17Binary("initdb")) && existsSync(pg17Binary("pg_isready"));
const IS_ADMINISTRATOR = process.platform === 'win32' && (() => {
  try {
    const groups = execFileSync('whoami.exe', ['/groups', '/fo', 'csv'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    return groups.split(/\r?\n/).some((line) => /S-1-5-32-544/i.test(line) && !/deny only/i.test(line) && /Enabled group/i.test(line));
  } catch {
    return false;
  }
})();
const SKIP_REASON = !HAS_PG17
  ? 'PostgreSQL 17 local binaries are unavailable.'
  : IS_ADMINISTRATOR
    ? 'Run under a standard non-admin Windows identity.'
    : false;

const MIGRATIONS = [
  'supabase/migrations/20261216100000_create_asset_networks_canonical_registry.sql',
  'supabase/migrations/20261216101000_archive_legacy_orphaned_deposit_addresses.sql',
  'supabase/migrations/20261216102000_distributed_api_rate_limiting.sql',
];

async function withJwtRole(client, role, sub, fn) {
  await client.query('BEGIN');
  try {
    await client.query("SELECT set_config('request.jwt.claim.role', $1, true)", [role]);
    await client.query("SELECT set_config('request.jwt.claim.sub', $1, true)", [sub || '']);
    await client.query(`SET LOCAL ROLE ${role}`);
    const result = await fn();
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  }
}

test('disposable PostgreSQL 17 rehearsal: asset_networks, orphaned address quarantine, and distributed rate limiting', { skip: SKIP_REASON }, async () => {
  const clusterDir = mkdtempSync(join(tmpdir(), 'wayones-infra-20261216-pg17-'));
  const port = 59700 + (process.pid % 400);
  const host = '127.0.0.1';
  let pgProc = null;
  let startupError = '';
  const pool = new pg.Pool({ host, port, user: 'postgres', database: 'postgres' });
  const authUserId = '11111111-1111-4111-8111-111111111111';
  const orphanAddrId = '96e572b3-13ea-400d-9ede-55f582ffb44c';
  const orphanUserId = '8925fed8-c8bf-44a3-97fa-bd806aade05a';

  try {
    execFileSync(pg17Binary("initdb"), ['-D', clusterDir, '-U', 'postgres', '-A', 'trust', '--encoding=UTF8', '--locale=C'], { stdio: 'ignore' });
    pgProc = spawn(pg17Binary("postgres"), ['-D', clusterDir, '-p', String(port), '-h', host, ...(process.platform === 'win32' ? [] : ['-k', clusterDir])], { stdio: ['ignore', 'ignore', 'pipe'] });
    pgProc.stderr?.setEncoding('utf8');
    pgProc.stderr?.on('data', chunk => { startupError += chunk; });

    let ready = false;
    for (let attempt = 0; attempt < 40; attempt += 1) {
      if (pgProc.exitCode !== null) break;
      try {
        execFileSync(pg17Binary("pg_isready"), ['-h', host, '-p', String(port), '-U', 'postgres'], { stdio: 'ignore' });
        ready = true;
        break;
      } catch {
        await new Promise(resolve => setTimeout(resolve, 250));
      }
    }
    assert.ok(ready, 'Disposable PostgreSQL did not start: ' + startupError);

    await pool.query([
      'CREATE ROLE anon NOLOGIN;',
      'CREATE ROLE authenticated NOLOGIN;',
      'CREATE ROLE service_role NOLOGIN;',
      'GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;',
      'CREATE SCHEMA auth;',
      'GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;',
      "CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $fn$ SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid $fn$;",
      "CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $fn$ SELECT NULLIF(current_setting('request.jwt.claim.role', true), '') $fn$;",
      'CREATE TABLE public.profiles (id uuid PRIMARY KEY);',
      'CREATE TABLE public.assets (code text PRIMARY KEY, name text, decimals integer, is_enabled boolean DEFAULT true);',
      'CREATE TABLE public.ledger_entries (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL);',
      "CREATE TABLE public.deposit_addresses (id uuid PRIMARY KEY, user_id uuid NOT NULL, asset text, chain text, crypto text, status text, address text NOT NULL, network text, is_active boolean DEFAULT false, asset_code text, asset_symbol text, network_code text, derivation_path text, derivation_index integer, custody_provider text, xpub_fingerprint text, created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now());",
    ].join('\n'));

    await pool.query(
      `INSERT INTO public.deposit_addresses (id, user_id, asset, chain, crypto, status, address, network, is_active, asset_code, asset_symbol, network_code, derivation_path, derivation_index, custody_provider, xpub_fingerprint)
       VALUES ($1, $2, 'BTC', 'bitcoin', 'BTC', 'orphaned', 'bc1q36u3e3rlsw6d75dejm4xyvvre7trfkcu2nxv5p', 'bitcoin', false, 'BTC', 'BTC', 'bitcoin', 'm/84''/0''/0''/0/327', 327, 'internal_hd', NULL)`,
      [orphanAddrId, orphanUserId],
    );

    for (const file of MIGRATIONS) {
      await pool.query(readFileSync(file, 'utf8'));
    }

    const client = await pool.connect();
    try {
      // 1) Canonical asset_networks seeded with 6 mainnet pairs, RLS enforced
      const nets = await withJwtRole(client, 'authenticated', authUserId, async () => {
        return (await client.query('SELECT asset_code, network_code, token_contract, required_confirmations FROM public.asset_networks ORDER BY asset_code, network_code')).rows;
      });
      assert.equal(nets.length, 6);
      assert.deepEqual(
        nets.map(r => `${r.asset_code}:${r.network_code}:${r.required_confirmations}`),
        ['BTC:BTC:2', 'ETH:ERC20:12', 'LTC:LTC:6', 'USDT:BEP20:15', 'USDT:ERC20:12', 'USDT:TRC20:19'],
      );
      await assert.rejects(
        withJwtRole(client, 'anon', '', () => client.query('SELECT * FROM public.asset_networks')),
        /permission denied/,
      );
      await assert.rejects(
        withJwtRole(client, 'authenticated', authUserId, () => client.query("DELETE FROM public.asset_networks WHERE asset_code = 'BTC'")),
        /permission denied/,
      );

      // 2) Legacy orphaned deposit address archived & locked against reactivation
      const archived = await client.query('SELECT legacy_deposit_address_id, had_prior_ledger_activity, derivation_index FROM public.legacy_quarantined_deposit_addresses');
      assert.equal(archived.rows.length, 1);
      assert.equal(archived.rows[0].legacy_deposit_address_id, orphanAddrId);
      assert.equal(archived.rows[0].had_prior_ledger_activity, false);
      assert.equal(archived.rows[0].derivation_index, 327);

      await assert.rejects(
        withJwtRole(client, 'authenticated', authUserId, () => client.query('SELECT * FROM public.legacy_quarantined_deposit_addresses')),
        /permission denied/,
      );
      await assert.rejects(
        client.query("UPDATE public.deposit_addresses SET is_active = true, status = 'active' WHERE id = $1", [orphanAddrId]),
        /Quarantined legacy deposit addresses cannot be reactivated/,
      );
      await assert.rejects(
        client.query('UPDATE public.deposit_addresses SET user_id = $1 WHERE id = $2', [authUserId, orphanAddrId]),
        /Quarantined legacy deposit addresses cannot be reactivated/,
      );

      await assert.rejects(
        withJwtRole(client, 'authenticated', authUserId, () => client.query("SELECT public.record_legacy_quarantined_deposit_event('bitcoin', 'bc1q36u3e3rlsw6d75dejm4xyvvre7trfkcu2nxv5p', 'tx1', 0, 'BTC', 0.01, 'late')")),
        /permission denied/,
      );
      const evtId = await withJwtRole(client, 'service_role', '', async () => {
        return (await client.query("SELECT public.record_legacy_quarantined_deposit_event('bitcoin', 'bc1q36u3e3rlsw6d75dejm4xyvvre7trfkcu2nxv5p', 'tx1', 0, 'BTC', 0.01, 'late deposit quarantined') AS id")).rows[0].id;
      });
      assert.ok(evtId);

      // 3) Distributed API rate limiting enforces window and denies direct customer calls
      await assert.rejects(
        withJwtRole(client, 'authenticated', authUserId, () => client.query("SELECT public.consume_distributed_rate_limit('k1', 3, 60)")),
        /permission denied/,
      );

      const d1 = await withJwtRole(client, 'service_role', '', async () => (await client.query("SELECT public.consume_distributed_rate_limit('bucket-1', 3, 60) AS d")).rows[0].d);
      const d2 = await withJwtRole(client, 'service_role', '', async () => (await client.query("SELECT public.consume_distributed_rate_limit('bucket-1', 3, 60) AS d")).rows[0].d);
      const d3 = await withJwtRole(client, 'service_role', '', async () => (await client.query("SELECT public.consume_distributed_rate_limit('bucket-1', 3, 60) AS d")).rows[0].d);
      const d4 = await withJwtRole(client, 'service_role', '', async () => (await client.query("SELECT public.consume_distributed_rate_limit('bucket-1', 3, 60) AS d")).rows[0].d);
      assert.deepEqual([d1.allowed, d2.allowed, d3.allowed, d4.allowed], [true, true, true, false]);
      assert.equal(d4.remaining, 0);
      assert.ok(d4.retry_after_seconds > 0);
    } finally {
      client.release();
    }
  } finally {
    await pool.end().catch(() => {});
    try {
      execFileSync(pg17Binary("pg_ctl"), ['-D', clusterDir, 'stop', '-m', 'immediate'], { stdio: 'ignore' });
    } catch {
      if (pgProc && pgProc.exitCode === null) {
        pgProc.kill('SIGTERM');
        await new Promise(resolve => setTimeout(resolve, 500));
      }
    }
    rmSync(clusterDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
  }
});
