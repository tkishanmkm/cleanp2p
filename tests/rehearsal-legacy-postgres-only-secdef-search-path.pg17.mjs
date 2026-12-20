import { PG17_BIN_DIR, pg17Binary } from "./pg17-runtime.mjs";
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { readFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';

const PG_BIN = PG17_BIN_DIR;
const HAS_PG17 = existsSync(pg17Binary("initdb")) && existsSync(pg17Binary("pg_isready"));
const IS_ADMINISTRATOR = process.platform === 'win32' && (() => {
  try {
    const groups = execFileSync('whoami.exe', ['/groups', '/fo', 'csv'], {
      encoding:'utf8', stdio:['ignore','pipe','ignore'], windowsHide:true,
    });
    return groups.split(/\r?\n/).some((line) => /S-1-5-32-544/i.test(line) && !/deny only/i.test(line) && /Enabled group/i.test(line));
  } catch { return false; }
})();
const SKIP_REASON = !HAS_PG17
  ? 'PostgreSQL 17 local binaries are unavailable.'
  : IS_ADMINISTRATOR
    ? 'Run this disposable PostgreSQL rehearsal under a standard non-admin Windows identity.'
    : false;

const SNAPSHOT = 'docs/production/legacy-security-definer-function-bodies-20261215.json';
const MIGRATION = 'docs/production/legacy-postgres-only-secdef-search-path-hardening.sql';

test('disposable PostgreSQL 17 rehearsal: postgres-only legacy SECURITY DEFINER search paths', { skip:SKIP_REASON }, async () => {
  const snapshot = JSON.parse(readFileSync(SNAPSHOT,'utf8'));
  assert.equal(snapshot.functions.length,8);

  const clusterDir = mkdtempSync(join(tmpdir(),'wayones-secdef-path-pg17-'));
  const port = 57000 + (process.pid % 700);
  const host = '127.0.0.1';
  let pgProc = null;
  let startupError = '';
  const pool = new pg.Pool({host,port,user:'postgres',database:'postgres'});

  try {
    execFileSync(pg17Binary("initdb"),[
      '-D',clusterDir,'-U','postgres','-A','trust','--encoding=UTF8','--locale=C'
    ],{stdio:'ignore'});

    pgProc = spawn(pg17Binary("postgres"),[
      '-D',clusterDir,'-p',String(port),'-h',host, ...(process.platform === 'win32' ? [] : ['-k', clusterDir])
    ],{stdio:['ignore','ignore','pipe']});
    pgProc.stderr?.setEncoding('utf8');
    pgProc.stderr?.on('data',chunk=>{startupError+=chunk;});

    let ready=false;
    for(let attempt=0;attempt<40;attempt+=1){
      if(pgProc.exitCode!==null) break;
      try{
        execFileSync(pg17Binary("pg_isready"),[
          '-h',host,'-p',String(port),'-U','postgres'
        ],{stdio:'ignore'});
        ready=true;break;
      }catch{await new Promise(resolve=>setTimeout(resolve,250));}
    }
    assert.ok(ready,'Disposable PostgreSQL did not start: '+startupError);

    await pool.query(
      'CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS; '+
      'ALTER ROLE anon NOBYPASSRLS; ALTER ROLE authenticated NOBYPASSRLS; ALTER ROLE service_role BYPASSRLS;'
    );

    // Install exact reviewed definitions without executing financial routines
    // or supplying any customer/application data.
    for(const entry of snapshot.functions){
      assert.ok(entry.definition.startsWith('CREATE OR REPLACE FUNCTION public.'));
      await pool.query(entry.definition);
    }

    for(const entry of snapshot.functions){
      await pool.query('REVOKE ALL ON FUNCTION '+entry.signature+
        ' FROM PUBLIC, anon, authenticated, service_role;');
    }

    const functionList=snapshot.functions
      .map(x=>"to_regprocedure('"+x.signature+"')")
      .join(',');
    const beforeSql=[
      "SELECT ('public.'||p.oid::regprocedure::text) AS signature,",
      'pg_get_userbyid(p.proowner) AS owner,p.prosecdef AS security_definer,',
      'p.proconfig,md5(p.prosrc) AS source_md5,p.proacl::text AS acl,',
      "has_function_privilege('anon',p.oid,'EXECUTE') AS anon_execute,",
      "has_function_privilege('authenticated',p.oid,'EXECUTE') AS authenticated_execute,",
      "has_function_privilege('service_role',p.oid,'EXECUTE') AS service_execute,",
      "EXISTS(SELECT 1 FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE a.grantee=0 AND a.privilege_type='EXECUTE') AS public_execute",
      'FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace',
      "WHERE n.nspname='public' AND p.oid IN ("+functionList+") ORDER BY 1"
    ].join(' ');
    const before=await pool.query(beforeSql);
    assert.equal(before.rows.length,8);

    for(const row of before.rows){
      const original=snapshot.functions.find(x=>x.signature===row.signature);
      assert.ok(original,'Missing snapshot match for '+row.signature);
      assert.equal(row.owner,'postgres');
      assert.equal(row.security_definer,true);
      assert.equal(row.source_md5,original.source_md5,'Exact production function source must be loaded');
      assert.equal(row.acl,'{postgres=X/postgres}');
      assert.equal(row.anon_execute,false);
      assert.equal(row.authenticated_execute,false);
      assert.equal(row.service_execute,false);
      assert.equal(row.public_execute,false);
    }

    const migration=readFileSync(MIGRATION,'utf8');
    await pool.query(migration);

    const after=await pool.query(beforeSql);
    assert.equal(after.rows.length,8);
    for(const row of after.rows){
      const original=snapshot.functions.find(x=>x.signature===row.signature);
      assert.ok(original,'Missing final snapshot match for '+row.signature);
      assert.equal(row.owner,'postgres');
      assert.equal(row.security_definer,true);
      assert.deepEqual(row.proconfig,['search_path=pg_catalog']);
      assert.equal(row.source_md5,original.source_md5,'Function body must remain byte-identical');
      assert.equal(row.acl,'{postgres=X/postgres}','Function ACL must remain byte-identical');
      assert.equal(row.anon_execute,false);
      assert.equal(row.authenticated_execute,false);
      assert.equal(row.service_execute,false);
      assert.equal(row.public_execute,false);
    }

    const lock=await pool.query('SELECT public.acquire_withdrawal_worker_lock() AS acquired');
    assert.equal(lock.rows[0].acquired,true);
    const unlock=await pool.query('SELECT public.release_withdrawal_worker_lock() AS released');
    assert.equal(unlock.rows[0].released,true);
  } finally {
    await pool.end().catch(()=>{});
    if(pgProc&&!pgProc.killed){
      pgProc.kill('SIGTERM');
      await new Promise(resolve=>setTimeout(resolve,500));
    }
    rmSync(clusterDir,{recursive:true,force:true});
  }
});
