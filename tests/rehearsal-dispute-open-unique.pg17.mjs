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
  } catch { return false; }
})();
const SKIP_REASON = !HAS_PG17
  ? 'PostgreSQL 17 local binaries are unavailable.'
  : IS_ADMINISTRATOR
    ? 'Run under a standard non-admin Windows identity.'
    : false;
const MIGRATION = 'supabase/migrations/20261219213000_enforce_one_open_dispute_per_trade.sql';

test('disposable PostgreSQL 17 rehearsal: single open dispute index preflight and unique enforcement', { skip: SKIP_REASON }, async () => {
  const clusterDir = mkdtempSync(join(tmpdir(), 'wayones-one-open-dispute-pg17-'));
  const port = 59500 + (process.pid % 400);
  const host = '127.0.0.1';
  let pgProc = null;
  let startupError = '';
  const pool = new pg.Pool({ host, port, user: 'postgres', database: 'postgres', max: 4 });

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
      } catch { await new Promise(resolve => setTimeout(resolve, 250)); }
    }
    assert.ok(ready, 'Disposable PostgreSQL did not start: ' + startupError);

    await pool.query([
      "CREATE TYPE public.dispute_status AS ENUM ('open','resolved','cancelled');",
      'CREATE TABLE public.disputes (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), trade_id uuid, status public.dispute_status NOT NULL);'
    ].join('\n'));

    const tradeId = '00000000-0000-0000-0000-000000000001';
    await pool.query(
      "INSERT INTO public.disputes (trade_id,status) VALUES ($1,'open'),($1,'open')",
      [tradeId],
    );

    const client = await pool.connect();
    try {
      await assert.rejects(client.query(readFileSync(MIGRATION, 'utf8')), (error) => {
        assert.equal(error.detail, 'DUPLICATE_OPEN_DISPUTES_REQUIRE_MANUAL_RECONCILIATION');
        return true;
      });
      await client.query('ROLLBACK');
    } finally {
      client.release();
    }

    const absentAfterPreflightFailure = await pool.query(
      "SELECT to_regclass('public.disputes_one_open_per_trade_uidx') IS NULL AS missing",
    );
    assert.equal(absentAfterPreflightFailure.rows[0].missing, true, 'failed preflight must not leave an index or modify dispute cases');

    await pool.query(
      "DELETE FROM public.disputes WHERE id = (SELECT id FROM public.disputes WHERE trade_id=$1 AND status='open' ORDER BY id DESC LIMIT 1)",
      [tradeId],
    );
    await pool.query(readFileSync(MIGRATION, 'utf8'));

    const index = await pool.query(
      "SELECT i.indisunique AS unique_index, i.indisvalid AS valid_index, pg_get_expr(i.indpred,i.indrelid) AS predicate FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid WHERE c.relname='disputes_one_open_per_trade_uidx'",
    );
    assert.equal(index.rows.length, 1);
    assert.equal(index.rows[0].unique_index, true);
    assert.equal(index.rows[0].valid_index, true);
    assert.match(index.rows[0].predicate, /status = 'open'/i);

    await assert.rejects(
      pool.query("INSERT INTO public.disputes (trade_id,status) VALUES ($1,'open')", [tradeId]),
      error => error.code === '23505',
    );
    await pool.query(
      "INSERT INTO public.disputes (trade_id,status) VALUES ($1,'resolved'),($1,'resolved')",
      [tradeId],
    );
    await pool.query(
      "INSERT INTO public.disputes (trade_id,status) VALUES (NULL,'open'),(NULL,'open')",
    );

    const count = await pool.query(
      "SELECT count(*)::integer AS open_count FROM public.disputes WHERE trade_id=$1 AND status='open'",
      [tradeId],
    );
    assert.equal(count.rows[0].open_count, 1);

    console.log('PASS: duplicate preflight aborts without mutation; unique index blocks second open case and allows resolved/null-trade records.');
  } finally {
    await pool.end().catch(() => {});
    if (pgProc && !pgProc.killed) {
      pgProc.kill('SIGTERM');
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    rmSync(clusterDir, { recursive: true, force: true });
  }
});
