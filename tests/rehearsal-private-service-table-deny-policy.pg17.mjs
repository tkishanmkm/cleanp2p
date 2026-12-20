import { PG17_BIN_DIR, pg17Binary } from "./pg17-runtime.mjs";
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';

const PG_BIN = PG17_BIN_DIR;
const HAS_PG17 = existsSync(pg17Binary("initdb")) && existsSync(pg17Binary("pg_isready"));
const IS_ADMINISTRATOR = process.platform === 'win32' && (() => {
  try {
    const groups = execFileSync('whoami.exe', ['/groups', '/fo', 'csv'], { encoding: 'utf8', stdio: ['ignore','pipe','ignore'], windowsHide: true });
    return groups.split(/\r?\n/).some((line) => /S-1-5-32-544/i.test(line) && !/deny only/i.test(line) && /Enabled group/i.test(line));
  } catch { return false; }
})();
const SKIP_REASON = !HAS_PG17 ? 'PostgreSQL 17 local binaries are unavailable.' : IS_ADMINISTRATOR ? 'Run this disposable PostgreSQL rehearsal under a standard non-admin Windows identity.' : false;

const TABLES = [
  'ad_inventory_allocations','ad_inventory_events','ad_inventory_reservations',
  'ad_offline_open_attempts','admin_audit_logs','confirmed_sweep_finality_incidents',
  'confirmed_sweep_finality_monitor','deposit_chain_integrity_events',
  'financial_idempotency_keys','gas_funding_operations','hot_wallet_nonces',
  'kyc_webhook_events','p2p_orders','support_admin_activity',
  'support_admin_dispute_recommendations','support_admin_emergency_sessions',
  'support_admin_grants','support_admin_kyc_retry_grants',
  'sweep_operation_audit_events','sweep_operations','trade_system_events',
  'user_feedbacks','utxo_sweep_conflict_proofs','utxo_sweep_finality_proofs',
];
const SERVICE_READ_TABLES = [
  'ad_offline_open_attempts','admin_audit_logs','financial_idempotency_keys',
  'gas_funding_operations','p2p_orders','support_admin_activity',
  'support_admin_dispute_recommendations','support_admin_emergency_sessions',
  'support_admin_grants','support_admin_kyc_retry_grants','sweep_operations',
  'trade_system_events','user_feedbacks',
];

