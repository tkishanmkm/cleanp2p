import { PG17_BIN_DIR, pg17Binary } from "./pg17-runtime.mjs";
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import net from 'node:net';

const PG_BIN = PG17_BIN_DIR;
const HAS_PG17 = existsSync(pg17Binary("initdb")) && existsSync(pg17Binary("pg_isready"));
const IS_ADMINISTRATOR = process.platform === 'win32' && (() => {
  try {
    const groups = execFileSync('whoami.exe', ['/groups', '/fo', 'csv'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    return groups.split(/\r?\n/).some(line => /S-1-5-32-544/i.test(line) && !/deny only/i.test(line) && /Enabled group/i.test(line));
  } catch { return false; }
})();
const SKIP_REASON = !HAS_PG17 ? 'PostgreSQL 17 local binaries are unavailable.' : IS_ADMINISTRATOR ? 'Run under a standard non-admin Windows identity.' : false;
const MIGRATION = 'supabase/migrations/20261219205000_harden_deposit_sweep_worker_service_role_jwt.sql';
const SIGNATURES = [
  'public.allocate_deposit_address_nonce(uuid,text,bigint)',
  'public.allocate_gas_funding_nonce(uuid,text,text,text,bigint)',
  'public.check_gas_funding_eligibility(text,text,numeric,integer,numeric,integer)',
  'public.claim_confirmed_sweep_finality_check(text,integer)',
  'public.claim_deposit_integrity_checks(text,integer,integer)',
  'public.claim_gas_funding_operation(uuid,text,text,numeric,text)',
  'public.claim_next_deposit_sweep(text,integer)',
  'public.claim_next_sweep_reconciliation(text,integer)',
  'public.claim_or_initialize_resource_delegation(uuid,text,text,text,bigint,bigint)',
  'public.claim_pending_deposit_confirmations(text,integer,integer)',
  'public.complete_deposit_integrity_check(uuid,text,text,text,text,jsonb,integer)',
  'public.confirm_resource_undelegated(uuid,text,text)',
  'public.extend_sweep_lease(uuid,text,integer)',
  'public.persist_signed_btc_ltc_transaction(uuid,text,text,text,text,jsonb,integer)',
  'public.persist_signed_delegation(uuid,text,text,text)',
  'public.persist_signed_evm_transaction(uuid,text,text,bigint,text,text,text,text,text,numeric,bigint,integer)',
  'public.persist_signed_gas_funding(uuid,text,text,text,bigint,numeric,numeric)',
  'public.persist_signed_undelegation(uuid,text,text,text)',
  'public.process_deposit_atomic_with_lease(uuid,text,text,text,text,numeric,text,integer,bigint,text,text,integer,text,text)',
  'public.record_confirmed_sweep_finality_observation(uuid,text,text,text,text,bigint,integer,text,text,jsonb)',
  'public.record_evm_gas_funding_nonce_incident(uuid,text,text,bigint,text,bigint,bigint,text)',
  'public.record_evm_gas_funding_receipt(uuid,text,text,smallint,integer,numeric,numeric,bigint,text)',
  'public.record_sweep_recovery_attempt(uuid,text,text)',
  'public.release_pending_deposit_confirmation_claim(uuid,text)',
  'public.reserve_utxos_for_sweep(uuid,text,text,jsonb,integer)',
  'public.update_delegation_status(uuid,text,text,text,text)',
  'public.update_gas_funding_operation_status(uuid,text,text,text,text)',
  'public.update_sweep_operation_status(uuid,text,text,text,text,numeric,text,integer)',
  'public.verify_and_lock_pre_broadcast_cleanup(uuid,text)',
  'public.verify_sweep_ownership(uuid,text,text)',
];
const LEGACY_BODY = "BEGIN\n  IF auth.role() IS DISTINCT FROM 'service_role' AND current_setting('role', true) IS DISTINCT FROM 'service_role' THEN\n    RAISE EXCEPTION 'trusted service role required';\n  END IF;\nEND;";
const WRONG_BODY = "BEGIN\n  IF true THEN\n    RAISE EXCEPTION 'unexpected guard';\n  END IF;\nEND;";

async function findAvailablePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        server.close(() => reject(new Error('Could not allocate a TCP port for disposable PostgreSQL.')));
        return;
      }
      const port = address.port;
      server.close((error) => error ? reject(error) : resolve(port));
    });
  });
}


