import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';

const IS_WIN = process.platform === 'win32';
const PG_BIN = process.env.PG17_BIN ||
  (IS_WIN ? 'C:\\Program Files\\PostgreSQL\\17\\bin' : '/usr/lib/postgresql/17/bin');
const INITDB_BIN = join(PG_BIN, IS_WIN ? 'initdb.exe' : 'initdb');
const POSTGRES_BIN = join(PG_BIN, IS_WIN ? 'postgres.exe' : 'postgres');
const PG_ISREADY_BIN = join(PG_BIN, IS_WIN ? 'pg_isready.exe' : 'pg_isready');
const PG_CTL_BIN = join(PG_BIN, IS_WIN ? 'pg_ctl.exe' : 'pg_ctl');
const HAS_PG17 = existsSync(INITDB_BIN) && existsSync(PG_ISREADY_BIN);
const IS_PRIVILEGED = IS_WIN
  ? (() => {
      try {
        const groups = execFileSync('whoami.exe', ['/groups', '/fo', 'csv'], {
          encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true,
        });
        return groups.split(/\r?\n/).some((line) =>
          /S-1-5-32-544/i.test(line) && !/deny only/i.test(line) && /Enabled group/i.test(line),
        );
      } catch {
        return false;
      }
    })()
  : typeof process.getuid === 'function' && process.getuid() === 0;
const SKIP_REASON = !HAS_PG17
  ? `PostgreSQL 17 local binaries are unavailable at ${PG_BIN}.`
  : IS_PRIVILEGED
    ? 'Run under a standard non-admin/non-root OS identity.'
    : false;

const REQUEST_MIGRATION = 'supabase/staging-migrations/20261129025936_step51_withdrawal_legacy_rpc_acl_lockdown.sql';
const WORKER_MIGRATION = 'supabase/staging-migrations/20261129030108_step51_withdrawal_worker_rpc_acl_lockdown.sql';
const TARGETS = [
  { name: 'request_withdrawal', args: 'text,text,text,numeric,text', group: 'request' },
  { name: 'request_withdrawal', args: 'uuid,text,text,numeric,numeric,text', group: 'request' },
  { name: 'request_withdrawal_v2', args: 'uuid,text,text,numeric,numeric,text', group: 'request' },
  { name: 'process_withdrawal_request', args: 'uuid,numeric,numeric,numeric,text,text', group: 'request' },
  { name: 'complete_onchain_withdrawal', args: 'uuid,text', group: 'worker' },
  { name: 'process_failed_withdrawal', args: 'uuid,text', group: 'worker' },
  { name: 'lock_funds_for_withdrawal', args: 'uuid,text,numeric', group: 'worker' },
  { name: 'allocate_hot_wallet_nonce', args: 'text,text,bigint', group: 'worker' },
];

async function privilege(pool, signature, role) {
  const result = await pool.query(
    'SELECT has_function_privilege($1, $2::regprocedure, \'EXECUTE\') AS allowed',
    [role, `public.${signature}`],
  );
  return result.rows[0].allowed;
}

