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

test('disposable PG17 trade RPC patch denies closed/missing kill switch and preserves the existing caller ACL', { skip: SKIP_REASON }, async () => {
  const clusterDir = mkdtempSync(join(tmpdir(), 'wayones-trade-global-kill-pg17-'));
  const port = 59800 + (process.pid % 150);
  const host = '127.0.0.1';
  let pgProc = null;
  let startupError = '';
  const pool = new pg.Pool({ host, port, user: 'postgres', database: 'postgres' });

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
    assert.ok(ready, 'Disposable PG17 did not start: ' + startupError);

    await pool.query([
      'CREATE ROLE anon NOLOGIN;',
      'CREATE ROLE authenticated NOLOGIN;',
      'CREATE ROLE service_role NOLOGIN;',
      'GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;',
      'CREATE TABLE public.platform_settings (id integer PRIMARY KEY, global_kill_switch_active boolean);',
      'INSERT INTO public.platform_settings(id, global_kill_switch_active) VALUES (1, TRUE);',
      `CREATE OR REPLACE FUNCTION public.initiate_trade_with_escrow(
        p_ad_id text, p_crypto_amount numeric, p_fiat_amount numeric, p_fiat_currency text,
        p_price numeric, p_payment_method text, p_trade_ref text DEFAULT NULL,
        p_idempotency_key text DEFAULT NULL, p_caller_id uuid DEFAULT NULL
      ) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
      DECLARE v_emergency_mode boolean := FALSE; v_prevent_new_trades boolean := FALSE;
      BEGIN
        IF v_emergency_mode THEN
          RAISE EXCEPTION 'existing emergency mode';
        END IF;
        IF v_prevent_new_trades THEN
          RAISE EXCEPTION 'existing prevent_new_trades';
        END IF;
        RETURN jsonb_build_object('success', TRUE);
      END;
      $fn$;`,
      `ALTER FUNCTION public.initiate_trade_with_escrow(text,numeric,numeric,text,numeric,text,text,text,uuid) OWNER TO postgres;`,
      `REVOKE ALL ON FUNCTION public.initiate_trade_with_escrow(text,numeric,numeric,text,numeric,text,text,text,uuid) FROM PUBLIC, anon;`,
      `GRANT EXECUTE ON FUNCTION public.initiate_trade_with_escrow(text,numeric,numeric,text,numeric,text,text,text,uuid) TO authenticated, service_role;`,
    ].join('\n'));

    const migration = readFileSync(
      'supabase/migrations/20261220260000_enforce_trade_creation_global_kill_switch.sql',
      'utf8',
    );
    await pool.query(migration);

    const signature = 'public.initiate_trade_with_escrow(text,numeric,numeric,text,numeric,text,text,text,uuid)';
    const security = await pool.query(
      `SELECT pg_get_userbyid(p.proowner) AS owner, p.prosecdef, p.proconfig,
        has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth_exec,
        has_function_privilege('service_role', p.oid, 'EXECUTE') AS service_exec,
        has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_exec
       FROM pg_proc p WHERE p.oid = $1::regprocedure`,
      [signature],
    );
    assert.deepEqual(security.rows[0], {
      owner: 'postgres',
      prosecdef: true,
      proconfig: ['search_path=""'],
      auth_exec: true,
      service_exec: true,
      anon_exec: false,
    });

    const client = await pool.connect();
    try {
      await client.query("SELECT set_config('request.jwt.claim.role','authenticated',false)");
      await client.query('SET ROLE authenticated');

      await assert.rejects(
        client.query("SELECT public.initiate_trade_with_escrow('ad',1,1,'USD',1,'bank')"),
        /PLATFORM_GLOBAL_KILL_SWITCH_ACTIVE/,
      );

      await pool.query('UPDATE public.platform_settings SET global_kill_switch_active=FALSE WHERE id=1');
      const open = await client.query("SELECT public.initiate_trade_with_escrow('ad',1,1,'USD',1,'bank') AS result");
      assert.equal(open.rows[0].result.success, true);

      await pool.query('UPDATE public.platform_settings SET global_kill_switch_active=NULL WHERE id=1');
      await assert.rejects(
        client.query("SELECT public.initiate_trade_with_escrow('ad',1,1,'USD',1,'bank')"),
        /PLATFORM_GLOBAL_KILL_SWITCH_ACTIVE/,
      );

      await pool.query('DELETE FROM public.platform_settings WHERE id=1');
      await assert.rejects(
        client.query("SELECT public.initiate_trade_with_escrow('ad',1,1,'USD',1,'bank')"),
        /PLATFORM_GLOBAL_KILL_SWITCH_ACTIVE/,
      );
    } finally {
      await client.query('RESET ROLE').catch(() => undefined);
      client.release();
    }
  } finally {
    await pool.end().catch(() => undefined);
    // Stop the PostgreSQL cluster through pg_ctl so Windows child backends
    // release every data-directory handle before recursive cleanup.
    try {
      execFileSync(pg17Binary("pg_ctl"), ["-D", clusterDir, "-m", "immediate", "-w", "stop"], { stdio: "ignore", timeout: 10000 });
    } catch {}
    if (pgProc && pgProc.exitCode === null && pgProc.signalCode === null) {
      pgProc.kill("SIGTERM");
      await new Promise(resolve => {
        if (pgProc.exitCode !== null || pgProc.signalCode !== null) return resolve();
        const timer = setTimeout(resolve, 5000);
        pgProc.once("exit", () => { clearTimeout(timer); resolve(); });
      });
    }
    rmSync(clusterDir, { recursive: true, force: true });
  }
});
