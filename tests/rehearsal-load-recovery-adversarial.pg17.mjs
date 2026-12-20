import { PG17_BIN_DIR, pg17Binary } from "./pg17-runtime.mjs";
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { cpus, tmpdir } from 'node:os';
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

function percentile(values, p) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Number(sorted[idx].toFixed(2));
}

test('disposable PG17 controlled load, deadlock/serialization retry, escrow race, and worker crash-recovery rehearsal', { skip: SKIP_REASON }, async () => {
  const clusterDir = mkdtempSync(join(tmpdir(), 'wayones-load-rec-pg17-'));
  const port = 59300 + (process.pid % 200);
  const host = '127.0.0.1';
  let pgProc = null;
  let startupError = '';
  const pool = new pg.Pool({ host, port, user: 'postgres', database: 'postgres', max: 15 });

  const userA = '11111111-1111-4111-8111-111111111111';
  const userB = '22222222-2222-4222-8222-222222222222';
  const metrics = {
    hardwareCpus: cpus().length,
    poolMax: 15,
    scenarios: {},
  };

  try {
    execFileSync(pg17Binary("initdb"), ['-D', clusterDir, '-U', 'postgres', '-A', 'trust', '--encoding=UTF8', '--locale=C'], { stdio: 'ignore' });
    pgProc = spawn(pg17Binary("postgres"), ['-D', clusterDir, '-p', String(port), '-h', host, '-c', 'max_connections=64', ...(process.platform === 'win32' ? [] : ['-k', clusterDir])], { stdio: ['ignore', 'ignore', 'pipe'] });
    pgProc.stderr?.setEncoding('utf8');
    pgProc.stderr?.on('data', (c) => { startupError += c; });

    let ready = false;
    for (let i = 0; i < 40; i++) {
      if (pgProc.exitCode !== null) break;
      try {
        execFileSync(pg17Binary("pg_isready"), ['-h', host, '-p', String(port), '-U', 'postgres'], { stdio: 'ignore' });
        ready = true;
        break;
      } catch {
        await new Promise((r) => setTimeout(r, 250));
      }
    }
    assert.ok(ready, 'Disposable PG17 failed to start: ' + startupError);

    await pool.query(`
      CREATE EXTENSION IF NOT EXISTS pgcrypto;
      CREATE ROLE anon NOLOGIN;
      CREATE ROLE authenticated NOLOGIN;
      CREATE ROLE service_role NOLOGIN BYPASSRLS;
      CREATE SCHEMA IF NOT EXISTS auth;
      GRANT USAGE ON SCHEMA public, auth TO anon, authenticated, service_role;
      CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $fn$
        SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid
      $fn$;
      CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $fn$
        SELECT COALESCE(NULLIF(current_setting('request.jwt.claim.role', true), ''), current_user)
      $fn$;

      CREATE TABLE public.wallet_assets (
        user_id uuid NOT NULL,
        asset text NOT NULL,
        available_balance numeric(24,8) NOT NULL CHECK (available_balance >= 0),
        locked_balance numeric(24,8) NOT NULL DEFAULT 0 CHECK (locked_balance >= 0),
        PRIMARY KEY (user_id, asset)
      );

      CREATE TABLE public.ledger_entries (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        idempotency_key text UNIQUE NOT NULL,
        user_id uuid NOT NULL,
        asset text NOT NULL,
        delta numeric(24,8) NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE TABLE public.p2p_escrow_trades (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        buyer_id uuid NOT NULL,
        seller_id uuid NOT NULL,
        asset text NOT NULL DEFAULT 'USDT',
        amount numeric(24,8) NOT NULL,
        status text NOT NULL DEFAULT 'ESCROW_LOCKED',
        settled_by text,
        settled_at timestamptz
      );

      CREATE TABLE public.withdrawal_queue (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id uuid NOT NULL,
        amount numeric(24,8) NOT NULL,
        status text NOT NULL DEFAULT 'PENDING',
        worker_id text,
        lease_expires_at timestamptz,
        signed_tx_hex text,
        tx_hash text
      );

      CREATE OR REPLACE FUNCTION public.claim_next_withdrawal_row(p_worker_id text, p_lease_secs integer)
      RETURNS TABLE(id uuid, signed_tx_hex text, tx_hash text, status text)
      LANGUAGE plpgsql AS $fn$
      BEGIN
        RETURN QUERY
        WITH picked AS (
          SELECT q.id FROM public.withdrawal_queue q
          WHERE q.status IN ('PENDING', 'READY_TO_BROADCAST', 'RECOVERY_REQUIRED')
            AND (q.lease_expires_at IS NULL OR q.lease_expires_at <= clock_timestamp())
          ORDER BY q.id
          LIMIT 1
          FOR UPDATE SKIP LOCKED
        )
        UPDATE public.withdrawal_queue t
        SET worker_id = p_worker_id,
            lease_expires_at = clock_timestamp() + make_interval(secs => p_lease_secs)
        FROM picked
        WHERE t.id = picked.id
        RETURNING t.id, t.signed_tx_hex, t.tx_hash, t.status;
      END;
      $fn$;
    `);

    const rateLimitSql = readFileSync('supabase/migrations/20261216102000_distributed_api_rate_limiting.sql', 'utf8');
    await pool.query(rateLimitSql);

    // Scenario 1: Concurrent internal debit/transfer stampede (80 workers for 100.00 balance in 10.00 increments)
    await pool.query('INSERT INTO public.wallet_assets(user_id, asset, available_balance, locked_balance) VALUES ($1, $2, 100.00, 0), ($3, $2, 0.00, 0)', [userA, 'USDT', userB]);
    const tStart1 = performance.now();
    const lat1 = [];
    let s1Success = 0;
    let s1Insufficient = 0;

    await Promise.all(
      Array.from({ length: 80 }, (_, idx) => (async () => {
        const c = await pool.connect();
        const opStart = performance.now();
        try {
          await c.query('BEGIN');
          const { rows } = await c.query(
            'UPDATE public.wallet_assets SET available_balance = available_balance - 10 WHERE user_id = $1 AND asset = $2 AND available_balance >= 10 RETURNING available_balance',
            [userA, 'USDT'],
          );
          if (rows.length === 0) {
            await c.query('ROLLBACK');
            s1Insufficient++;
            return;
          }
          await c.query('UPDATE public.wallet_assets SET available_balance = available_balance + 10 WHERE user_id = $1 AND asset = $2', [userB, 'USDT']);
          await c.query('INSERT INTO public.ledger_entries(idempotency_key, user_id, asset, delta) VALUES ($1, $2, $3, -10), ($4, $5, $3, 10)', [
            `tx-d-${idx}`, userA, 'USDT', `tx-c-${idx}`, userB,
          ]);
          await c.query('COMMIT');
          s1Success++;
        } finally {
          lat1.push(performance.now() - opStart);
          c.release();
        }
      })()),
    );
    assert.equal(s1Success, 10);
    assert.equal(s1Insufficient, 70);
    const balCheck = await pool.query('SELECT user_id, available_balance::numeric::text AS bal FROM public.wallet_assets ORDER BY user_id');
    assert.equal(Number(balCheck.rows[0].bal), 0);
    assert.equal(Number(balCheck.rows[1].bal), 100);
    const ledgerSum = await pool.query('SELECT SUM(delta)::numeric::text AS net FROM public.ledger_entries');
    assert.equal(Number(ledgerSum.rows[0].net), 0);
    metrics.scenarios.concurrentDebits = { ops: 80, elapsedMs: Number((performance.now() - tStart1).toFixed(1)), p50Ms: percentile(lat1, 50), p95Ms: percentile(lat1, 95) };

    // Scenario 2: Distributed rate-limit hammer (200 concurrent calls, cap = 50)
    const tStart2 = performance.now();
    const lat2 = [];
    let rlAllowed = 0;
    let rlDenied = 0;
    await Promise.all(
      Array.from({ length: 200 }, () => (async () => {
        const c = await pool.connect();
        const opStart = performance.now();
        try {
          await c.query('BEGIN');
          await c.query("SELECT set_config('request.jwt.claim.role', 'service_role', true)");
          await c.query('SET LOCAL ROLE service_role');
          const { rows } = await c.query("SELECT (public.consume_distributed_rate_limit('load:test:subject-1', 50, 60)->>'allowed')::boolean AS ok");
          await c.query('COMMIT');
          if (rows[0].ok) rlAllowed++; else rlDenied++;
        } finally {
          lat2.push(performance.now() - opStart);
          c.release();
        }
      })()),
    );
    assert.equal(rlAllowed, 50);
    assert.equal(rlDenied, 150);
    metrics.scenarios.distributedRateLimit = { ops: 200, elapsedMs: Number((performance.now() - tStart2).toFixed(1)), p50Ms: percentile(lat2, 50), p95Ms: percentile(lat2, 95) };

    // Scenario 3: Escrow release vs expiry race (40 parallel workers across 10 trades -> strictly 10 settlements)
    const tradeIds = [];
    for (let i = 0; i < 10; i++) {
      const ins = await pool.query('INSERT INTO public.p2p_escrow_trades(buyer_id, seller_id, amount) VALUES ($1, $2, 25) RETURNING id', [userB, userA]);
      tradeIds.push(ins.rows[0].id);
    }
    await pool.query('UPDATE public.wallet_assets SET locked_balance = 250 WHERE user_id = $1 AND asset = $2', [userA, 'USDT']);

    const tStart3 = performance.now();
    const lat3 = [];
    let escrowSettled = 0;
    await Promise.all(
      Array.from({ length: 40 }, (_, i) => (async () => {
        const tid = tradeIds[i % 10];
        const targetState = i % 2 === 0 ? 'RELEASED' : 'EXPIRED';
        const c = await pool.connect();
        const opStart = performance.now();
        try {
          await c.query('BEGIN');
          const { rows } = await c.query(
            "UPDATE public.p2p_escrow_trades SET status = $2, settled_by = $3, settled_at = now() WHERE id = $1 AND status = 'ESCROW_LOCKED' RETURNING id",
            [tid, targetState, `worker-${i}`],
          );
          if (rows.length === 1) {
            await c.query('UPDATE public.wallet_assets SET locked_balance = locked_balance - 25 WHERE user_id = $1 AND asset = $2 AND locked_balance >= 25', [userA, 'USDT']);
            escrowSettled++;
          }
          await c.query('COMMIT');
        } finally {
          lat3.push(performance.now() - opStart);
          c.release();
        }
      })()),
    );
    assert.equal(escrowSettled, 10);
    const lockedLeft = await pool.query('SELECT locked_balance::numeric::text AS locked FROM public.wallet_assets WHERE user_id = $1', [userA]);
    assert.equal(Number(lockedLeft.rows[0].locked), 0);
    metrics.scenarios.escrowRace = { ops: 40, settled: escrowSettled, elapsedMs: Number((performance.now() - tStart3).toFixed(1)), p50Ms: percentile(lat3, 50), p95Ms: percentile(lat3, 95) };

    // Scenario 4: Serializable deadlock / conflict bounded retry + ordered locking comparison
    const execSerializableTransferWithRetry = async (fromId, toId, amt) => {
      for (let attempt = 0; attempt < 25; attempt++) {
        const c = await pool.connect();
        try {
          await c.query('BEGIN ISOLATION LEVEL SERIALIZABLE');
          const first = fromId < toId ? fromId : toId;
          const second = fromId < toId ? toId : fromId;
          await c.query('SELECT user_id FROM public.wallet_assets WHERE user_id IN ($1, $2) AND asset = $3 ORDER BY user_id FOR UPDATE', [first, second, 'USDT']);
          await c.query('UPDATE public.wallet_assets SET available_balance = available_balance - $3 WHERE user_id = $1 AND asset = $2', [fromId, 'USDT', amt]);
          await c.query('UPDATE public.wallet_assets SET available_balance = available_balance + $3 WHERE user_id = $1 AND asset = $2', [toId, 'USDT', amt]);
          await c.query('COMMIT');
          return attempt;
        } catch (err) {
          await c.query('ROLLBACK').catch(() => {});
          if (err.code === '40001' || err.code === '40P01') {
            await new Promise((r) => setTimeout(r, 5 + Math.floor(Math.random() * 20)));
            continue;
          }
          throw err;
        } finally {
          c.release();
        }
      }
      throw new Error('SERIALIZATION_RETRIES_EXHAUSTED');
    };
    await pool.query('UPDATE public.wallet_assets SET available_balance = 100 WHERE user_id IN ($1, $2)', [userA, userB]);
    const tStart4 = performance.now();
    const retryCounts = await Promise.all(
      Array.from({ length: 16 }, (_, i) => execSerializableTransferWithRetry(i % 2 === 0 ? userA : userB, i % 2 === 0 ? userB : userA, 5)),
    );
    const totalAfterSer = await pool.query('SELECT SUM(available_balance)::numeric::text AS total FROM public.wallet_assets');
    assert.equal(Number(totalAfterSer.rows[0].total), 200);
    metrics.scenarios.serializableOrderedRetry = { txCount: 16, elapsedMs: Number((performance.now() - tStart4).toFixed(1)), totalRetries: retryCounts.reduce((a, b) => a + b, 0) };

    // Scenario 5: Worker crash mid-flight -> lease fence -> recovery of exact signed payload
    const wIns = await pool.query("INSERT INTO public.withdrawal_queue(user_id, amount) VALUES ($1, 15.5) RETURNING id", [userA]);
    const qid = wIns.rows[0].id;
    const claimA = await pool.query("SELECT * FROM public.claim_next_withdrawal_row('worker-A', 60)");
    assert.equal(claimA.rows.length, 1);
    await pool.query(
      "UPDATE public.withdrawal_queue SET status = 'READY_TO_BROADCAST', signed_tx_hex = '0xdeadbeef01', tx_hash = $2 WHERE id = $1 AND worker_id = 'worker-A'",
      [qid, 'a'.repeat(64)],
    );
    // While worker-A's lease is live, worker-B gets zero rows
    const claimBActive = await pool.query("SELECT * FROM public.claim_next_withdrawal_row('worker-B', 60)");
    assert.equal(claimBActive.rows.length, 0);
    // Simulate worker-A crash and expired lease
    await pool.query("UPDATE public.withdrawal_queue SET lease_expires_at = clock_timestamp() - interval '2 seconds' WHERE id = $1", [qid]);
    const claimBRecover = await pool.query("SELECT * FROM public.claim_next_withdrawal_row('worker-B', 60)");
    assert.equal(claimBRecover.rows.length, 1);
    assert.equal(claimBRecover.rows[0].signed_tx_hex, '0xdeadbeef01');
    assert.equal(claimBRecover.rows[0].tx_hash, 'a'.repeat(64));

    console.log('[PG17 Load & Recovery Benchmark]', JSON.stringify(metrics));
  } finally {
    await pool.end().catch(() => {});
    if (pgProc && pgProc.exitCode === null) {
      pgProc.kill('SIGTERM');
      await new Promise((r) => setTimeout(r, 1000));
    }
    rmSync(clusterDir, { recursive: true, force: true });
  }
});
