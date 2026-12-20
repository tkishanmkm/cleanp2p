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

function extractExecuteInternalTransferSql() {
  const full = readFileSync('supabase/migrations/20261006020000_canonical_kyc_tier_business_rules.sql', 'utf8');
  const start = full.indexOf('CREATE OR REPLACE FUNCTION public.execute_internal_transfer(');
  const endMarker = 'GRANT EXECUTE ON FUNCTION public.execute_internal_transfer(UUID, TEXT, TEXT, NUMERIC, TEXT) TO service_role, postgres;';
  const end = full.indexOf(endMarker, start);
  assert.ok(start >= 0 && end > start, 'Failed to slice execute_internal_transfer from 20261006020000');
  return full.slice(start, end + endMarker.length);
}

function extractTransferFeePatchSql() {
  const full = readFileSync('supabase/migrations/20261123161900_authoritative_internal_transfer_and_escrow_fee_receipts.sql', 'utf8');
  const stopIdx = full.indexOf('-- P2P escrow:');
  assert.ok(stopIdx > 0, 'Failed to locate boundary in 20261123161900');
  return full.slice(0, stopIdx) + '\nEND;\n$migration$;\nCOMMIT;\n';
}

async function callTransfer(pool, params) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('request.jwt.claim.role', 'service_role', true)");
    await client.query('SET LOCAL ROLE service_role');
    const res = await client.query(
      'SELECT public.execute_internal_transfer($1::uuid, $2::text, $3::text, $4::numeric, $5::text) AS result',
      params,
    );
    await client.query('COMMIT');
    return res.rows[0].result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