test(
  'disposable PostgreSQL 17 applies recovered Step 51 RPC ACL migrations and verifies role grants',
  { skip: SKIP_REASON },
  async () => {
    const root = process.cwd();
    const requestSql = readFileSync(join(root, REQUEST_MIGRATION), 'utf8');
    const workerSql = readFileSync(join(root, WORKER_MIGRATION), 'utf8');
    const laterHardening = readFileSync(
      join(root, 'supabase/staging-migrations/20261216071932_staging_schema_security_hardening.sql'),
      'utf8',
    );
    assert.match(laterHardening, /REVOKE ALL ON FUNCTION public\.allocate_hot_wallet_nonce\(text,text,bigint\)/);

    const clusterDir = mkdtempSync(join(tmpdir(), 'wayones-step51-acl-pg17-'));
    const port = 63400 + (process.pid % 500);
    const host = '127.0.0.1';
    let pgProc = null;
    let startupError = '';
    const pool = new pg.Pool({ host, port, user: 'postgres', database: 'postgres', max: 4 });

    try {
      execFileSync(INITDB_BIN, [
        '-D', clusterDir, '-U', 'postgres', '-A', 'trust', '--encoding=UTF8', '--locale=C',
      ], { stdio: 'ignore' });
      pgProc = spawn(
        POSTGRES_BIN,
        ['-D', clusterDir, '-p', String(port), '-h', host],
        { stdio: ['ignore', 'ignore', 'pipe'] },
      );
      pgProc.stderr?.setEncoding('utf8');
      pgProc.stderr?.on('data', (chunk) => { startupError += chunk; });

      let ready = false;
      for (let attempt = 0; attempt < 40; attempt += 1) {
        if (pgProc.exitCode !== null) break;
        try {
          execFileSync(PG_ISREADY_BIN, ['-h', host, '-p', String(port), '-U', 'postgres'], {
            stdio: 'ignore',
          });
          ready = true;
          break;
        } catch {
          await new Promise((resolve) => setTimeout(resolve, 250));
        }
      }
      assert.ok(ready, 'Disposable PostgreSQL 17 failed to start: ' + startupError);

      await pool.query([
        'CREATE ROLE anon NOLOGIN;',
        'CREATE ROLE authenticated NOLOGIN;',
        'CREATE ROLE service_role NOLOGIN;',
      ].join('\n'));

      for (const target of TARGETS) {
        await pool.query(
          `CREATE FUNCTION public.${target.name}(${target.args}) RETURNS integer
           LANGUAGE sql SECURITY DEFINER AS $fn$ SELECT 1 $fn$;`,
        );
        await pool.query(
          `GRANT EXECUTE ON FUNCTION public.${target.name}(${target.args}) TO service_role;`,
        );
      }

      // The unrelated direct-trade settlement routine was retired before Step 51.
      await pool.query(
        'CREATE FUNCTION public.complete_trade(uuid) RETURNS integer LANGUAGE sql SECURITY DEFINER AS $fn$ SELECT 1 $fn$;',
      );
      await pool.query(
        'REVOKE ALL ON FUNCTION public.complete_trade(uuid) FROM PUBLIC, anon, authenticated, service_role;',
      );

      for (const target of TARGETS) {
        const signature = `${target.name}(${target.args})`;
        assert.equal(await privilege(pool, signature, 'anon'), true, `baseline PUBLIC EXECUTE should include anon for ${signature}`);
        assert.equal(await privilege(pool, signature, 'authenticated'), true, `baseline PUBLIC EXECUTE should include authenticated for ${signature}`);
        assert.equal(await privilege(pool, signature, 'service_role'), true, `service_role baseline grant missing for ${signature}`);
      }

      // Fail-closed preflight: a changed SECURITY DEFINER property must abort
      // before any ACL statement is applied.
      const changedSecurityMode = TARGETS.find((item) => item.group === 'request');
      const changedSignature = `${changedSecurityMode.name}(${changedSecurityMode.args})`;
      await pool.query(`ALTER FUNCTION public.${changedSignature} SECURITY INVOKER`);
      const preflightClient = await pool.connect();
      let preflightError = '';
      try {
        await preflightClient.query(requestSql);
      } catch (error) {
        preflightError = error instanceof Error ? error.message : String(error);
        await preflightClient.query('ROLLBACK').catch(() => {});
      } finally {
        preflightClient.release();
      }
      assert.match(
        preflightError,
        /STEP51_LEGACY_REQUEST_RPC_PREFLIGHT_OWNER_OR_SECURITY_MODE_INVALID/,
        'changed SECURITY INVOKER target must abort before ACL mutation',
      );
      assert.equal(await privilege(pool, changedSignature, 'anon'), true);
      assert.equal(await privilege(pool, changedSignature, 'authenticated'), true);
      await pool.query(`ALTER FUNCTION public.${changedSignature} SECURITY DEFINER`);

      await pool.query(requestSql);
      for (const target of TARGETS.filter((item) => item.group === 'request')) {
        const signature = `${target.name}(${target.args})`;
        assert.equal(await privilege(pool, signature, 'anon'), false, `anon EXECUTE remains on ${signature}`);
        assert.equal(await privilege(pool, signature, 'authenticated'), false, `authenticated EXECUTE remains on ${signature}`);
        assert.equal(await privilege(pool, signature, 'service_role'), true, `service_role EXECUTE was not preserved on ${signature}`);
      }

      await pool.query(workerSql);
      for (const target of TARGETS) {
        const signature = `${target.name}(${target.args})`;
        assert.equal(await privilege(pool, signature, 'anon'), false, `anon EXECUTE remains on ${signature}`);
        assert.equal(await privilege(pool, signature, 'authenticated'), false, `authenticated EXECUTE remains on ${signature}`);
        assert.equal(await privilege(pool, signature, 'service_role'), true, `Step 51 service_role EXECUTE was not preserved on ${signature}`);
      }

      // Both reconstructed migrations are idempotent on the post-Step-51 state.
      await pool.query(requestSql);
      await pool.query(workerSql);
      for (const target of TARGETS) {
        assert.equal(await privilege(pool, `${target.name}(${target.args})`, 'service_role'), true);
      }

      // The later 20261216071932 staging hardening migration deliberately
      // removes service_role from the obsolete nonce allocator and empties its path.
      await pool.query([
        'REVOKE ALL ON FUNCTION public.allocate_hot_wallet_nonce(text,text,bigint) FROM PUBLIC, anon, authenticated, service_role;',
        "ALTER FUNCTION public.allocate_hot_wallet_nonce(text,text,bigint) SET search_path = ''; ",
      ].join('\n'));
      assert.equal(await privilege(pool, 'allocate_hot_wallet_nonce(text,text,bigint)', 'anon'), false);
      assert.equal(await privilege(pool, 'allocate_hot_wallet_nonce(text,text,bigint)', 'authenticated'), false);
      assert.equal(await privilege(pool, 'allocate_hot_wallet_nonce(text,text,bigint)', 'service_role'), false);
      const nonceConfig = await pool.query(
        `SELECT proconfig FROM pg_proc WHERE oid = 'public.allocate_hot_wallet_nonce(text,text,bigint)'::regprocedure`,
      );
      assert.ok((nonceConfig.rows[0].proconfig || []).includes('search_path=""'));

      // Step 51 must not accidentally restore the separately retired complete_trade RPC.
      for (const role of ['anon', 'authenticated', 'service_role']) {
        assert.equal(await privilege(pool, 'complete_trade(uuid)', role), false);
      }

      console.log('[Step 51 ACL PG17] 8 SECURITY DEFINER function ACLs, Step 51 service grants, later nonce owner-only state, and complete_trade exclusion verified.');
    } finally {
      await pool.end().catch(() => {});
      try {
        execFileSync(PG_CTL_BIN, ['-D', clusterDir, '-m', 'fast', '-w', 'stop'], { stdio: 'ignore' });
      } catch {
        pgProc?.kill();
      }
      rmSync(clusterDir, { recursive: true, force: true });
    }
  },
);
