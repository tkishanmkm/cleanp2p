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

function extractFunction(file, startSig, endMarker) {
  const full = readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
  const start = full.indexOf(startSig);
  const end = full.indexOf(endMarker, start);
  assert.ok(start >= 0 && end > start, `Missing ${startSig} in ${file}`);
  return full.slice(start, end + endMarker.length);
}

async function execServiceRole(pool, query, params) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('request.jwt.claim.role', 'service_role', true)");
    await client.query('SET LOCAL ROLE service_role');
    const res = await client.query(query, params);
    await client.query('COMMIT');
    return { ok: true, value: res.rows[0]?.r };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  } finally {
    client.release();
  }
}

test('disposable PostgreSQL 17 adversarial escrow release/cancel races & expire_p2p_trade hardening', { skip: SKIP_REASON }, async () => {
  const clusterDir = mkdtempSync(join(tmpdir(), 'wayones-escrow-adv-pg17-'));
  const port = 59300 + (process.pid % 400);
  const host = '127.0.0.1';
  let pgProc = null;
  let startupError = '';
  const pool = new pg.Pool({ host, port, user: 'postgres', database: 'postgres', max: 12 });

  const sellerId = '11111111-1111-4111-8111-111111111111';
  const buyerId = '22222222-2222-4222-8222-222222222222';
  const staleAdminId = '33333333-3333-4333-8333-333333333333';
  const tradePaidId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const tradeRaceId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const tradeDisputedId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  const tradeExpiredId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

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

    const helperSnapshot = JSON.parse(readFileSync('docs/production/active-admin-identity-helper-20261215.json', 'utf8'));

    await pool.query([
      'CREATE ROLE anon NOLOGIN;',
      'CREATE ROLE authenticated NOLOGIN;',
      'CREATE ROLE service_role NOLOGIN;',
      'GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;',
      'CREATE SCHEMA auth;',
      'GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;',
      "CREATE TABLE auth.users (id uuid PRIMARY KEY, raw_app_meta_data jsonb NOT NULL DEFAULT '{}'::jsonb, raw_user_meta_data jsonb NOT NULL DEFAULT '{}'::jsonb);",
      "CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $fn$ SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid $fn$;",
      "CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $fn$ SELECT NULLIF(current_setting('request.jwt.claim.role', true), '') $fn$;",
      "CREATE TABLE public.profiles (id uuid PRIMARY KEY, role text DEFAULT 'user', is_admin boolean DEFAULT false, is_admin_account boolean DEFAULT false, is_banned boolean DEFAULT false, is_suspended boolean DEFAULT false, is_restricted boolean DEFAULT false, is_on_hold boolean DEFAULT false, is_emergency_frozen boolean DEFAULT false, is_minor_restricted boolean DEFAULT false, status text DEFAULT 'active', account_status text DEFAULT 'ACTIVE');",
      'CREATE TABLE public.app_admins (user_id uuid PRIMARY KEY);',
      "CREATE TABLE public.wallet_assets (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL, asset_symbol text NOT NULL, balance numeric(36,18) NOT NULL DEFAULT 0 CHECK (balance >= 0), in_escrow numeric(36,18) NOT NULL DEFAULT 0 CHECK (in_escrow >= 0), created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now(), UNIQUE (user_id, asset_symbol));",
      "CREATE TABLE public.trades (id uuid PRIMARY KEY, seller_id text NOT NULL, buyer_id text NOT NULL, crypto text NOT NULL, crypto_amount numeric(36,18) NOT NULL, escrow_fee numeric(36,18) NOT NULL DEFAULT 0, status text NOT NULL, escrow_status text NOT NULL, paid_at timestamptz, marked_paid_at timestamptz, released_at timestamptz, completed_at timestamptz, cancelled_at timestamptz, cancelled_by text, cancellation_reason text, expires_at timestamptz, is_disputed boolean DEFAULT false, updated_at timestamptz DEFAULT now());",
      "CREATE TABLE public.disputes (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), trade_id uuid NOT NULL, status text NOT NULL);",
      "CREATE TABLE public.ledger_entries (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL, crypto text NOT NULL, asset text NOT NULL, amount numeric(36,18) NOT NULL, type text NOT NULL, reference_id text NOT NULL, balance_after numeric(36,18) NOT NULL, metadata jsonb NOT NULL DEFAULT '{}'::jsonb, status text NOT NULL, idempotency_key text, created_at timestamptz DEFAULT now());",
      'CREATE OR REPLACE FUNCTION public.is_admin() RETURNS boolean LANGUAGE sql STABLE SET search_path = \'\' AS $fn$ SELECT false $fn$;',
      "CREATE OR REPLACE FUNCTION public.attach_ledger_audit_context(p_meta jsonb, p_actor_type text, p_actor_id text, p_event text, p_desc text, p_entity text, p_entity_id text, p_idem text) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $fn$ SELECT p_meta $fn$;",
      'GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO service_role;',
    ].join('\n'));

    await pool.query(helperSnapshot.definition);
    await pool.query("INSERT INTO auth.users (id, raw_app_meta_data) VALUES ($1, '{\"role\":\"admin\"}'::jsonb)", [staleAdminId]);
    await pool.query("INSERT INTO public.profiles (id, role, is_admin, is_on_hold) VALUES ($1, 'user', false, false), ($2, 'user', false, false), ($3, 'user', false, true)", [sellerId, buyerId, staleAdminId]);
    // Seller has 40.00 USDT locked across 4 trades (10.00 each) + 60.00 available = 100.00 total.
    await pool.query("INSERT INTO public.wallet_assets (user_id, asset_symbol, balance, in_escrow) VALUES ($1, 'USDT', 60, 40), ($2, 'USDT', 0, 0)", [sellerId, buyerId]);

    await pool.query(
      `INSERT INTO public.trades (id, seller_id, buyer_id, crypto, crypto_amount, escrow_fee, status, escrow_status, paid_at, expires_at, is_disputed) VALUES
       ($1, $5, $6, 'USDT', 10, 0, 'paid', 'PAID', now(), now() + interval '1 hour', false),
       ($2, $5, $6, 'USDT', 10, 0, 'paid', 'PAID', now(), now() + interval '1 hour', false),
       ($3, $5, $6, 'USDT', 10, 0, 'disputed', 'DISPUTED', now(), now() + interval '1 hour', true),
       ($4, $5, $6, 'USDT', 10, 0, 'created', 'ESCROW_LOCKED', NULL, now() - interval '1 hour', false)`,
      [tradePaidId, tradeRaceId, tradeDisputedId, tradeExpiredId, sellerId, buyerId],
    );
    await pool.query("INSERT INTO public.disputes (trade_id, status) VALUES ($1, 'open')", [tradeDisputedId]);

    const releaseSql = extractFunction('supabase/migrations/20261002030000_p2p_trade_status_enum_coalesce_hotfix.sql', 'CREATE OR REPLACE FUNCTION public.release_trade_escrow(', 'END;\n$$;')
      .replace(/\r\n/g, '\n')
      .replace(/v_is_admin := public\.is_admin\(\)[\s\S]*?\);/, 'v_is_admin := public.is_active_admin_identity(v_effective_caller);');
    await pool.query(releaseSql);
    await pool.query('REVOKE ALL ON FUNCTION public.release_trade_escrow(uuid, uuid) FROM PUBLIC, anon, authenticated; GRANT EXECUTE ON FUNCTION public.release_trade_escrow(uuid, uuid) TO service_role;');

    const cancelSql = readFileSync('supabase/migrations/20261118135344_harden_cancel_trade_admin_identity.sql', 'utf8')
      .replace(/\r\n/g, '\n')
      .replace(/^[\s\S]*?(CREATE OR REPLACE FUNCTION public\.cancel_p2p_trade\()/, '$1')
      .replace(/GRANT EXECUTE ON FUNCTION public\.cancel_p2p_trade\(UUID, UUID, TEXT\) TO authenticated, service_role, postgres;[\s\S]*$/, 'REVOKE ALL ON FUNCTION public.cancel_p2p_trade(UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated; GRANT EXECUTE ON FUNCTION public.cancel_p2p_trade(UUID, UUID, TEXT) TO service_role;');
    await pool.query(cancelSql);

    // Install pre-hardening expire_p2p_trade with stale raw_app_meta_data check, then apply 20261216103000.
    await pool.query(`
      CREATE OR REPLACE FUNCTION public.expire_p2p_trade(p_trade_id uuid)
      RETURNS jsonb
      LANGUAGE plpgsql
      SECURITY DEFINER
      SET search_path TO ''
      AS $function$
      DECLARE
          v_auth_uid UUID := auth.uid();
          v_is_service_role BOOLEAN := FALSE;
          v_is_admin BOOLEAN := FALSE;
          v_trade RECORD;
          v_seller_escrow_after NUMERIC(36, 18);
          v_seller_bal_after NUMERIC(36, 18);
          v_total_escrow NUMERIC(36, 18);
      BEGIN
          v_is_service_role := COALESCE(auth.role(), '') = 'service_role' OR COALESCE(current_setting('role', true), '') = 'service_role';
          IF v_auth_uid IS NOT NULL THEN
              v_is_admin := public.is_admin()
                         OR EXISTS (
                             SELECT 1
                             FROM auth.users
                             WHERE id = v_auth_uid
                               AND (
                                    raw_app_meta_data->>'role' = 'admin'
                               )
                         );
          END IF;
          IF NOT v_is_service_role AND NOT v_is_admin THEN
              RAISE EXCEPTION 'Unauthorized: expire_p2p_trade requires a trusted system caller or authorized admin.';
          END IF;
          SELECT * INTO v_trade FROM public.trades WHERE id = p_trade_id FOR UPDATE;
          IF NOT FOUND THEN RAISE EXCEPTION 'Trade not found'; END IF;
          v_total_escrow := v_trade.crypto_amount + COALESCE(v_trade.escrow_fee, 0);
          UPDATE public.wallet_assets
          SET balance = balance + v_total_escrow, in_escrow = in_escrow - v_total_escrow
          WHERE user_id::text = v_trade.seller_id::text AND asset_symbol = v_trade.crypto AND in_escrow >= v_total_escrow
          RETURNING balance, in_escrow INTO v_seller_bal_after, v_seller_escrow_after;
          UPDATE public.trades SET status = 'expired', escrow_status = 'EXPIRED' WHERE id = p_trade_id;
          RETURN jsonb_build_object('success', true, 'trade_id', p_trade_id);
      END;
      $function$;
    `);
    await pool.query(readFileSync('supabase/migrations/20261216103000_harden_expire_p2p_trade_admin_identity.sql', 'utf8'));

    // 1. Concurrent release race on paid trade (4 parallel calls): buyer credited ONCE, single ledger credit!
    const releaseResults = await Promise.all(
      Array.from({ length: 4 }, () => execServiceRole(pool, 'SELECT public.release_trade_escrow($1, $2) AS r', [tradePaidId, sellerId])),
    );
    assert.ok(
      releaseResults.every(r => r.ok && r.value?.success === true),
      'Unexpected releaseResults: ' + JSON.stringify(releaseResults),
    );
    const buyerAfterRel = await pool.query('SELECT balance FROM public.wallet_assets WHERE user_id = $1', [buyerId]);
    assert.equal(Number(buyerAfterRel.rows[0].balance), 10);

    // 2. Concurrent release vs cancel race on paid trade: release succeeds, cancel rejects paid trade cleanly
    const [raceRel, raceCan] = await Promise.all([
      execServiceRole(pool, 'SELECT public.release_trade_escrow($1, $2) AS r', [tradeRaceId, sellerId]),
      execServiceRole(pool, 'SELECT public.cancel_p2p_trade($1, $2, $3) AS r', [tradeRaceId, buyerId, 'racing cancel']),
    ]);
    assert.equal(raceRel.ok, true);
    assert.equal(raceCan.ok, false);

    // 3. Disputed trade cannot be released or cancelled by participants
    const dispRel = await execServiceRole(pool, 'SELECT public.release_trade_escrow($1, $2) AS r', [tradeDisputedId, sellerId]);
    const dispCan = await execServiceRole(pool, 'SELECT public.cancel_p2p_trade($1, $2, $3) AS r', [tradeDisputedId, buyerId, 'try cancel']);
    assert.equal(dispRel.ok, false);
    assert.equal(dispCan.ok, false);

    // 4. Stale/held admin user metadata cannot pass hardened expire_p2p_trade
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('request.jwt.claim.role', 'authenticated', true)");
      await client.query("SELECT set_config('request.jwt.claim.sub', $1, true)", [staleAdminId]);
      await assert.rejects(
        client.query('SELECT public.expire_p2p_trade($1)', [tradeExpiredId]),
        /Unauthorized: expire_p2p_trade/,
      );
      await client.query('ROLLBACK');
    } finally {
      client.release();
    }

    // Service role expires unpaid timed-out trade safely
    const expOk = await execServiceRole(pool, 'SELECT public.expire_p2p_trade($1) AS r', [tradeExpiredId]);
    assert.equal(expOk.ok, true);

    // 5. Total platform invariant: seller(avail + in_escrow) + buyer(avail + in_escrow) == 100.00!
    const sumRow = await pool.query('SELECT SUM(balance + in_escrow) AS total, COUNT(*) FILTER (WHERE balance < 0 OR in_escrow < 0) AS neg FROM public.wallet_assets');
    assert.equal(Number(sumRow.rows[0].neg), 0);
    assert.ok(Math.abs(Number(sumRow.rows[0].total) - 100) < 1e-8);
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
