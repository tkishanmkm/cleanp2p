import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import net from 'node:net';
import pg from 'pg';

const { Pool } = pg;

function getPg17BinDir() {
  const candidates = [
    process.env.PG17_BIN_DIR,
    'C:\\Program Files\\PostgreSQL\\17\\bin',
  ].filter(Boolean);
  for (const dir of candidates) {
    try {
      const ver = execFileSync(path.join(dir, 'postgres.exe'), ['--version'], {
        encoding: 'utf8',
      });
      if (/17\.\d+/.test(ver)) return dir;
    } catch {}
  }
  return null;
}

function findFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      srv.close(() => resolve(addr.port));
    });
  });
}

function isRunningElevatedWindowsAdmin() {
  if (process.platform !== 'win32') return false;
  try {
    const out = execFileSync('whoami.exe', ['/groups'], { encoding: 'utf8' });
    return out
      .split(/\r?\n/)
      .some((l) => /S-1-5-32-544/i.test(l) && /Enabled group/i.test(l) && !/deny only/i.test(l));
  } catch {
    return false;
  }
}

async function waitForPg(pool) {
  for (let i = 0; i < 40; i += 1) {
    try {
      await pool.query('SELECT 1');
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 250));
    }
  }
  throw new Error('PG17 cluster startup timed out.');
}