test('disposable PostgreSQL 17 rehearsal: explicit deny-all policies for private service tables', { skip: SKIP_REASON }, async () => {
  const clusterDir = mkdtempSync(join(tmpdir(), 'wayones-private-rls-pg17-'));
  const port = 56000 + (process.pid % 800);
  const host = '127.0.0.1';
  let pgProc = null;
  let startupError = '';
  const pool = new pg.Pool({ host, port, user: 'postgres', database: 'postgres' });

  try {
    execFileSync(pg17Binary("initdb"), ['-D',clusterDir,'-U','postgres','-A','trust','--encoding=UTF8','--locale=C'], { stdio: 'ignore' });
    pgProc = spawn(pg17Binary("postgres"), ['-D',clusterDir,'-p',String(port),'-h',host, ...(process.platform === 'win32' ? [] : ['-k', clusterDir])], { stdio:['ignore','ignore','pipe'] });
    pgProc.stderr?.setEncoding('utf8');
    pgProc.stderr?.on('data', chunk => { startupError += chunk; });

    let ready = false;
    for (let attempt=0; attempt<40; attempt+=1) {
      if (pgProc.exitCode !== null) break;
      try {
        execFileSync(pg17Binary("pg_isready"),['-h',host,'-p',String(port),'-U','postgres'],{stdio:'ignore'});
        ready = true; break;
      } catch { await new Promise(resolve => setTimeout(resolve,250)); }
    }
    assert.ok(ready,'Disposable PostgreSQL did not start: '+startupError);

    await pool.query("DO $$ BEGIN IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon NOLOGIN; END IF; IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF; IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role NOLOGIN BYPASSRLS; END IF; END $$; ALTER ROLE anon NOBYPASSRLS; ALTER ROLE authenticated NOBYPASSRLS; ALTER ROLE service_role BYPASSRLS; CREATE SCHEMA IF NOT EXISTS public; GRANT USAGE ON SCHEMA public TO PUBLIC;");

    for (const table of TABLES) {
      await pool.query("CREATE TABLE public."+table+" (id integer PRIMARY KEY, value text NOT NULL DEFAULT 'fixture');");
      await pool.query("ALTER TABLE public."+table+" ENABLE ROW LEVEL SECURITY;");
    }

    await pool.query('REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC, anon, authenticated, service_role;');
    for (const table of SERVICE_READ_TABLES) {
      await pool.query("GRANT SELECT, INSERT, UPDATE, DELETE ON public."+table+" TO service_role;");
    }
    await pool.query("INSERT INTO public.ad_offline_open_attempts(id,value) VALUES (1,'service-visible'); INSERT INTO public.user_feedbacks(id,value) VALUES (1,'public-role-must-not-see');");

    const migration = readFileSync('supabase/migrations/20261215070417_explicit_deny_policies_for_private_service_tables.sql','utf8');
    await pool.query(migration);
    await pool.query('GRANT SELECT, INSERT ON public.user_feedbacks TO anon, authenticated;');

    const stateSql = [
      'SELECT c.relname,c.relrowsecurity,c.relforcerowsecurity,pg_get_userbyid(c.relowner) AS owner,',
      'count(p.oid)::integer AS policy_count,min(p.polname) AS policy_name,',
      'bool_and(p.polpermissive=false) AS restrictive',
      'FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace LEFT JOIN pg_policy p ON p.polrelid=c.oid',
      "WHERE n.nspname='public' AND c.relname=ANY($1::text[])",
      'GROUP BY c.oid,c.relname,c.relrowsecurity,c.relforcerowsecurity,c.relowner ORDER BY c.relname'
    ].join(' ');
    const state = await pool.query(stateSql,[TABLES]);

    assert.equal(state.rows.length,24);
    for (const row of state.rows) {
      assert.equal(row.relrowsecurity,true,row.relname+': RLS remains enabled');
      assert.equal(row.relforcerowsecurity,false,row.relname+': FORCE RLS remains off');
      assert.equal(row.owner,'postgres',row.relname+': postgres owner preserved');
      assert.equal(row.policy_count,1,row.relname+': exactly one policy');
      assert.equal(row.policy_name,'deny_all_'+row.relname);
      assert.equal(row.restrictive,true);
    }

    const svc = await pool.connect();
    try {
      await svc.query('BEGIN; SET LOCAL ROLE service_role;');
      const serviceRead = await svc.query('SELECT value FROM public.ad_offline_open_attempts WHERE id=1');
      assert.equal(serviceRead.rows[0].value,'service-visible','BYPASSRLS service_role retains its explicit table grant');
      await assert.rejects(svc.query('SELECT * FROM public.confirmed_sweep_finality_incidents'),/permission denied/i);
      await svc.query('ROLLBACK');
    } finally { svc.release(); }

    for (const role of ['anon','authenticated']) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN; SET LOCAL ROLE '+role+';');
        const selected = await client.query('SELECT * FROM public.user_feedbacks WHERE id=1');
        assert.equal(selected.rows.length,0,role+' cannot read rows under restrictive deny-all policy');
        await assert.rejects(client.query("INSERT INTO public.user_feedbacks(id,value) VALUES (2,'blocked')"),/row-level security policy/i);
        await client.query('ROLLBACK');
      } finally { client.release(); }
    }

    const roleState = await pool.query("SELECT rolname,rolbypassrls FROM pg_roles WHERE rolname IN ('anon','authenticated','service_role','postgres') ORDER BY rolname");
    const byName = Object.fromEntries(roleState.rows.map(row=>[row.rolname,row.rolbypassrls]));
    assert.equal(byName.anon,false);
    assert.equal(byName.authenticated,false);
    assert.equal(byName.service_role,true);
    assert.equal(byName.postgres,true);
  } finally {
    await pool.end().catch(()=>{});
    if (pgProc && !pgProc.killed) {
      pgProc.kill('SIGTERM');
      await new Promise(resolve=>setTimeout(resolve,500));
    }
    rmSync(clusterDir,{recursive:true,force:true});
  }
});
