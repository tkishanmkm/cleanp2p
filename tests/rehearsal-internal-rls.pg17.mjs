import { PG17_BIN_DIR, pg17Binary } from "./pg17-runtime.mjs";
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHmac, createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';

const PG_BIN = PG17_BIN_DIR;
const HAS_LOCAL_PG17 =
  existsSync(pg17Binary("initdb")) &&
  existsSync(pg17Binary("pg_ctl")) &&
  existsSync(pg17Binary("psql"));
const WINDOWS_ADMINISTRATOR = process.platform === 'win32' && (() => {
  try {
    const groups = execFileSync('whoami.exe', ['/groups', '/fo', 'csv'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
    });
    return groups.split(/\r?\n/).some((line) => /S-1-5-32-544/i.test(line) && !/deny only/i.test(line) && /Enabled group/i.test(line));
  } catch {
    return false;
  }
})();
const PG17_SKIP_REASON = !HAS_LOCAL_PG17
  ? 'PostgreSQL 17 local binaries are unavailable.'
  : WINDOWS_ADMINISTRATOR
    ? 'PostgreSQL refuses to run its server under a Windows account with enabled local Administrators membership; rerun this rehearsal from a standard non-admin account.'
    : false;

const FORBIDDEN_HOSTS = ['eaiwgfxoiwxepinvcykg', 'tazvjyrdondcrdrkggqe', 'supabase.co', 'onrender.com'];

function assertLocalDisposableTarget(host, port) {
  assert.equal(host, '127.0.0.1', 'Rehearsal must run strictly on loopback 127.0.0.1');
  assert.ok(Number.isInteger(port) && port > 1024, 'Rehearsal port must be an unprivileged local port');
  for (const forbidden of FORBIDDEN_HOSTS) {
    assert.ok(!String(host).includes(forbidden), `Forbidden remote target: ${forbidden}`);
  }
}

