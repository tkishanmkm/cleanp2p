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
const MAIN_SNAPSHOT = 'docs/production/authenticated-security-definer-function-bodies-20261215.json';
const HELPER_SNAPSHOT = 'docs/production/active-admin-identity-helper-20261215.json';
const MIGRATION = 'supabase/migrations/20261215080607_harden_trade_admin_identity_and_account_hold.sql';
const MAIN_SIGNATURE = 'public.initiate_trade_with_escrow(text,numeric,numeric,text,numeric,text,text,text,uuid)';

test('disposable PostgreSQL 17 rehearsal: canonical admin gate and held-account trade guards', { skip: SKIP_REASON }, async () => {
  const mainSnapshot = JSON.parse(readFileSync(MAIN_SNAPSHOT, 'utf8'));
  const helperSnapshot = JSON.parse(readFileSync(HELPER_SNAPSHOT, 'utf8'));
  const main = mainSnapshot.functions.find(f => f.requested_signature === MAIN_SIGNATURE);
  assert.ok(main);
  assert.equal(main.definition.length > 10000, true);
  assert.equal(helperSnapshot.signature, 'public.is_active_admin_identity(uuid)');

  const clusterDir = mkdtempSync(join(tmpdir(), 'wayones-trade-auth-pg17-'));
  const port = 59000 + (process.pid % 500);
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
      } catch { await new Promise(resolve => setTimeout(resolve, 250)); }
    }
    assert.ok(ready, 'Disposable PostgreSQL did not start: ' + startupError);

    await pool.query([
      'CREATE ROLE anon NOLOGIN;',
      'CREATE ROLE authenticated NOLOGIN;',
      'CREATE ROLE service_role NOLOGIN;',
      'CREATE SCHEMA auth;',
      "CREATE TABLE auth.users (id uuid PRIMARY KEY, raw_app_meta_data jsonb NOT NULL DEFAULT '{}'::jsonb);",
      "CREATE TABLE public.profiles (id uuid PRIMARY KEY, role text, is_admin boolean DEFAULT false, is_admin_account boolean DEFAULT false, is_banned boolean DEFAULT false, is_suspended boolean DEFAULT false, is_restricted boolean DEFAULT false, is_on_hold boolean DEFAULT false, is_emergency_frozen boolean DEFAULT false, is_minor_restricted boolean DEFAULT false, status text NOT NULL DEFAULT 'active', account_status text DEFAULT 'active');",
      'CREATE TABLE public.app_admins (user_id uuid PRIMARY KEY);',
      'CREATE TABLE public.ads (id uuid PRIMARY KEY);',
      "CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $fn$ SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid $fn$;",
      "CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $fn$ SELECT NULLIF(current_setting('request.jwt.claim.role', true), '') $fn$;"
    ].join('\n'));

    await pool.query(helperSnapshot.definition);
    await pool.query('REVOKE ALL ON FUNCTION public.is_active_admin_identity(uuid) FROM PUBLIC,anon,authenticated,service_role;');
    await pool.query(main.definition);
    await pool.query('REVOKE ALL ON FUNCTION public.initiate_trade_with_escrow(text,numeric,numeric,text,numeric,text,text,text,uuid) FROM PUBLIC,anon,authenticated,service_role;');
    await pool.query('GRANT EXECUTE ON FUNCTION public.initiate_trade_with_escrow(text,numeric,numeric,text,numeric,text,text,text,uuid) TO authenticated;');
    await pool.query('GRANT EXECUTE ON FUNCTION public.initiate_trade_with_escrow(text,numeric,numeric,text,numeric,text,text,text,uuid) TO service_role;');

    const before = await pool.query([
      'SELECT md5(p.prosrc) AS source_md5,p.proacl::text AS acl,pg_get_userbyid(p.proowner) AS owner,',
      'p.prosecdef,p.proconfig,',
      "has_function_privilege('anon',p.oid,'EXECUTE') AS anon_execute,",
      "has_function_privilege('authenticated',p.oid,'EXECUTE') AS auth_execute,",
      "has_function_privilege('service_role',p.oid,'EXECUTE') AS service_execute,",
      "EXISTS(SELECT 1 FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE a.grantee=0 AND a.privilege_type='EXECUTE') AS public_execute",
      'FROM pg_proc p WHERE p.oid=to_regprocedure($1)'
    ].join(' '), [MAIN_SIGNATURE]);
    const prior = before.rows[0];
    assert.equal(prior.source_md5, '4932a86e9dc0c93d82c379f5a908ea60');
    assert.equal(prior.acl, '{postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}');
    assert.equal(prior.owner, 'postgres');
    assert.equal(prior.prosecdef, true);
    assert.deepEqual(prior.proconfig, ['search_path=""']);
    assert.equal(prior.anon_execute, false);
    assert.equal(prior.auth_execute, true);
    assert.equal(prior.service_execute, true);
    assert.equal(prior.public_execute, false);

    await pool.query(readFileSync(MIGRATION, 'utf8'));

    const after = await pool.query([
      'SELECT p.prosrc AS source,md5(p.prosrc) AS source_md5,p.proacl::text AS acl,',
      'pg_get_userbyid(p.proowner) AS owner,p.prosecdef,p.proconfig,',
      "has_function_privilege('anon',p.oid,'EXECUTE') AS anon_execute,",
      "has_function_privilege('authenticated',p.oid,'EXECUTE') AS auth_execute,",
      "has_function_privilege('service_role',p.oid,'EXECUTE') AS service_execute,",
      "EXISTS(SELECT 1 FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE a.grantee=0 AND a.privilege_type='EXECUTE') AS public_execute",
      'FROM pg_proc p WHERE p.oid=to_regprocedure($1)'
    ].join(' '), [MAIN_SIGNATURE]);
    const final = after.rows[0];
    const patched = final.source;
    assert.ok(patched.includes('v_is_caller_admin := public.is_active_admin_identity(v_effective_caller);'));
    assert.ok(patched.includes('WAYONES_ACTIVE_ADMIN_MAINTENANCE_BYPASS_V1'));
    assert.ok(patched.includes('WAYONES_TRADE_ACCOUNT_HOLD_GUARD_CALLER_V1'));
    assert.ok(patched.includes('WAYONES_TRADE_ACCOUNT_HOLD_GUARD_COUNTERPARTY_V1'));
    assert.equal((patched.match(/COALESCE\(p\.is_on_hold, FALSE\)/g) ?? []).length, 2);
    assert.equal((patched.match(/LOWER\(COALESCE\(p\.status::text, ''\)\) <> 'active'/g) ?? []).length, 2);
    assert.equal(patched.includes("role = 'admin' OR is_admin = TRUE OR is_admin_account = TRUE"), false);
    assert.equal(final.acl, prior.acl);
    assert.equal(final.owner, 'postgres');
    assert.equal(final.prosecdef, true);
    assert.deepEqual(final.proconfig, ['search_path=""']);
    assert.equal(final.anon_execute, false);
    assert.equal(final.auth_execute, true);
    assert.equal(final.service_execute, true);
    assert.equal(final.public_execute, false);
    assert.notEqual(final.source_md5, prior.source_md5);

    const ids = [
      '00000000-0000-0000-0000-000000000001',
      '00000000-0000-0000-0000-000000000002',
      '00000000-0000-0000-0000-000000000003',
      '00000000-0000-0000-0000-000000000004'
    ];
    await pool.query('INSERT INTO auth.users(id) VALUES ($1),($2),($3),($4);', ids);
    await pool.query([
      'INSERT INTO public.profiles(id,role,is_admin,is_on_hold,status,account_status) VALUES',
      "($1,'admin',false,false,'active','active'),",
      "($2,'admin',false,true,'active','active'),",
      "($3,'user',false,false,'active','active'),",
      "($4,'user',false,true,'active','active');"
    ].join(' '), ids);

    const adminChecks = await pool.query(
      'SELECT public.is_active_admin_identity($1) AS active_admin,public.is_active_admin_identity($2) AS held_admin',
      [ids[0], ids[1]]
    );
    assert.equal(adminChecks.rows[0].active_admin, true);
    assert.equal(adminChecks.rows[0].held_admin, false);

    const participantGuard = [
      'SELECT NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id=$1 AND (',
      'COALESCE(p.is_banned,FALSE) OR COALESCE(p.is_restricted,FALSE) OR COALESCE(p.is_suspended,FALSE)',
      'OR COALESCE(p.is_minor_restricted,FALSE) OR COALESCE(p.is_on_hold,FALSE)',
      "OR LOWER(COALESCE(p.status::text,'')) <> 'active' OR p.account_status IS NULL",
      "OR LOWER(BTRIM(p.account_status)) <> 'active')) AS trade_eligible"
    ].join(' ');
    const callerActive = await pool.query(participantGuard, [ids[2]]);
    const callerHeld = await pool.query(participantGuard, [ids[3]]);
    const counterpartyActive = await pool.query(participantGuard, [ids[2]]);
    const counterpartyHeld = await pool.query(participantGuard, [ids[3]]);
    assert.equal(callerActive.rows[0].trade_eligible, true);
    assert.equal(callerHeld.rows[0].trade_eligible, false);
    assert.equal(counterpartyActive.rows[0].trade_eligible, true);
    assert.equal(counterpartyHeld.rows[0].trade_eligible, false);
  } finally {
    await pool.end().catch(() => {});
    if (pgProc && !pgProc.killed) {
      pgProc.kill('SIGTERM');
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    rmSync(clusterDir, { recursive: true, force: true });
  }
});
