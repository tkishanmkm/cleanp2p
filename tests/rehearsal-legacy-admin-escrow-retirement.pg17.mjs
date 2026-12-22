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
    return groups.split(/\r?\n/).some(line => /S-1-5-32-544/i.test(line) && !/deny only/i.test(line) && /Enabled group/i.test(line));
  } catch { return false; }
})();
const SKIP_REASON = !HAS_PG17 ? 'PostgreSQL 17 local binaries are unavailable.' : IS_ADMINISTRATOR ? 'Run under a standard non-admin Windows identity.' : false;
const MIGRATION = 'supabase/migrations/20261220280000_retire_legacy_admin_escrow_service_rpc.sql';

test('disposable PostgreSQL 17: revoke legacy escrow APIs, preserve canonical settlement, and fail closed', { skip: SKIP_REASON }, async () => {
  const clusterDir = mkdtempSync(join(tmpdir(), 'wayones-legacy-escrow-retirement-pg17-'));
  const port = 59900 + (process.pid % 80);
  const host = '127.0.0.1';
  let pgProc = null;
  let startupError = '';
  const pool = new pg.Pool({ host, port, user: 'postgres', database: 'postgres', max: 3 });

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
      'CREATE ROLE anon NOLOGIN',
      'CREATE ROLE authenticated NOLOGIN',
      'CREATE ROLE service_role NOLOGIN',
      'CREATE FUNCTION public.admin_refund_escrow(varchar,uuid,text) RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path=\'\' AS $$ SELECT true $$',
      'CREATE FUNCTION public.admin_release_escrow(varchar,uuid,text) RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path=\'\' AS $$ SELECT true $$',
      'CREATE FUNCTION public.admin_resolve_dispute(uuid,uuid,text,text) RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path=\'\' AS $$ SELECT true $$',
      'CREATE FUNCTION public.release_trade_escrow(uuid,uuid) RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path=\'\' AS $$ SELECT true $$',
      'REVOKE ALL ON FUNCTION public.release_trade_escrow(uuid,uuid) FROM PUBLIC, anon, authenticated',
      'GRANT EXECUTE ON FUNCTION public.admin_refund_escrow(varchar,uuid,text) TO PUBLIC, anon, authenticated, service_role',
      'GRANT EXECUTE ON FUNCTION public.admin_release_escrow(varchar,uuid,text) TO PUBLIC, anon, authenticated, service_role',
      'GRANT EXECUTE ON FUNCTION public.admin_resolve_dispute(uuid,uuid,text,text) TO PUBLIC, anon, authenticated, service_role',
      'GRANT EXECUTE ON FUNCTION public.release_trade_escrow(uuid,uuid) TO service_role',
    ].join(';\n') + ';');

    await pool.query(readFileSync(MIGRATION, 'utf8'));

    const acl = await pool.query([
      'SELECT',
      "has_function_privilege('anon','public.admin_refund_escrow(varchar,uuid,text)','EXECUTE') AS anon_refund,",
      "has_function_privilege('authenticated','public.admin_release_escrow(varchar,uuid,text)','EXECUTE') AS auth_release,",
      "has_function_privilege('service_role','public.admin_release_escrow(varchar,uuid,text)','EXECUTE') AS service_release,",
      "has_function_privilege('service_role','public.admin_resolve_dispute(uuid,uuid,text,text)','EXECUTE') AS service_dispute,",
      "has_function_privilege('service_role','public.release_trade_escrow(uuid,uuid)','EXECUTE') AS canonical_service,",
      "has_function_privilege('anon','public.release_trade_escrow(uuid,uuid)','EXECUTE') AS canonical_anon",
    ].join('\n'));
    assert.deepEqual(acl.rows[0], {
      anon_refund: false,
      auth_release: false,
      service_release: false,
      service_dispute: false,
      canonical_service: true,
      canonical_anon: false,
    });

    await pool.query('SET ROLE service_role');
    await assert.rejects(
      pool.query("SELECT public.admin_release_escrow('admin@example.invalid',gen_random_uuid(),'legacy')"),
      error => error.code === '42501',
    );
    const canonical = await pool.query('SELECT public.release_trade_escrow(gen_random_uuid(),gen_random_uuid()) AS ok');
    assert.equal(canonical.rows[0].ok, true);
    await pool.query('RESET ROLE');

    await pool.query('GRANT EXECUTE ON FUNCTION public.admin_release_escrow(varchar,uuid,text) TO service_role');
    await pool.query('DROP FUNCTION public.release_trade_escrow(uuid,uuid)');
    await assert.rejects(pool.query(readFileSync(MIGRATION, 'utf8')), /Canonical release_trade_escrow/);
    await pool.query('ROLLBACK');
    const rollback = await pool.query(
      "SELECT has_function_privilege('service_role','public.admin_release_escrow(varchar,uuid,text)','EXECUTE') AS still_granted",
    );
    assert.equal(rollback.rows[0].still_granted, true);

    console.log('PASS: legacy admin escrow APIs revoked from PUBLIC/anon/authenticated/service_role; canonical release remains callable; missing canonical dependency aborts without partial revocation.');
  } finally {
    await pool.end().catch(() => {});
    if (pgProc && !pgProc.killed) {
      pgProc.kill('SIGTERM');
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    rmSync(clusterDir, { recursive: true, force: true });
  }
});
