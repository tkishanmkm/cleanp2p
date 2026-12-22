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
const SKIP_REASON = !HAS_PG17 ? 'PostgreSQL 17 local binaries are unavailable.' : IS_ADMINISTRATOR ? 'Run under a standard non-admin Windows identity.' : false;
const MIGRATION = 'supabase/migrations/20261219214000_harden_admin_balance_adjustment_full_admin.sql';

test('disposable PostgreSQL 17 rehearsal: admin balance adjustment accepts only active full admins without support grants', { skip: SKIP_REASON }, async () => {
  const clusterDir = mkdtempSync(join(tmpdir(), 'wayones-admin-balance-identity-pg17-'));
  const port = 59600 + (process.pid % 300);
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
      'CREATE ROLE service_role NOLOGIN;',
      'CREATE ROLE anon NOLOGIN;',
      'CREATE ROLE authenticated NOLOGIN;',
      'CREATE SCHEMA auth;',
      "CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE SET search_path='' AS $fn$ SELECT nullif(current_setting('request.jwt.claim.role', true), '') $fn$;",
      "CREATE TABLE auth.users (id uuid PRIMARY KEY, email text, raw_app_meta_data jsonb NOT NULL DEFAULT '{}'::jsonb);",
      'CREATE TABLE public.profiles (id uuid PRIMARY KEY, is_banned boolean, is_suspended boolean, is_on_hold boolean, status text, role text, is_admin boolean, is_admin_account boolean);',
      'CREATE TABLE public.app_admins (user_id uuid PRIMARY KEY);',
      'CREATE TABLE public.support_admin_grants (user_id uuid PRIMARY KEY, is_enabled boolean NOT NULL);',
      'CREATE TABLE public.test_full_admin_actors (user_id uuid PRIMARY KEY);',
      "CREATE OR REPLACE FUNCTION public.is_active_full_admin_actor(p_user_id uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $fn$ SELECT EXISTS (SELECT 1 FROM public.test_full_admin_actors a WHERE a.user_id=p_user_id) $fn$;",
      "CREATE OR REPLACE FUNCTION public.acquire_support_admin_actor_lock(p_actor_id uuid) RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $fn$ BEGIN IF p_actor_id IS NULL THEN RAISE EXCEPTION 'actor required'; END IF; PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_actor_id::text,20261201)); END $fn$;"
    ].join('\n'));

    const stubFunction = [
      'CREATE OR REPLACE FUNCTION public.admin_adjust_wallet_asset_balance(',
      '  p_admin_id uuid, p_target_user_id uuid, p_asset_symbol text, p_action text,',
      '  p_amount numeric, p_reason text, p_idempotency_key text',
      ') RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = \'\' AS $function$',
      'DECLARE',
      '  v_is_admin boolean := false;',
      'BEGIN',
      '  IF auth.role() IS DISTINCT FROM \'service_role\'',
      '     AND current_setting(\'role\', true) IS DISTINCT FROM \'service_role\' THEN',
      '    RAISE EXCEPTION \'Service role required for wallet balance adjustment\' USING ERRCODE=\'42501\';',
      '  END IF;',
      '  IF p_admin_id IS NULL OR p_target_user_id IS NULL THEN',
      '    RAISE EXCEPTION \'Administrator and target user identifiers are required\' USING ERRCODE=\'22023\';',
      '  END IF;',
      '  SELECT EXISTS (',
      '    SELECT 1',
      '    FROM auth.users u',
      '    LEFT JOIN public.profiles p ON p.id = u.id',
      '    WHERE u.id = p_admin_id',
      '      AND coalesce(p.is_banned, false) = false',
      '      AND coalesce(p.is_suspended, false) = false',
      '      AND coalesce(p.is_on_hold, false) = false',
      '      AND lower(coalesce(p.status::text, \'\')) NOT IN (\'banned\', \'suspended\')',
      '      AND (',
      '        lower(coalesce(p.role::text, \'\')) = \'admin\'',
      '        OR coalesce(p.is_admin, false) = true',
      '        OR coalesce(p.is_admin_account, false) = true',
      '        OR lower(coalesce(u.raw_app_meta_data->>\'role\', \'\')) = \'admin\'',
      '        OR lower(coalesce(u.raw_app_meta_data->>\'is_admin\', \'false\')) = \'true\'',
      '        OR EXISTS (',
      '          SELECT 1 FROM public.app_admins a WHERE a.user_id = p_admin_id',
      '        )',
      '      )',
      '  ) INTO v_is_admin;',
      '  IF NOT v_is_admin THEN',
      '    RAISE EXCEPTION \'A provisioned, active administrator is required\' USING ERRCODE=\'42501\';',
      '  END IF;',
      '  RETURN pg_catalog.jsonb_build_object(\'authorized\',v_is_admin);',
      'END;',
      '$function$;'
    ].join('\n');
    await pool.query(stubFunction);
    await pool.query('ALTER FUNCTION public.is_active_full_admin_actor(uuid) OWNER TO postgres;');
    await pool.query('REVOKE ALL ON FUNCTION public.is_active_full_admin_actor(uuid) FROM PUBLIC,anon,authenticated,service_role;');
    await pool.query('ALTER FUNCTION public.acquire_support_admin_actor_lock(uuid) OWNER TO postgres;');
    await pool.query('REVOKE ALL ON FUNCTION public.acquire_support_admin_actor_lock(uuid) FROM PUBLIC,anon,authenticated,service_role;');
    await pool.query('ALTER FUNCTION public.admin_adjust_wallet_asset_balance(uuid,uuid,text,text,numeric,text,text) OWNER TO postgres;');
    await pool.query('REVOKE ALL ON FUNCTION public.admin_adjust_wallet_asset_balance(uuid,uuid,text,text,numeric,text,text) FROM PUBLIC,anon,authenticated,service_role;');
    await pool.query('GRANT EXECUTE ON FUNCTION public.admin_adjust_wallet_asset_balance(uuid,uuid,text,text,numeric,text,text) TO service_role;');
    await pool.query("INSERT INTO public.test_full_admin_actors(user_id) VALUES ('00000000-0000-0000-0000-000000000001'),('00000000-0000-0000-0000-000000000002');");
    await pool.query("INSERT INTO public.support_admin_grants(user_id,is_enabled) VALUES ('00000000-0000-0000-0000-000000000002',true);");

    await pool.query('BEGIN');
    await pool.query(readFileSync(MIGRATION, 'utf8'));
    await pool.query('COMMIT');

    const finalState = await pool.query(
      "SELECT pg_get_userbyid(p.proowner) AS owner,p.prosecdef,p.proconfig,has_function_privilege('anon',p.oid,'EXECUTE') AS anon_exec,has_function_privilege('authenticated',p.oid,'EXECUTE') AS auth_exec,has_function_privilege('service_role',p.oid,'EXECUTE') AS service_exec,pg_get_functiondef(p.oid) AS definition FROM pg_proc p WHERE p.oid='public.admin_adjust_wallet_asset_balance(uuid,uuid,text,text,numeric,text,text)'::regprocedure",
    );
    assert.equal(finalState.rows[0].owner, 'postgres');
    assert.equal(finalState.rows[0].prosecdef, true);
    assert.deepEqual(finalState.rows[0].proconfig, ['search_path=""']);
    assert.equal(finalState.rows[0].anon_exec, false);
    assert.equal(finalState.rows[0].auth_exec, false);
    assert.equal(finalState.rows[0].service_exec, true);
    assert.match(finalState.rows[0].definition, /is_active_full_admin_actor\(p_admin_id\)/);
    assert.match(finalState.rows[0].definition, /support_admin_grants AS support_grant/);

    async function callAsServiceRole(actorId) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query('SET LOCAL ROLE service_role');
        await client.query("SELECT set_config('request.jwt.claim.role','service_role',true)");
        const result = await client.query(
          'SELECT public.admin_adjust_wallet_asset_balance($1,$2,$3,$4,$5,$6,$7) AS result',
          [actorId,'00000000-0000-0000-0000-000000000099','USDT','add',1,'test adjustment','admin_balance_adjust:00000000-0000-0000-0000-000000000099'],
        );
        await client.query('ROLLBACK');
        return result.rows[0].result;
      } finally {
        client.release();
      }
    }
    async function assertDenied(actorId) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query('SET LOCAL ROLE service_role');
        await client.query("SELECT set_config('request.jwt.claim.role','service_role',true)");
        await assert.rejects(
          client.query(
            'SELECT public.admin_adjust_wallet_asset_balance($1,$2,$3,$4,$5,$6,$7)',
            [actorId,'00000000-0000-0000-0000-000000000099','USDT','add',1,'test adjustment','admin_balance_adjust:00000000-0000-0000-0000-000000000099'],
          ),
          error => error.code === '42501',
        );
        await client.query('ROLLBACK');
      } finally {
        client.release();
      }
    }

    assert.deepEqual(await callAsServiceRole('00000000-0000-0000-0000-000000000001'), { authorized: true });
    await assertDenied('00000000-0000-0000-0000-000000000002');
    await assertDenied('00000000-0000-0000-0000-000000000003');
    console.log('PASS: full admin allowed; Support Admin grant and restricted/non-admin identities denied; owner/ACL/search_path preserved.');
  } finally {
    await pool.end().catch(() => {});
    if (pgProc && !pgProc.killed) {
      pgProc.kill('SIGTERM');
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    rmSync(clusterDir, { recursive: true, force: true });
  }
});
