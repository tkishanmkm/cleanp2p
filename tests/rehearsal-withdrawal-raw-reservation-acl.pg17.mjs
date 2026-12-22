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
    return groups.split(/\\r?\\n/).some((line) => /S-1-5-32-544/i.test(line) && !/deny only/i.test(line) && /Enabled group/i.test(line));
  } catch { return false; }
})();
const SKIP_REASON = !HAS_PG17 ? 'PostgreSQL 17 local binaries are unavailable.' : IS_ADMINISTRATOR ? 'Run under a standard non-admin Windows identity.' : false;
const MIGRATION_PATH = 'supabase/migrations/20261219135042_restrict_raw_withdrawal_reservation_rpc.sql';
const RAW = 'public.request_withdrawal(uuid,text,text,numeric,numeric,text,numeric)';
const WRAPPER = 'public.request_withdrawal_idempotent(uuid,text,text,numeric,numeric,text,numeric,text)';

async function canExecute(pool, role, signature) {
  const result = await pool.query("SELECT has_function_privilege($1, $2::regprocedure, 'EXECUTE') AS allowed", [role, signature]);
  return result.rows[0].allowed;
}

test('disposable PostgreSQL 17 proves raw RPC denial and idempotent-wrapper internal execution', { skip: SKIP_REASON }, async () => {
  const clusterDir = mkdtempSync(join(tmpdir(), 'wayones-withdrawal-raw-acl-pg17-'));
  const port = 62000 + (process.pid % 900);
  const host = '127.0.0.1';
  let pgProc = null;
  let startupError = '';
  const pool = new pg.Pool({ host, port, user: 'postgres', database: 'postgres', max: 4 });
  try {
    execFileSync(pg17Binary("initdb"), ['-D', clusterDir, '-U', 'postgres', '-A', 'trust', '--encoding=UTF8', '--locale=C'], { stdio: 'ignore' });
    pgProc = spawn(pg17Binary("postgres"), ['-D', clusterDir, '-p', String(port), '-h', host, ...(process.platform === 'win32' ? [] : ['-k', clusterDir])], { stdio: ['ignore', 'ignore', 'pipe'] });
    pgProc.stderr?.setEncoding('utf8');
    pgProc.stderr?.on('data', (chunk) => { startupError += chunk; });
    let ready = false;
    for (let attempt=0; attempt<40; attempt+=1) {
      if (pgProc.exitCode !== null) break;
      try { execFileSync(pg17Binary("pg_isready"), ['-h',host,'-p',String(port),'-U','postgres'], {stdio:'ignore'}); ready=true; break; }
      catch { await new Promise(resolve=>setTimeout(resolve,250)); }
    }
    assert.ok(ready, 'Disposable PostgreSQL 17 failed to start: '+startupError);

    const setup = [
      'CREATE ROLE anon NOLOGIN;',
      'CREATE ROLE authenticated NOLOGIN;',
      'CREATE ROLE service_role NOLOGIN;',
      'CREATE SCHEMA auth;',
      "CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $fn$ SELECT NULLIF(current_setting('request.jwt.claim.role', true), '') $fn$;",
      'CREATE FUNCTION '+RAW+" RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$ BEGIN IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'Service role required' USING ERRCODE='42501'; END IF; RETURN pg_catalog.jsonb_build_object('success',true,'withdrawal_id','00000000-0000-4000-8000-000000000099'::uuid); END $fn$;",
      'CREATE FUNCTION '+WRAPPER+" RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$ DECLARE v_result jsonb; BEGIN IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'Service role required' USING ERRCODE='42501'; END IF; v_result := public.request_withdrawal($1,$2,$3,$4,$5,$6,$7); RETURN v_result; END $fn$;",
      "CREATE FUNCTION public.get_wallet_custody_runtime_readiness() RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$ BEGIN RETURN pg_catalog.jsonb_build_object('request_rpc_present', pg_catalog.to_regprocedure('"+RAW+"') IS NOT NULL); END $fn$;",
      'REVOKE ALL ON FUNCTION '+RAW+' FROM PUBLIC;',
      'REVOKE ALL ON FUNCTION '+WRAPPER+' FROM PUBLIC;',
      'GRANT EXECUTE ON FUNCTION '+RAW+' TO service_role;',
      'GRANT EXECUTE ON FUNCTION '+WRAPPER+' TO service_role;',
    ].join('\n');
    await pool.query(setup);

    await pool.query("CREATE FUNCTION public.unreviewed_withdrawal_caller() RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$ BEGIN RETURN public.request_withdrawal(NULL,NULL,NULL,NULL,NULL,NULL,NULL); END $fn$;");
    const migrationSql=readFileSync(MIGRATION_PATH,'utf8');
    let preflightError='';
    try { await pool.query(migrationSql); }
    catch(error) { preflightError=error instanceof Error ? error.message : String(error); await pool.query('ROLLBACK').catch(()=>{}); }
    assert.match(preflightError,/WITHDRAWAL_RAW_RPC_ACL_PREFLIGHT_UNREVIEWED_DATABASE_CALLERS/);
    assert.equal(await canExecute(pool,'service_role',RAW),true,'preflight failure must not alter grants');
    await pool.query('DROP FUNCTION public.unreviewed_withdrawal_caller()');

    await pool.query(migrationSql);
    await pool.query(migrationSql);
    assert.equal(await canExecute(pool,'anon',RAW),false);
    assert.equal(await canExecute(pool,'authenticated',RAW),false);
    assert.equal(await canExecute(pool,'service_role',RAW),false);
    assert.equal(await canExecute(pool,'postgres',RAW),true);
    assert.equal(await canExecute(pool,'service_role',WRAPPER),true);
    assert.equal(await canExecute(pool,'anon',WRAPPER),false);
    assert.equal(await canExecute(pool,'authenticated',WRAPPER),false);

    const client=await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SET LOCAL ROLE service_role');
      await client.query("SELECT pg_catalog.set_config('request.jwt.claim.role','service_role',true)");
      await client.query('SAVEPOINT direct_raw_call');
      await assert.rejects(
        ()=>client.query("SELECT public.request_withdrawal('00000000-0000-4000-8000-000000000001','TRC20','TDEST',10,1,'USDT',10)"),
        error=>error?.code==='42501',
      );
      await client.query('ROLLBACK TO SAVEPOINT direct_raw_call');
      const result=await client.query("SELECT public.request_withdrawal_idempotent('00000000-0000-4000-8000-000000000001','TRC20','TDEST',10,1,'USDT',10,'withdrawal-key-0001') AS result");
      assert.equal(result.rows[0].result.success,true,'wrapper must invoke the postgres-owned raw reservation function');
      await client.query('ROLLBACK');
    } finally { client.release(); }

    const config=await pool.query("SELECT p.oid::regprocedure::text AS signature,p.proconfig FROM pg_catalog.pg_proc p WHERE p.oid IN ('"+RAW+"'::regprocedure,'"+WRAPPER+"'::regprocedure) ORDER BY 1");
    assert.equal(config.rows.length,2);
    for(const row of config.rows) assert.deepEqual(row.proconfig,['search_path=""']);
    console.log('[Withdrawal raw RPC ACL PG17] unreviewed-caller abort, idempotent ACL application, direct service-role denial, and wrapper internal call verified.');
  } finally {
    await pool.end().catch(()=>{});
    try { execFileSync(pg17Binary("pg_ctl"),['-D',clusterDir,'-m','fast','-w','stop'],{stdio:'ignore'}); }
    catch { pgProc?.kill(); }
    rmSync(clusterDir,{recursive:true,force:true});
  }
});