test('disposable PostgreSQL 17: 30 worker guards are atomically converted from session-role fallback to JWT-only', { skip: SKIP_REASON }, async () => {
  const clusterDir = mkdtempSync(join(tmpdir(), 'wayones-worker-jwt-pg17-'));
  const port = await findAvailablePort();
  const host = '127.0.0.1';
  let pgProc = null;
  let startupError = '';
  const pool = new pg.Pool({ host, port, user: 'postgres', database: 'postgres', max: 1 });
  let client = null;

  const createFunction = (signature, body) => {
    const open = signature.indexOf('(');
    const name = signature.slice(0, open);
    const types = signature.slice(open + 1, -1).split(',').map(value => value.trim());
    const args = types.map((type, index) => 'p' + (index + 1) + ' ' + type).join(', ');
    const identity = name + '(' + types.join(',') + ')';
    return [
      'CREATE OR REPLACE FUNCTION ' + name + '(' + args + ") RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$ " + body + ' $$',
      'REVOKE ALL ON FUNCTION ' + identity + ' FROM PUBLIC, anon, authenticated',
      'GRANT EXECUTE ON FUNCTION ' + identity + ' TO service_role',
    ].join(';\n') + ';';
  };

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
    client = await pool.connect();

    await client.query('CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN; CREATE SCHEMA auth;');
    await client.query("CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.role',true),'') $$");

    const setup = SIGNATURES.map((signature, index) => createFunction(signature, index === SIGNATURES.length - 1 ? WRONG_BODY : LEGACY_BODY)).join('\n');
    await client.query(setup);

    // One unexpected function must abort the entire transaction; earlier functions remain legacy.
    await assert.rejects(client.query(readFileSync(MIGRATION, 'utf8')), /unexpected|legacy|guard/i);
    await client.query('ROLLBACK');
    const firstBefore = await client.query("SELECT pg_get_functiondef('public.allocate_deposit_address_nonce(uuid,text,bigint)'::regprocedure) AS definition");
    assert.match(firstBefore.rows[0].definition, /current_setting\('role', true\)/);
    assert.doesNotMatch(firstBefore.rows[0].definition, /IF auth\.role\(\) IS DISTINCT FROM 'service_role' THEN/);

    // Repair the one deliberately malformed fixture, then apply the exact migration.
    const last = SIGNATURES[SIGNATURES.length - 1];
    await client.query(createFunction(last, LEGACY_BODY));
    await client.query(readFileSync(MIGRATION, 'utf8'));

    const verification = await client.query(
      "SELECT count(*)::integer AS total, (count(*) FILTER (WHERE position('IF auth.role() IS DISTINCT FROM ''service_role'' THEN' in pg_get_functiondef(to_regprocedure(signature))) > 0))::integer AS hardened, (count(*) FILTER (WHERE position('current_setting(''role'', true)' in pg_get_functiondef(to_regprocedure(signature))) > 0))::integer AS legacy FROM unnest($1::text[]) signature",
      [SIGNATURES],
    );
    assert.deepEqual(verification.rows[0], { total: 30, hardened: 30, legacy: 0 });

    await client.query('SET ROLE service_role');
    await client.query("SELECT set_config('request.jwt.claim.role','',false)");
    await assert.rejects(
      client.query("SELECT public.allocate_deposit_address_nonce(gen_random_uuid(),'BTC',1)"),
      error => error.code === 'P0001',
    );
    await client.query('RESET ROLE');
    await client.query("SELECT set_config('request.jwt.claim.role','service_role',false)");
    await client.query("SELECT public.allocate_deposit_address_nonce(gen_random_uuid(),'BTC',1)");

    // Idempotent rerun: already-hardened definitions remain unchanged.
    await client.query(readFileSync(MIGRATION, 'utf8'));
    console.log('PASS: all 30 worker RPCs are JWT-only, session-role fallback is rejected, and migration rerun is idempotent.');
  } finally {
    client?.release();
    await pool.end().catch(() => {});
    if (pgProc && !pgProc.killed) {
      pgProc.kill('SIGTERM');
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    rmSync(clusterDir, { recursive: true, force: true });
  }
});