test('disposable PostgreSQL 17 rehearsal: 20261215064453_enable_rls_on_internal_worker_tables.sql', { skip: PG17_SKIP_REASON }, async () => {
  const clusterDir = mkdtempSync(join(tmpdir(), 'wayones-pg17-rls-'));
  const port = 55432 + (process.pid % 500);
  const host = '127.0.0.1';
  assertLocalDisposableTarget(host, port);

  let pgProc = null;
  const pool = new pg.Pool({ host, port, user: 'postgres', database: 'postgres' });

  try {
    execFileSync(pg17Binary("initdb"), ['-D', clusterDir, '-U', 'postgres', '-A', 'trust', '--encoding=UTF8', '--locale=C'], {
      stdio: 'ignore',
    });
    let pgStartupError = '';
    pgProc = spawn(pg17Binary("postgres"), ['-D', clusterDir, '-p', String(port), '-h', host, ...(process.platform === 'win32' ? [] : ['-k', clusterDir])], {
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    pgProc.stderr?.setEncoding('utf8');
    pgProc.stderr?.on('data', (chunk) => {
      pgStartupError += chunk;
    });

    let postgresReady = false;
    for (let i = 0; i < 30; i += 1) {
      if (pgProc.exitCode !== null) break;
      try {
        execFileSync(pg17Binary("pg_isready"), ['-h', host, '-p', String(port), '-U', 'postgres'], { stdio: 'ignore' });
        postgresReady = true;
        break;
      } catch {
        await new Promise((r) => setTimeout(r, 250));
      }
    }
    if (!postgresReady) {
      const detail = pgStartupError.trim() || (pgProc.exitCode !== null ? `postgres.exe exited with code ${pgProc.exitCode}` : 'the server did not become ready within 7.5 seconds');
      throw new Error(`Disposable PostgreSQL 17 failed to start on ${host}:${port}: ${detail}`);
    }

    // 1. Bootstrap Supabase-compatible roles, extensions, vault stub, and schema-faithful internal.* fixtures
    const testCronToken = randomBytes(32).toString('hex');
    const testCronHashHex = createHash('sha256').update(testCronToken, 'utf8').digest('hex');
    const testConfirmSecret = randomBytes(32).toString('hex');
    const testConfirmHashHex = createHash('sha256').update(testConfirmSecret, 'utf8').digest('hex');
    const cronSecretId = randomUUID();
    const confirmSecretId = randomUUID();

    await pool.query(`
      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN BYPASSRLS; END IF;
      END $$;

      CREATE SCHEMA IF NOT EXISTS extensions;
      CREATE EXTENSION IF NOT EXISTS pgcrypto SCHEMA extensions;

      CREATE SCHEMA IF NOT EXISTS auth;
      CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$
        SELECT COALESCE(NULLIF(current_setting('request.jwt.claim.role', true), ''), current_user);
      $$;

      CREATE SCHEMA IF NOT EXISTS vault;
      CREATE TABLE vault.secrets (id uuid PRIMARY KEY, name text UNIQUE, secret text);
      CREATE VIEW vault.decrypted_secrets AS SELECT id, name, secret AS decrypted_secret FROM vault.secrets;

      CREATE SCHEMA internal AUTHORIZATION postgres;
      REVOKE ALL ON SCHEMA internal FROM PUBLIC, anon, authenticated, service_role;

      CREATE TABLE internal.wallet_cron_auth (
        singleton BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (singleton IS TRUE),
        token_hash BYTEA NOT NULL CHECK (octet_length(token_hash) = 32),
        vault_secret_id UUID NOT NULL,
        is_active BOOLEAN NOT NULL DEFAULT TRUE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
        rotated_at TIMESTAMPTZ
      );
      CREATE TABLE internal.wallet_cron_state (
        singleton BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (singleton IS TRUE),
        worker_id TEXT,
        lease_expires_at TIMESTAMPTZ,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
        CHECK (lease_expires_at IS NULL OR worker_id IS NOT NULL)
      );
      INSERT INTO internal.wallet_cron_state(singleton) VALUES (TRUE);

      CREATE TABLE internal.wallet_cron_runs (
        id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        job_name TEXT NOT NULL CHECK (job_name = 'read_only_reconciliation'),
        status TEXT NOT NULL CHECK (status IN ('succeeded', 'failed', 'skipped')),
        summary JSONB NOT NULL DEFAULT '{}'::jsonb,
        failure_code TEXT,
        started_at TIMESTAMPTZ NOT NULL,
        completed_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp()
      );

      CREATE TABLE internal.deposit_confirmation_worker_auth (
        singleton BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (singleton IS TRUE),
        token_hash BYTEA NOT NULL CHECK (pg_catalog.octet_length(token_hash) = 32),
        vault_secret_id UUID NOT NULL,
        is_active BOOLEAN NOT NULL DEFAULT TRUE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
        rotated_at TIMESTAMPTZ
      );
      CREATE TABLE internal.deposit_confirmation_worker_requests (
        request_id UUID PRIMARY KEY,
        requested_at TIMESTAMPTZ NOT NULL,
        consumed_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp()
      );

      CREATE TABLE public.onchain_deposits (
        id uuid PRIMARY KEY,
        user_id uuid NOT NULL,
        to_address text,
        address text,
        asset_symbol text NOT NULL,
        network text NOT NULL,
        amount numeric NOT NULL,
        tx_hash text NOT NULL,
        output_index integer NOT NULL,
        block_number bigint,
        block_hash text,
        status text NOT NULL DEFAULT 'PENDING',
        confirmation_worker_id text,
        confirmation_lease_expires_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
      );
      CREATE TABLE public.deposits (
        id uuid PRIMARY KEY,
        tx_hash text NOT NULL,
        chain text NOT NULL,
        output_index integer NOT NULL,
        block_number bigint,
        block_hash text
      );
      CREATE TABLE public.ledger_entries (
        id uuid PRIMARY KEY,
        reference_id text NOT NULL,
        type text NOT NULL,
        user_id uuid NOT NULL,
        amount numeric NOT NULL,
        asset text NOT NULL,
        metadata jsonb DEFAULT '{}'::jsonb
      );

      REVOKE ALL ON ALL TABLES IN SCHEMA internal FROM PUBLIC, anon, authenticated, service_role;
      REVOKE ALL ON TABLE public.onchain_deposits, public.deposits, public.ledger_entries FROM PUBLIC, anon, authenticated;
    `);

    await pool.query(
      `INSERT INTO vault.secrets(id, name, secret) VALUES ($1, 'wayones_wallet_cron_token', $2), ($3, 'wayones_deposit_confirmation_worker_token', $4);`,
      [cronSecretId, testCronToken, confirmSecretId, testConfirmSecret]
    );
    await pool.query(
      `INSERT INTO internal.wallet_cron_auth(singleton, token_hash, vault_secret_id, is_active) VALUES (TRUE, decode($1, 'hex'), $2, TRUE);`,
      [testCronHashHex, cronSecretId]
    );
    await pool.query(
      `INSERT INTO internal.deposit_confirmation_worker_auth(singleton, token_hash, vault_secret_id, is_active) VALUES (TRUE, decode($1, 'hex'), $2, TRUE);`,
      [testConfirmHashHex, confirmSecretId]
    );

    // Install the exact dependent SECURITY DEFINER functions from the migrations
    const cronMigrationSql = readFileSync('supabase/migrations/20261129195550_wayones_wallet_cron_readonly_runner.sql', 'utf8');
    const fnValidate = cronMigrationSql.slice(
      cronMigrationSql.indexOf('CREATE OR REPLACE FUNCTION public.validate_wallet_cron_token'),
      cronMigrationSql.indexOf('CREATE OR REPLACE FUNCTION public.claim_wallet_cron_lease')
    );
    const fnClaim = cronMigrationSql.slice(
      cronMigrationSql.indexOf('CREATE OR REPLACE FUNCTION public.claim_wallet_cron_lease'),
      cronMigrationSql.indexOf('CREATE OR REPLACE FUNCTION public.release_wallet_cron_lease')
    );
    const fnRelease = cronMigrationSql.slice(
      cronMigrationSql.indexOf('CREATE OR REPLACE FUNCTION public.release_wallet_cron_lease'),
      cronMigrationSql.indexOf('CREATE OR REPLACE FUNCTION public.record_wallet_cron_run')
    );
    const fnRecord = cronMigrationSql.slice(
      cronMigrationSql.indexOf('CREATE OR REPLACE FUNCTION public.record_wallet_cron_run'),
      cronMigrationSql.indexOf('REVOKE ALL ON FUNCTION public.validate_wallet_cron_token')
    );
    const confirmMigrationSql = readFileSync('supabase/migrations/20261211171833_secure_deposit_confirmation_worker_dispatch.sql', 'utf8');
    const fnVerifySig = confirmMigrationSql.slice(
      confirmMigrationSql.indexOf('CREATE OR REPLACE FUNCTION public.verify_deposit_confirmation_worker_signature'),
      confirmMigrationSql.indexOf('REVOKE ALL ON FUNCTION public.verify_deposit_confirmation_worker_signature')
    );

    await pool.query(fnValidate + '\n' + fnClaim + '\n' + fnRelease + '\n' + fnRecord + '\n' + fnVerifySig);
    // Install minimal schema-faithful process_deposit_atomic + the 2 deposit confirmation functions
    const testUserId = randomUUID();
    const testDepositId = randomUUID();
    const testCanonicalDepositId = randomUUID();
    const testTxHash = '0x' + 'ab'.repeat(32);
    const testBlockHash = '0x' + 'cd'.repeat(32);
    const testDestAddr = '0x1111111111111111111111111111111111111111';

    await pool.query(
      `INSERT INTO public.onchain_deposits(id, user_id, to_address, address, asset_symbol, network, amount, tx_hash, output_index, status)
       VALUES ($1, $2, $3, $3, 'ETH', 'ETH', 1.25, $4, 0, 'PENDING')`,
      [testDepositId, testUserId, testDestAddr, testTxHash]
    );

    await pool.query(`
      CREATE OR REPLACE FUNCTION public.process_deposit_atomic(
        p_destination_address text, p_asset_symbol text, p_network_code text, p_amount numeric,
        p_tx_hash text, p_output_index integer, p_block_number bigint, p_from_address text,
        p_token_contract text, p_confirmations integer, p_provider text
      ) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
      DECLARE v_dep_id uuid := '${testCanonicalDepositId}';
      BEGIN
        INSERT INTO public.deposits(id, tx_hash, chain, output_index, block_number)
        VALUES (v_dep_id, p_tx_hash, upper(btrim(p_network_code)), p_output_index, p_block_number)
        ON CONFLICT (id) DO NOTHING;
        INSERT INTO public.ledger_entries(id, reference_id, type, user_id, amount, asset)
        VALUES ('${randomUUID()}', v_dep_id::text, 'deposit', '${testUserId}', p_amount, upper(btrim(p_asset_symbol)));
        UPDATE public.onchain_deposits SET status = 'CONFIRMED' WHERE id = '${testDepositId}';
        RETURN jsonb_build_object('success', true, 'status', 'CONFIRMED', 'deposit_id', v_dep_id);
      END;
      $fn$;

      CREATE OR REPLACE FUNCTION public.claim_pending_deposit_confirmations(
        p_owner_token text, p_limit integer DEFAULT 10, p_lease_seconds integer DEFAULT 300
      ) RETURNS SETOF public.onchain_deposits LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
      DECLARE
        v_limit integer := least(100, greatest(1, coalesce(p_limit, 10)));
        v_lease_seconds integer := least(900, greatest(30, coalesce(p_lease_seconds, 300)));
      BEGIN
        IF auth.role() IS DISTINCT FROM 'service_role' AND current_setting('role', true) IS DISTINCT FROM 'service_role' THEN
          RAISE EXCEPTION 'Service role required to claim deposit confirmations' USING ERRCODE = '42501';
        END IF;
        IF p_owner_token IS NULL OR btrim(p_owner_token) = '' OR length(p_owner_token) > 128 THEN
          RAISE EXCEPTION 'A valid deposit confirmation worker token is required' USING ERRCODE = '22023';
        END IF;
        RETURN QUERY
        WITH candidates AS (
          SELECT d.id FROM public.onchain_deposits AS d
          WHERE d.status = 'PENDING' AND (d.confirmation_lease_expires_at IS NULL OR d.confirmation_lease_expires_at <= pg_catalog.clock_timestamp())
          ORDER BY d.created_at ASC, d.id ASC LIMIT v_limit FOR UPDATE SKIP LOCKED
        ),
        claimed AS (
          UPDATE public.onchain_deposits AS d
          SET confirmation_worker_id = p_owner_token,
              confirmation_lease_expires_at = pg_catalog.clock_timestamp() + pg_catalog.make_interval(secs => v_lease_seconds),
              updated_at = pg_catalog.clock_timestamp()
          FROM candidates AS c WHERE d.id = c.id RETURNING d.*
        )
        SELECT c.* FROM claimed AS c ORDER BY c.created_at ASC, c.id ASC;
      END;
      $fn$;
    `);

    const depContractSql = readFileSync('supabase/migrations/20261123153730_deposit_confirmation_contract.sql', 'utf8');
    const fnProcessWithLease = depContractSql.slice(
      depContractSql.indexOf('CREATE OR REPLACE FUNCTION public.process_deposit_atomic_with_lease'),
      depContractSql.indexOf('REVOKE ALL ON FUNCTION public.process_deposit_atomic_with_lease')
    );
    await pool.query(fnProcessWithLease);

    await pool.query(`
      REVOKE ALL ON FUNCTION public.validate_wallet_cron_token(TEXT) FROM PUBLIC, anon, authenticated;
      REVOKE ALL ON FUNCTION public.claim_wallet_cron_lease(TEXT, INTEGER) FROM PUBLIC, anon, authenticated;
      REVOKE ALL ON FUNCTION public.release_wallet_cron_lease(TEXT) FROM PUBLIC, anon, authenticated;
      REVOKE ALL ON FUNCTION public.record_wallet_cron_run(TEXT, TEXT, JSONB, TIMESTAMPTZ, TEXT) FROM PUBLIC, anon, authenticated;
      REVOKE ALL ON FUNCTION public.verify_deposit_confirmation_worker_signature(TEXT, UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
      REVOKE ALL ON FUNCTION public.claim_pending_deposit_confirmations(TEXT, INTEGER, INTEGER) FROM PUBLIC, anon, authenticated;
      REVOKE ALL ON FUNCTION public.process_deposit_atomic_with_lease(UUID, TEXT, TEXT, TEXT, TEXT, NUMERIC, TEXT, INTEGER, BIGINT, TEXT, TEXT, INTEGER, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
      GRANT EXECUTE ON FUNCTION public.validate_wallet_cron_token(TEXT) TO service_role;
      GRANT EXECUTE ON FUNCTION public.claim_wallet_cron_lease(TEXT, INTEGER) TO service_role;
      GRANT EXECUTE ON FUNCTION public.release_wallet_cron_lease(TEXT) TO service_role;
      GRANT EXECUTE ON FUNCTION public.record_wallet_cron_run(TEXT, TEXT, JSONB, TIMESTAMPTZ, TEXT) TO service_role;
      GRANT EXECUTE ON FUNCTION public.verify_deposit_confirmation_worker_signature(TEXT, UUID, TEXT, TEXT) TO service_role;
      GRANT EXECUTE ON FUNCTION public.claim_pending_deposit_confirmations(TEXT, INTEGER, INTEGER) TO service_role;
      GRANT EXECUTE ON FUNCTION public.process_deposit_atomic_with_lease(UUID, TEXT, TEXT, TEXT, TEXT, NUMERIC, TEXT, INTEGER, BIGINT, TEXT, TEXT, INTEGER, TEXT, TEXT) TO service_role;
    `);

    const migrationSql = readFileSync('supabase/migrations/20261215064453_enable_rls_on_internal_worker_tables.sql', 'utf8');

    // 2. Test transaction rollback: strip outer BEGIN/COMMIT to test inside our own ROLLBACK wrapper
    const innerSql = migrationSql.replace(/^\s*--.*$/gm, '').replace(/\bBEGIN;\s*/i, '').replace(/\bCOMMIT;\s*/i, '');
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(innerSql);
      await client.query('ROLLBACK');
    } finally {
      client.release();
    }
    const beforeApply = await pool.query(`
      SELECT c.relname, c.relrowsecurity FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'internal' AND c.relkind = 'r' ORDER BY c.relname;
    `);
    assert.ok(beforeApply.rows.every((r) => r.relrowsecurity === false), 'Rollback must leave RLS disabled');

    // 3. Apply the migration and test repeatability (apply twice)
    await pool.query(migrationSql);
    await pool.query(migrationSql);

    const afterApply = await pool.query(`
      SELECT c.relname, c.relrowsecurity FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'internal' AND c.relkind = 'r' ORDER BY c.relname;
    `);
    assert.equal(afterApply.rows.length, 5);
    assert.ok(afterApply.rows.every((r) => r.relrowsecurity === true), 'All 5 internal.* tables must have RLS enabled');

    // 4. Verify direct access denied for anon, authenticated, and service_role
    const tables = [
      'internal.wallet_cron_auth',
      'internal.wallet_cron_state',
      'internal.wallet_cron_runs',
      'internal.deposit_confirmation_worker_auth',
      'internal.deposit_confirmation_worker_requests',
    ];
    for (const role of ['anon', 'authenticated', 'service_role']) {
      for (const tbl of tables) {
        const c = await pool.connect();
        try {
          await c.query(`BEGIN; SET LOCAL ROLE ${role};`);
          await assert.rejects(
            c.query(`SELECT * FROM ${tbl} LIMIT 1`),
            /permission denied/i,
            `${role} must be denied SELECT on ${tbl}`
          );
          await c.query('ROLLBACK');
        } finally {
          c.release();
        }
      }
    }

    // 5. Verify unauthorized roles cannot execute SECURITY DEFINER functions
    for (const role of ['anon', 'authenticated']) {
      const checks = [
        () => pool.connect().then(async (c) => {
          try {
            await c.query(`BEGIN; SET LOCAL ROLE ${role};`);
            await assert.rejects(c.query(`SELECT public.validate_wallet_cron_token($1)`, [testCronToken]), /permission denied/i);
          } finally {
            await c.query('ROLLBACK').catch(() => {});
            c.release();
          }
        }),
        () => pool.connect().then(async (c) => {
          try {
            await c.query(`BEGIN; SET LOCAL ROLE ${role};`);
            await assert.rejects(c.query(`SELECT public.claim_wallet_cron_lease('w1', 60)`), /permission denied/i);
          } finally {
            await c.query('ROLLBACK').catch(() => {});
            c.release();
          }
        }),
        () => pool.connect().then(async (c) => {
          try {
            await c.query(`BEGIN; SET LOCAL ROLE ${role};`);
            await assert.rejects(
              c.query(`SELECT public.verify_deposit_confirmation_worker_signature('1700000000', $1, 'deposit_confirmation', $2)`, [randomUUID(), 'a'.repeat(64)]),
              /permission denied/i
            );
          } finally {
            await c.query('ROLLBACK').catch(() => {});
            c.release();
          }
        }),
        () => pool.connect().then(async (c) => {
          try {
            await c.query(`BEGIN; SET LOCAL ROLE ${role};`);
            await assert.rejects(c.query(`SELECT * FROM public.claim_pending_deposit_confirmations('w1', 10, 300)`), /permission denied/i);
          } finally {
            await c.query('ROLLBACK').catch(() => {});
            c.release();
          }
        }),
        () => pool.connect().then(async (c) => {
          try {
            await c.query(`BEGIN; SET LOCAL ROLE ${role};`);
            await assert.rejects(
              c.query(`SELECT public.process_deposit_atomic_with_lease($1, 'w1', $2, 'ETH', 'ETH', 1.25, $3, 0, 100, '0x00', NULL, 12, 'rehearsal', $4)`, [testDepositId, testDestAddr, testTxHash, testBlockHash]),
              /permission denied/i
            );
          } finally {
            await c.query('ROLLBACK').catch(() => {});
            c.release();
          }
        }),
      ];
      for (const runCheck of checks) {
        await runCheck();
      }
    }

    // 6. Verify service_role CAN execute all worker & Cron RPCs and that postgres-owned SECURITY DEFINER functions still work
    const svc = await pool.connect();
    try {
      await svc.query(`BEGIN; SET LOCAL ROLE service_role; SET LOCAL request.jwt.claim.role = 'service_role';`);
      const validRes = await svc.query(`SELECT public.validate_wallet_cron_token($1) AS ok`, [testCronToken]);
      assert.equal(validRes.rows[0].ok, true);
      const invalidRes = await svc.query(`SELECT public.validate_wallet_cron_token($1) AS ok`, ['wrong-' + '0'.repeat(58)]);
      assert.equal(invalidRes.rows[0].ok, false);

      const claimRes = await svc.query(`SELECT public.claim_wallet_cron_lease('rehearsal-worker', 60) AS claimed`);
      assert.equal(claimRes.rows[0].claimed, true);

      await svc.query(`SELECT public.record_wallet_cron_run('read_only_reconciliation', 'succeeded', '{"ok":true}'::jsonb, clock_timestamp(), NULL)`);
      await svc.query(`SELECT public.release_wallet_cron_lease('rehearsal-worker')`);

      const ts = String(Math.floor(Date.now() / 1000));
      const reqId = randomUUID();
      const sig = createHmac('sha256', testConfirmSecret).update(`${ts}.${reqId}.deposit_confirmation`, 'utf8').digest('hex');
      const sigOk = await svc.query(`SELECT public.verify_deposit_confirmation_worker_signature($1, $2, 'deposit_confirmation', $3) AS ok`, [ts, reqId, sig]);
      assert.equal(sigOk.rows[0].ok, true);
      const sigReplay = await svc.query(`SELECT public.verify_deposit_confirmation_worker_signature($1, $2, 'deposit_confirmation', $3) AS ok`, [ts, reqId, sig]);
      assert.equal(sigReplay.rows[0].ok, false, 'Replayed request_id must be rejected');

      const claimedDeps = await svc.query(`SELECT * FROM public.claim_pending_deposit_confirmations('rehearsal-dep-worker', 10, 300)`);
      assert.equal(claimedDeps.rows.length, 1);
      assert.equal(claimedDeps.rows[0].confirmation_worker_id, 'rehearsal-dep-worker');

      const procRes = await svc.query(
        `SELECT public.process_deposit_atomic_with_lease($1, 'rehearsal-dep-worker', $2, 'ETH', 'ETH', 1.25, $3, 0, 100, '0x00', NULL, 12, 'rehearsal', $4) AS res`,
        [testDepositId, testDestAddr, testTxHash, testBlockHash]
      );
      assert.equal(procRes.rows[0].res.success, true);
      assert.equal(procRes.rows[0].res.status, 'CONFIRMED');

      await svc.query('COMMIT');
    } finally {
      svc.release();
    }

    // 7. Verify function ownership and search_path="" preserved across all 7 functions
    const fnCheck = await pool.query(`
      SELECT proname, pg_get_userbyid(proowner) AS owner, prosecdef, proconfig
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public' AND proname IN (
        'validate_wallet_cron_token', 'claim_wallet_cron_lease', 'release_wallet_cron_lease',
        'record_wallet_cron_run', 'verify_deposit_confirmation_worker_signature',
        'claim_pending_deposit_confirmations', 'process_deposit_atomic_with_lease'
      );
    `);
    assert.equal(fnCheck.rows.length, 7);
    for (const row of fnCheck.rows) {
      assert.equal(row.owner, 'postgres');
      assert.equal(row.prosecdef, true);
      assert.ok(Array.isArray(row.proconfig) && row.proconfig.includes('search_path=""'));
    }
  } finally {
    await pool.end().catch(() => {});
    if (pgProc && !pgProc.killed) {
      pgProc.kill('SIGTERM');
      await new Promise((r) => setTimeout(r, 500));
    }
    rmSync(clusterDir, { recursive: true, force: true });
  }
});