test('disposable PG17 GCRA rate-limit rehearsal: anti-boundary-burst, 40-concurrency race, Retry-After & bounded cleanup', async (t) => {
  const binDir = getPg17BinDir();
  if (!binDir || isRunningElevatedWindowsAdmin()) {
    t.skip('Requires non-elevated Windows token and local PG17 binaries.');
    return;
  }

  const dataDir = mkdtempSync(path.join(tmpdir(), 'wayones-pg17-gcra-'));
  const port = await findFreePort();
  let proc = null;
  let pool = null;

  try {
    execFileSync(
      path.join(binDir, 'initdb.exe'),
      ['-D', dataDir, '-U', 'postgres', '--auth=trust', '--encoding=UTF8', '--no-sync'],
      { stdio: 'pipe' },
    );

    proc = spawn(
      path.join(binDir, 'postgres.exe'),
      ['-D', dataDir, '-p', String(port), '-k', dataDir, '-h', '127.0.0.1'],
      { stdio: 'pipe' },
    );

    pool = new Pool({
      host: '127.0.0.1',
      port,
      user: 'postgres',
      database: 'postgres',
      max: 24,
    });
    await waitForPg(pool);

    // Bootstrap minimal Supabase auth stubs & service_role
    await pool.query(`
      CREATE SCHEMA IF NOT EXISTS auth;
      DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF; END $$;
      DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF; END $$;
      DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN; END IF; END $$;
      CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$ SELECT 'service_role'::text; $$;
    `);

    const m1 = readFileSync('supabase/migrations/20261216102000_distributed_api_rate_limiting.sql', 'utf8');
    const m2 = readFileSync('supabase/migrations/20261218100000_gcra_distributed_rate_limiting.sql', 'utf8');
    await pool.query(m1);
    await pool.query(m2);

    // 1. Fixed-window boundary burst elimination + Retry-After mathematical check
    // max=5 requests, window=20s => emission T = 4s
    const burstKey = 'wallet:withdraw:account:' + 'a'.repeat(64);
    for (let i = 1; i <= 5; i += 1) {
      const { rows } = await pool.query(
        'SELECT public.consume_distributed_rate_limit($1, 5, 20) AS res',
        [burstKey],
      );
      assert.equal(rows[0].res.allowed, true, `burst request ${i}/5 should succeed`);
    }
    const denied = await pool.query(
      'SELECT public.consume_distributed_rate_limit($1, 5, 20) AS res',
      [burstKey],
    );
    assert.equal(denied.rows[0].res.allowed, false);
    assert.equal(denied.rows[0].res.remaining, 0);
    assert.ok(denied.rows[0].res.retry_after_seconds >= 1 && denied.rows[0].res.retry_after_seconds <= 5,
      `Expected GCRA emission retry_after ~1-4s, got ${denied.rows[0].res.retry_after_seconds}`);

    // Re-hashing denied call multiple times does not inflate tat artificially
    const denied2 = await pool.query(
      'SELECT public.consume_distributed_rate_limit($1, 5, 20) AS res',
      [burstKey],
    );
    assert.equal(denied2.rows[0].res.allowed, false);
    assert.ok(denied2.rows[0].res.retry_after_seconds <= 5);

    // 2. Concurrent race check: 40 parallel transactions for budget max=10 must allow EXACTLY 10 and deny 30
    const raceKey = 'p2p:trades_create:account:' + 'b'.repeat(64);
    const raceResults = await Promise.all(
      Array.from({ length: 40 }, () =>
        pool.query('SELECT public.consume_distributed_rate_limit($1, 10, 60) AS res', [raceKey]),
      ),
    );
    const allowedCount = raceResults.filter((r) => r.rows[0].res.allowed === true).length;
    const deniedCount = raceResults.filter((r) => r.rows[0].res.allowed === false).length;
    assert.equal(allowedCount, 10, `Expected exactly 10 allowed under 40-concurrency race, got ${allowedCount}`);
    assert.equal(deniedCount, 30);

    // 3. Recovery after emission interval elapses (max=2, window=2s => emission=1s)
    const recoveryKey = 'recovery:bucket:' + 'c'.repeat(64);
    assert.equal((await pool.query('SELECT public.consume_distributed_rate_limit($1, 2, 2) AS r', [recoveryKey])).rows[0].r.allowed, true);
    assert.equal((await pool.query('SELECT public.consume_distributed_rate_limit($1, 2, 2) AS r', [recoveryKey])).rows[0].r.allowed, true);
    assert.equal((await pool.query('SELECT public.consume_distributed_rate_limit($1, 2, 2) AS r', [recoveryKey])).rows[0].r.allowed, false);
    await new Promise((r) => setTimeout(r, 1150));
    const recovered = await pool.query('SELECT public.consume_distributed_rate_limit($1, 2, 2) AS r', [recoveryKey]);
    assert.equal(recovered.rows[0].r.allowed, true, 'Expected 1 GCRA token replenishment after 1s emission interval');

    // 4. Bounded cleanup & explicit purge RPC
    await pool.query(`
      INSERT INTO public.api_rate_limit_buckets (bucket_key, window_started_at, request_count, expires_at, tat)
      SELECT 'stale:' || g::text, now() - interval '3 hours', 1, now() - interval '2 hours', now() - interval '2 hours'
      FROM generate_series(1, 75) AS g;
    `);
    await pool.query('SELECT public.consume_distributed_rate_limit($1, 5, 60)', ['fresh:' + 'd'.repeat(64)]);
    const afterOpportunistic = await pool.query("SELECT count(*)::int AS cnt FROM public.api_rate_limit_buckets WHERE bucket_key LIKE 'stale:%'");
    assert.equal(afterOpportunistic.rows[0].cnt, 25, 'Opportunistic cleanup must bound deletions to 50 rows per request');

    const { rows: purgeRes } = await pool.query('SELECT public.purge_expired_api_rate_limit_buckets(500) AS deleted');
    assert.equal(purgeRes[0].deleted, 25, 'Explicit batch purge clears remaining stale buckets');

    // 5. Least-privilege check: authenticated / anon roles must be denied EXECUTE on both RPCs
    await pool.query("CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$ SELECT 'authenticated'::text; $$;");
    const unprivClient = await pool.connect();
    try {
      await unprivClient.query('BEGIN');
      await unprivClient.query('SET LOCAL ROLE authenticated');
      await assert.rejects(
        () => unprivClient.query('SELECT public.consume_distributed_rate_limit($1, 5, 60)', ['unauth:' + 'e'.repeat(64)]),
        /permission denied|42501/i,
      );
      await unprivClient.query('ROLLBACK');

      await unprivClient.query('BEGIN');
      await unprivClient.query('SET LOCAL ROLE authenticated');
      await assert.rejects(
        () => unprivClient.query('SELECT public.purge_expired_api_rate_limit_buckets(10)'),
        /permission denied|42501/i,
      );
      await unprivClient.query('ROLLBACK');
    } finally {
      unprivClient.release();
    }
  } finally {
    if (pool) await pool.end().catch(() => {});
    if (proc && !proc.killed) {
      proc.kill('SIGTERM');
      if (process.platform === 'win32') {
        spawnSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore' });
      }
    }
    rmSync(dataDir, { recursive: true, force: true });
  }
});
