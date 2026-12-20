import { PG17_BIN_DIR, pg17Binary } from "./pg17-runtime.mjs";
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';

const PG_BIN = PG17_BIN_DIR;
const MIGRATION = 'supabase/migrations/20261220220000_harden_withdrawal_approval_full_admin.sql';
const HAS_PG17 = existsSync(pg17Binary("initdb")) && existsSync(pg17Binary("pg_isready"));
const IS_ADMINISTRATOR = process.platform === 'win32' && (() => {
  try {
    const groups = execFileSync('whoami.exe', ['/groups', '/fo', 'csv'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    return groups.split(/\\r?\\n/).some(line => /S-1-5-32-544/i.test(line) && !/deny only/i.test(line) && /Enabled group/i.test(line));
  } catch { return false; }
})();
const SKIP_REASON = !HAS_PG17 ? 'PostgreSQL 17 local binaries are unavailable.' : IS_ADMINISTRATOR ? 'Run under a standard non-admin Windows identity.' : false;

test('disposable PostgreSQL 17 rehearsal: withdrawal approval full-admin identity hardening', { skip: SKIP_REASON }, async () => {
  const clusterDir = mkdtempSync(join(tmpdir(), 'wayones-withdraw-approval-pg17-'));
  const port = 58600 + (process.pid % 300);
  const host = '127.0.0.1';
  let proc = null;
  let startupError = '';
  const pool = new pg.Pool({ host, port, user: 'postgres', database: 'postgres' });
  try {
    execFileSync(pg17Binary("initdb"), ['-D', clusterDir, '-U', 'postgres', '-A', 'trust', '--encoding=UTF8', '--locale=C'], { stdio: 'ignore' });
    proc = spawn(pg17Binary("postgres"), ['-D', clusterDir, '-p', String(port), '-h', host, ...(process.platform === 'win32' ? [] : ['-k', clusterDir])], { stdio: ['ignore', 'ignore', 'pipe'] });
    proc.stderr?.setEncoding('utf8');
    proc.stderr?.on('data', chunk => { startupError += chunk; });
    let ready = false;
    for (let i = 0; i < 40; i += 1) {
      if (proc.exitCode !== null) break;
      try { execFileSync(pg17Binary("pg_isready"), ['-h', host, '-p', String(port), '-U', 'postgres'], { stdio: 'ignore' }); ready = true; break; }
      catch { await new Promise(resolve => setTimeout(resolve, 250)); }
    }
    assert.ok(ready, 'Disposable PostgreSQL did not start: ' + startupError);
    await pool.query('CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN;');
    await pool.query('CREATE TABLE public.support_admin_grants(user_id uuid PRIMARY KEY,is_enabled boolean NOT NULL DEFAULT false);');
    await pool.query('CREATE TABLE public.withdrawals(id uuid PRIMARY KEY,status text NOT NULL);');
    await pool.query("CREATE FUNCTION public.is_active_admin_identity(uuid) RETURNS boolean LANGUAGE sql IMMUTABLE AS 'SELECT true';");
    await pool.query("CREATE FUNCTION public.is_active_full_admin_actor(uuid) RETURNS boolean LANGUAGE sql IMMUTABLE AS 'SELECT true';");
    await pool.query("CREATE FUNCTION public.acquire_support_admin_actor_lock(uuid) RETURNS void LANGUAGE sql AS 'SELECT';");
    await pool.query(`
      CREATE FUNCTION public.approve_withdrawal(p_withdrawal_id uuid,p_admin_id uuid)
      RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
      DECLARE v_status text;
      BEGIN
        -- WAYONES_WITHDRAWAL_ADMIN_PAIR_IDENTITY_TOTALS_V1
        SELECT w.status INTO v_status FROM public.withdrawals w WHERE w.id = p_withdrawal_id FOR UPDATE;
        IF NOT public.is_active_admin_identity(p_admin_id) THEN
          RAISE EXCEPTION 'ADMIN_APPROVED_WITHDRAWAL requires administrator';
        END IF;
        RETURN true;
      END;
      $function$;
    `);
    await pool.query('ALTER FUNCTION public.approve_withdrawal(uuid,uuid) OWNER TO postgres;');
    await pool.query('REVOKE ALL ON FUNCTION public.approve_withdrawal(uuid,uuid) FROM PUBLIC,anon,authenticated; GRANT EXECUTE ON FUNCTION public.approve_withdrawal(uuid,uuid) TO service_role;');
    await pool.query(readFileSync(MIGRATION, 'utf8'));
    const result = await pool.query(`
      SELECT pg_get_userbyid(p.proowner) owner,p.prosecdef,p.proconfig,
        has_function_privilege('service_role',p.oid,'EXECUTE') service_execute,
        has_function_privilege('anon',p.oid,'EXECUTE') anon_execute,
        has_function_privilege('authenticated',p.oid,'EXECUTE') authenticated_execute,
        pg_get_functiondef(p.oid) definition
      FROM pg_proc p WHERE p.oid='public.approve_withdrawal(uuid,uuid)'::regprocedure
    `);
    assert.equal(result.rows.length, 1);
    const row = result.rows[0];
    assert.equal(row.owner, 'postgres');
    assert.equal(row.prosecdef, true);
    assert.deepEqual(row.proconfig, ['search_path=""']);
    assert.equal(row.service_execute, true);
    assert.equal(row.anon_execute, false);
    assert.equal(row.authenticated_execute, false);
    assert.match(row.definition, /is_active_full_admin_actor\\(p_admin_id\\)/);
    assert.match(row.definition, /support_admin_grants/);
    assert.match(row.definition, /acquire_support_admin_actor_lock\\(p_admin_id\\)/);
    assert.doesNotMatch(row.definition, /IF NOT public\\.is_active_admin_identity\\(p_admin_id\\) THEN/);
  } finally {
    await pool.end().catch(() => {});
    if (proc && !proc.killed) { proc.kill('SIGTERM'); await new Promise(resolve => setTimeout(resolve, 500)); }
    rmSync(clusterDir, { recursive: true, force: true });
  }
});