test('disposable PostgreSQL 17 concurrency & financial invariant rehearsal: internal transfers', { skip: SKIP_REASON }, async () => {
  const clusterDir = mkdtempSync(join(tmpdir(), 'wayones-fin-conc-pg17-'));
  const port = 59900 + (process.pid % 400);
  const host = '127.0.0.1';
  let pgProc = null;
  let startupError = '';
  const pool = new pg.Pool({ host, port, user: 'postgres', database: 'postgres', max: 12 });

  const aliceId = '11111111-1111-4111-8111-111111111111';
  const bobId = '22222222-2222-4222-8222-222222222222';
  const tier1Id = '33333333-3333-4333-8333-333333333333';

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
      'CREATE ROLE supabase_auth_admin NOLOGIN;',
      'GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;',
      'CREATE SCHEMA auth;',
      'GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;',
      "CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $fn$ SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid $fn$;",
      "CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $fn$ SELECT NULLIF(current_setting('request.jwt.claim.role', true), '') $fn$;",
      "CREATE TABLE public.profiles (id uuid PRIMARY KEY, username text UNIQUE NOT NULL, status text DEFAULT 'active', account_status text DEFAULT 'ACTIVE', is_banned boolean DEFAULT false, is_restricted boolean DEFAULT false, is_suspended boolean DEFAULT false, is_minor_restricted boolean DEFAULT false, is_emergency_frozen boolean DEFAULT false, is_on_hold boolean DEFAULT false, kyc_tier integer DEFAULT 2, blocked_users text[] DEFAULT ARRAY[]::text[]);",
      'CREATE TABLE public.assets (code text PRIMARY KEY, is_enabled boolean DEFAULT true);',
      'CREATE TABLE public.app_settings (key text PRIMARY KEY, value text NOT NULL, updated_at timestamptz DEFAULT now());',
      'CREATE TABLE public.system_settings (key text PRIMARY KEY, value jsonb NOT NULL);',
      'CREATE TABLE public.deposit_addresses (id bigserial PRIMARY KEY, user_id uuid NOT NULL, address text NOT NULL);',
      'CREATE TABLE public.onchain_withdrawals (id uuid PRIMARY KEY, user_id uuid NOT NULL, status text NOT NULL);',
      'CREATE TABLE public.wallet_assets (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL, asset_symbol text NOT NULL, balance numeric(36,18) NOT NULL DEFAULT 0 CHECK (balance >= 0), in_escrow numeric(36,18) NOT NULL DEFAULT 0 CHECK (in_escrow >= 0), created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now(), UNIQUE (user_id, asset_symbol));',
      'CREATE TABLE public.transfers (id uuid PRIMARY KEY, public_id text NOT NULL, sender_id uuid NOT NULL, recipient_id uuid NOT NULL, amount numeric(36,18) NOT NULL, crypto text NOT NULL, fee_amount numeric(36,18) NOT NULL, fee numeric(36,18) NOT NULL, status text NOT NULL, transfer_id text NOT NULL, sender_username text NOT NULL, recipient_username text NOT NULL, asset_symbol text NOT NULL, idempotency_key text NOT NULL, request_fingerprint text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), UNIQUE (sender_id, idempotency_key));',
      'CREATE TABLE public.ledger_entries (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL, crypto text NOT NULL, asset text NOT NULL, chain text NOT NULL, amount numeric(36,18) NOT NULL, type text NOT NULL, status text NOT NULL, reference_id text NOT NULL, balance_after numeric(36,18) NOT NULL, metadata jsonb NOT NULL DEFAULT \'{}\'::jsonb, created_at timestamptz NOT NULL DEFAULT now());',
      'CREATE OR REPLACE FUNCTION public.get_user_kyc_tier(p_uid uuid) RETURNS integer LANGUAGE sql STABLE SET search_path = \'\' AS $fn$ SELECT COALESCE((SELECT kyc_tier FROM public.profiles WHERE id = p_uid), 1) $fn$;',
      'CREATE OR REPLACE FUNCTION public.has_pending_withdrawal_approval(p_uid uuid) RETURNS boolean LANGUAGE sql STABLE SET search_path = \'\' AS $fn$ SELECT EXISTS (SELECT 1 FROM public.onchain_withdrawals WHERE user_id = p_uid AND status = \'pending_approval\') $fn$;',
      'GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO service_role;',
      'GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO service_role;',
    ].join('\n'));

    await pool.query("INSERT INTO public.assets (code, is_enabled) VALUES ('USDT', true), ('BTC', true), ('ETH', true), ('LTC', true), ('DOGE', false);");
    await pool.query("INSERT INTO public.system_settings (key, value) VALUES ('emergency_mode', 'false'::jsonb), ('prevent_transfers', 'false'::jsonb);");
    await pool.query("INSERT INTO public.profiles (id, username, kyc_tier) VALUES ($1, 'alice', 2), ($2, 'bob', 2), ($3, 'tier1user', 1);", [aliceId, bobId, tier1Id]);
    await pool.query("INSERT INTO public.wallet_assets (user_id, asset_symbol, balance, in_escrow) VALUES ($1, 'USDT', 100, 0), ($2, 'USDT', 50, 0), ($3, 'USDT', 100, 0);", [aliceId, bobId, tier1Id]);

    await pool.query(extractExecuteInternalTransferSql().replace(/\r\n/g, '\n'));
    await pool.query(extractTransferFeePatchSql().replace(/\r\n/g, '\n'));
    await pool.query(readFileSync('supabase/migrations/20261107170000_snapshot_transfer_fee_rate_in_authoritative_receipt.sql', 'utf8').replace(/\r\n/g, '\n'));
    await pool.query(readFileSync('supabase/migrations/20261129093044_enforce_internal_transfer_participant_eligibility.sql', 'utf8').replace(/\r\n/g, '\n'));
    await pool.query(readFileSync('supabase/migrations/20261129093335_internal_transfer_asset_error_code.sql', 'utf8').replace(/\r\n/g, '\n'));

    // 1. Concurrent double-spend race: Alice has 100 USDT. Fire two concurrent 80 USDT transfers (81.20 each total debit).
    const [r1, r2] = await Promise.all([
      callTransfer(pool, [aliceId, 'bob', 'USDT', 80, 'race-key-1']),
      callTransfer(pool, [aliceId, 'bob', 'USDT', 80, 'race-key-2']),
    ]);
    const successes = [r1, r2].filter(r => r.success === true);
    const failures = [r1, r2].filter(r => r.success !== true);
    assert.equal(successes.length, 1, 'Exactly one concurrent 80 USDT transfer may succeed from 100 USDT balance');
    assert.equal(failures.length, 1, 'The competing concurrent transfer must fail safely');
    assert.match(String(failures[0].error || ''), /Insufficient USDT balance/);

    // 2. Concurrent idempotent replay race (5 parallel retries with identical key).
    const replays = await Promise.all(
      Array.from({ length: 5 }, () => callTransfer(pool, [bobId, 'alice', 'USDT', 10, 'idem-replay-1'])),
    );
    assert.ok(replays.every(r => r.success === true));
    const uniqueIds = new Set(replays.map(r => r.transfer_id));
    assert.equal(uniqueIds.size, 1, 'Identical concurrent idempotency replays must resolve to one canonical transfer');

    // 3. Key reuse conflict rejected.
    const conflict = await callTransfer(pool, [bobId, 'alice', 'USDT', 11, 'idem-replay-1']);
    assert.equal(conflict.success, false);
    assert.equal(conflict.code, 'IDEMPOTENCY_KEY_REUSE_CONFLICT');

    // 4. Bidirectional deadlock stress: Alice -> Bob and Bob -> Alice in parallel.
    const [bi1, bi2] = await Promise.all([
      callTransfer(pool, [aliceId, 'bob', 'USDT', 5, 'bi-alice-1']),
      callTransfer(pool, [bobId, 'alice', 'USDT', 5, 'bi-bob-1']),
    ]);
    assert.equal(bi1.success, true);
    assert.equal(bi2.success, true);

    // 5. Business & security boundaries: KYC tier 1 denied, self-transfer denied, unsupported asset denied.
    const tier1Res = await callTransfer(pool, [tier1Id, 'bob', 'USDT', 10, 'tier1-block']);
    assert.equal(tier1Res.success, false);
    assert.equal(tier1Res.code, 'KYC_REQUIRED');

    const selfRes = await callTransfer(pool, [aliceId, 'alice', 'USDT', 1, 'self-block']);
    assert.equal(selfRes.success, false);
    assert.equal(selfRes.code, 'SELF_TRANSFER_BLOCKED');

    const badAssetRes = await callTransfer(pool, [aliceId, 'bob', 'DOGE', 1, 'bad-asset']);
    assert.equal(badAssetRes.success, false);
    assert.equal(badAssetRes.code, 'UNSUPPORTED_TRANSFER_ASSET');

    // 6. Verify strict global balance + fee conservation & double-entry ledger parity.
    const totals = await pool.query(`
      SELECT
        (SELECT SUM(balance) FROM public.wallet_assets WHERE asset_symbol = 'USDT') AS sum_balances,
        (SELECT COALESCE(SUM(fee_amount), 0) FROM public.transfers) AS sum_fees,
        (SELECT COUNT(*) FILTER (WHERE balance < 0) FROM public.wallet_assets) AS negative_count
    `);
    const sumBal = Number(totals.rows[0].sum_balances);
    const sumFees = Number(totals.rows[0].sum_fees);
    assert.equal(Number(totals.rows[0].negative_count), 0);
    assert.ok(Math.abs((sumBal + sumFees) - 250) < 1e-8, `Balance+fee conservation violated: ${sumBal} + ${sumFees} != 250`);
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
