import { PG17_BIN_DIR, pg17Binary } from "./pg17-runtime.mjs";
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';

const IS_WIN = process.platform === 'win32';
const PG_BIN = PG17_BIN_DIR;
const INITDB_BIN = pg17Binary("initdb");
const POSTGRES_BIN = pg17Binary("postgres");
const PG_ISREADY_BIN = pg17Binary("pg_isready");
const PG_CTL_BIN = pg17Binary("pg_ctl");

const HAS_PG17 = existsSync(INITDB_BIN) && existsSync(PG_ISREADY_BIN);
const IS_PRIVILEGED = IS_WIN
  ? (() => {
      try {
        const groups = execFileSync('whoami.exe', ['/groups', '/fo', 'csv'], {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'ignore'],
          windowsHide: true,
        });
        return groups
          .split(/\r?\n/)
          .some(
            (line) =>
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

async function withRole(client, role, sub, fn) {
  await client.query('BEGIN');
  try {
    await client.query("SELECT set_config('request.jwt.claim.role', $1, true)", [role]);
    await client.query("SELECT set_config('request.jwt.claim.sub', $1, true)", [sub || '']);
    await client.query(`SET LOCAL ROLE ${role}`);
    const result = await fn();
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
}

async function withJwtClaims(client, subject, claims, fn) {
  return withRole(client, 'authenticated', subject, async () => {
    const payload = { ...claims, sub: subject, role: 'authenticated' };
    await client.query("SELECT set_config('request.jwt.claims', $1, true)", [JSON.stringify(payload)]);
    return fn();
  });
}
test(
  'disposable PostgreSQL 17: authoritative custody approvals, v2 durable state, KYT binding, stale retirement, RLS & clean rollback',
  { skip: SKIP_REASON },
  async () => {
    const clusterDir = mkdtempSync(join(tmpdir(), 'wayones-signer-durable-pg17-'));
    const port = 62300 + (process.pid % 600);
    const host = '127.0.0.1';
    let pgProc = null;
    let startupError = '';
    const pool = new pg.Pool({ host, port, user: 'postgres', database: 'postgres' });

    const userA = '11111111-1111-4111-8111-111111111111';
    const admin1 = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001';
    const admin2 = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000002';
    const supportAdmin = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000003';
    const suspendedAdmin = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000004';
    const destEth = '0x7777777777777777777777777777777777777777';

    try {
      execFileSync(
        INITDB_BIN,
        ['-D', clusterDir, '-U', 'postgres', '-A', 'trust', '--encoding=UTF8', '--locale=C'],
        { stdio: 'ignore' },
      );
      pgProc = spawn(
        POSTGRES_BIN,
        ['-D', clusterDir, '-p', String(port), '-h', host, ...(IS_WIN ? [] : ['-k', clusterDir])],
        { stdio: ['ignore', 'ignore', 'pipe'] },
      );
      pgProc.stderr?.setEncoding('utf8');
      pgProc.stderr?.on('data', (chunk) => {
        startupError += chunk;
      });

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
      assert.ok(ready, 'Disposable PostgreSQL did not start: ' + startupError);

      await pool.query([
        'CREATE EXTENSION IF NOT EXISTS pgcrypto;',
        'CREATE ROLE anon NOLOGIN;',
        'CREATE ROLE authenticated NOLOGIN;',
        'CREATE ROLE service_role NOLOGIN BYPASSRLS;',
        'GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;',
        'CREATE SCHEMA auth;',
`CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid $$;`,
`CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$ SELECT current_setting('request.jwt.claim.role', true) $$;`,
`CREATE OR REPLACE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT COALESCE(NULLIF(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;`,
        'GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;',
        'CREATE TABLE auth.users (id uuid PRIMARY KEY, email text);',
        `CREATE TABLE public.profiles (
          id uuid PRIMARY KEY REFERENCES auth.users(id),
          role text DEFAULT 'user',
          is_admin boolean DEFAULT false,
          is_admin_account boolean DEFAULT false,
          is_support_admin boolean DEFAULT false,
          status text DEFAULT 'active',
          account_status text DEFAULT 'active',
          is_banned boolean DEFAULT false,
          is_suspended boolean DEFAULT false,
          is_restricted boolean DEFAULT false,
          is_on_hold boolean DEFAULT false,
          is_emergency_frozen boolean DEFAULT false,
          is_minor_restricted boolean DEFAULT false,
          is_withdrawal_locked boolean DEFAULT false,
          withdrawals_disabled boolean DEFAULT false,
          is_kyc_locked boolean DEFAULT false,
          kyc_status text DEFAULT 'approved',
          password_changed_at timestamptz
        );`,
        'CREATE TABLE public.app_admins (user_id uuid PRIMARY KEY REFERENCES auth.users(id));',
        'CREATE TABLE public.support_admin_grants (user_id uuid PRIMARY KEY REFERENCES auth.users(id), is_enabled boolean NOT NULL DEFAULT false);',
        `CREATE OR REPLACE FUNCTION public.is_active_full_admin_actor(p_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
  SELECT EXISTS (
    SELECT 1
      FROM public.profiles p
     WHERE p.id = p_user_id
       AND LOWER(COALESCE(p.role::text, '')) = 'admin'
       AND COALESCE(p.is_admin, false) IS TRUE
       AND LOWER(COALESCE(p.status::text, '')) = 'active'
       AND (p.account_status IS NULL OR LOWER(p.account_status) = 'active')
       AND COALESCE(p.is_banned, false) IS FALSE
       AND COALESCE(p.is_suspended, false) IS FALSE
       AND COALESCE(p.is_restricted, false) IS FALSE
       AND COALESCE(p.is_on_hold, false) IS FALSE
       AND COALESCE(p.is_emergency_frozen, false) IS FALSE
       AND COALESCE(p.is_minor_restricted, false) IS FALSE
  );
$fn$;`,

        'CREATE TABLE public.platform_settings (id int PRIMARY KEY DEFAULT 1, withdrawal_approval_threshold_usd numeric NOT NULL DEFAULT 2000.00, max_single_withdrawal_usd numeric NOT NULL DEFAULT 4000.00, daily_withdrawal_limit_usd numeric NOT NULL DEFAULT 10000.00, withdrawals_enabled boolean NOT NULL DEFAULT true, global_kill_switch_active boolean NOT NULL DEFAULT false, password_change_withdrawal_hold_hours numeric NOT NULL DEFAULT 24);',
        'INSERT INTO public.platform_settings (id, withdrawal_approval_threshold_usd, max_single_withdrawal_usd, daily_withdrawal_limit_usd, withdrawals_enabled, global_kill_switch_active) VALUES (1, 2000.00, 4000.00, 10000.00, true, false);',
        'CREATE TABLE public.system_settings (key text PRIMARY KEY, value jsonb NOT NULL);',
        `INSERT INTO public.system_settings(key, value) VALUES ('prevent_withdrawals', 'false'::jsonb), ('emergency_mode', 'false'::jsonb);`,
        'CREATE TABLE public.withdrawals (id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES auth.users(id), status text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), usd_equivalent numeric(18,2));',
        `CREATE OR REPLACE FUNCTION public.is_active_admin_identity(p_user_id uuid)
        RETURNS boolean
        LANGUAGE sql
        STABLE
        SECURITY DEFINER
        SET search_path = pg_catalog, public
        AS $fn$
          SELECT EXISTS (
            SELECT 1 FROM public.profiles p
            WHERE p.id = p_user_id
              AND coalesce(p.is_banned, false) = false
              AND coalesce(p.is_suspended, false) = false
              AND lower(coalesce(p.status, '')) = 'active'
              AND (lower(coalesce(p.role, '')) = 'admin' OR coalesce(p.is_admin, false) = true OR EXISTS (SELECT 1 FROM public.app_admins a WHERE a.user_id = p_user_id))
          );
        $fn$;`,
        `CREATE OR REPLACE FUNCTION public.acquire_support_admin_actor_lock(p_actor_id uuid)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SET search_path = pg_catalog
AS $fn$
BEGIN
  IF p_actor_id IS NULL THEN
    RAISE EXCEPTION 'Support Admin actor is required.' USING ERRCODE = '22023';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(p_actor_id::text, 20261201)
  );
END;
$fn$;`,
        'ALTER FUNCTION public.acquire_support_admin_actor_lock(uuid) OWNER TO postgres;',
        'REVOKE ALL ON FUNCTION public.acquire_support_admin_actor_lock(uuid) FROM PUBLIC, anon, authenticated;',
        'GRANT EXECUTE ON FUNCTION public.acquire_support_admin_actor_lock(uuid) TO service_role, postgres;',
        "CREATE TABLE public.assets (code text PRIMARY KEY, name text NOT NULL, decimals integer NOT NULL, is_enabled boolean NOT NULL DEFAULT true, created_at timestamptz NOT NULL DEFAULT now());",
        "CREATE TABLE public.deposits (id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES auth.users(id), chain text NOT NULL, token_symbol text NOT NULL, tx_hash text NOT NULL, amount numeric NOT NULL, from_address text NOT NULL, to_address text, status text, output_index integer NOT NULL DEFAULT 0, block_number bigint, asset text NOT NULL DEFAULT 'USDT', created_at timestamptz NOT NULL DEFAULT now());",
        "CREATE TABLE public.onchain_deposits (id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES auth.users(id), tx_hash text NOT NULL, network text NOT NULL, asset_symbol text NOT NULL, address text NOT NULL, amount numeric NOT NULL, status text NOT NULL DEFAULT 'PENDING', output_index integer NOT NULL DEFAULT 0, to_address text, block_number bigint, asset text NOT NULL DEFAULT 'USDT');",
      ].join('\n'));

      await pool.query('INSERT INTO auth.users(id) VALUES ($1), ($2), ($3), ($4), ($5)', [
        userA,
        admin1,
        admin2,
        supportAdmin,
        suspendedAdmin,
      ]);
      await pool.query(
        `INSERT INTO public.profiles(id, role, is_admin, is_support_admin, status, is_suspended) VALUES
          ($1, 'user', false, false, 'active', false),
          ($2, 'admin', true, false, 'active', false),
          ($3, 'admin', true, false, 'active', false),
          ($4, 'admin', true, true, 'active', false),
          ($5, 'admin', true, false, 'suspended', true)`,
        [userA, admin1, admin2, supportAdmin, suspendedAdmin],
      );

      await pool.query('INSERT INTO public.support_admin_grants(user_id, is_enabled) VALUES ($1, true) ON CONFLICT (user_id) DO UPDATE SET is_enabled = EXCLUDED.is_enabled', [supportAdmin]);

      for (const relPath of [
        'supabase/migrations/20261216100000_create_asset_networks_canonical_registry.sql',
        'supabase/migrations/20261217130000_publicaml_kyt_audit_and_deposit_credit_gate.sql',
        'supabase/migrations/20261218130000_kyt_evidence_audit_and_signer_intent_binding.sql',
        'supabase/migrations/20261219100000_custody_signer_durable_state.sql',
        'supabase/migrations/20261219110000_custody_signer_strict_recovery.sql',
        'supabase/migrations/20261219120000_custody_authoritative_approvals.sql',
        'supabase/migrations/20261219130000_custody_approval_authenticated_boundary.sql',
        'supabase/migrations/20261219140000_custody_authoritative_withdrawal_limits.sql',
        'supabase/migrations/20261219150000_custody_atomic_withdrawal_approval_policy.sql',
        'supabase/migrations/20261219160000_custody_durable_attestor_replay.sql',
        'supabase/migrations/20261220240000_lock_custody_signer_state_writes_to_rpcs.sql',
        'supabase/migrations/20261220330000_enforce_monotonic_custody_signer_transitions.sql',
        'supabase/migrations/20261220340000_serialize_custody_approval_consumption.sql',
        'supabase/migrations/20261220350000_two_phase_custody_approval_reservations.sql',
        'supabase/migrations/20261220134610_harden_custody_approval_authenticated_search_path.sql',
        'supabase/migrations/20261220134929_index_custody_approval_actor_foreign_keys.sql',
      ]) {
        const sql = readFileSync(join(process.cwd(), relPath), 'utf8');
        await pool.query(sql);
        await pool.query(sql); // verify idempotency
      }

      const custodyApprovalSearchPaths = await pool.query(
        "SELECT proname, proconfig, " +
        "has_function_privilege('authenticated', oid, 'EXECUTE') AS authenticated_execute, " +
        "has_function_privilege('anon', oid, 'EXECUTE') AS anon_execute, " +
        "has_function_privilege('service_role', oid, 'EXECUTE') AS service_execute " +
        "FROM pg_proc WHERE oid IN (" +
        "'public.record_authoritative_custody_approval_authenticated(text,text,text,uuid,text,text,text,text,text,text,text,timestamp with time zone)'::regprocedure, " +
        "'public.revoke_authoritative_custody_approval_authenticated(uuid,text)'::regprocedure) ORDER BY proname"
      );
      assert.equal(custodyApprovalSearchPaths.rows.length, 2);
      for (const fn of custodyApprovalSearchPaths.rows) {
        assert.deepEqual(fn.proconfig, ['search_path=""'], fn.proname);
        assert.equal(fn.authenticated_execute, true, fn.proname + ' authenticated caller access preserved');
        assert.equal(fn.anon_execute, false, fn.proname + ' anonymous access denied');
        assert.equal(fn.service_execute, false, fn.proname + ' service-role direct RPC access denied');
      }

      const approvalForeignKeyIndexes = await pool.query(
        "SELECT indexname FROM pg_indexes WHERE schemaname = 'public' " +
        "AND tablename = 'custody_operation_approvals' " +
        "AND indexname = ANY($1::text[]) ORDER BY indexname",
        [[
          'idx_custody_operation_approvals_approver_user_id',
          'idx_custody_operation_approvals_initiator_user_id',
          'idx_custody_operation_approvals_revoked_by_user_id',
        ]]
      );
      assert.deepEqual(
        approvalForeignKeyIndexes.rows.map((row) => row.indexname),
        [
          'idx_custody_operation_approvals_approver_user_id',
          'idx_custody_operation_approvals_initiator_user_id',
          'idx_custody_operation_approvals_revoked_by_user_id',
        ],
      );

      const client = await pool.connect();
      try {
        // 0. Durable policy-attestor replay claims are service_role-only and atomic across instances.
        const replayRequestId = 'eeeeeeee-eeee-4eee-8eee-000000000016';
        const replayDigest = 'a'.repeat(64);
        const replayFunctionPrivileges = await client.query(
          "SELECT has_function_privilege('service_role', 'public.claim_custody_policy_attestor_request(uuid,text,text)', 'EXECUTE') AS service_can_call, has_function_privilege('authenticated', 'public.claim_custody_policy_attestor_request(uuid,text,text)', 'EXECUTE') AS user_can_call, has_function_privilege('anon', 'public.claim_custody_policy_attestor_request(uuid,text,text)', 'EXECUTE') AS anon_can_call, has_table_privilege('service_role', 'public.custody_policy_attestor_requests', 'SELECT') AS service_can_read_table",
        );
        assert.equal(replayFunctionPrivileges.rows[0].service_can_call, true);
        assert.equal(replayFunctionPrivileges.rows[0].user_can_call, false);
        assert.equal(replayFunctionPrivileges.rows[0].anon_can_call, false);
        assert.equal(replayFunctionPrivileges.rows[0].service_can_read_table, false);

        const claimReplayRequest = (requestId, keyId, digest) => withRole(client, 'service_role', '', () => client.query(
          'SELECT public.claim_custody_policy_attestor_request($1, $2, $3) AS claimed',
          [requestId, keyId, digest],
        ));
        const initialReplayClaim = await claimReplayRequest(replayRequestId, 'attestor-k1', replayDigest);
        assert.equal(initialReplayClaim.rows[0].claimed, true);
        const duplicateReplayClaim = await claimReplayRequest(replayRequestId, 'attestor-k1', replayDigest);
        assert.equal(duplicateReplayClaim.rows[0].claimed, false);
        const changedReplayClaim = await claimReplayRequest(replayRequestId, 'attestor-k2', 'b'.repeat(64));
        assert.equal(changedReplayClaim.rows[0].claimed, false);
        await assert.rejects(
          () => withRole(client, 'service_role', '', () => client.query(
            'SELECT * FROM public.custody_policy_attestor_requests',
          )),
          /permission denied/i,
        );
        await assert.rejects(
          () => withRole(client, 'authenticated', userA, () => client.query(
            'SELECT public.claim_custody_policy_attestor_request($1, $2, $3)',
            [replayRequestId, 'attestor-k1', replayDigest],
          )),
          /permission denied/i,
        );
        await assert.rejects(
          () => withRole(client, 'anon', '', () => client.query(
            'SELECT public.claim_custody_policy_attestor_request($1, $2, $3)',
            [replayRequestId, 'attestor-k1', replayDigest],
          )),
          /permission denied/i,
        );
        await client.query(
          'UPDATE public.custody_policy_attestor_requests SET received_at = now() - interval \'130 seconds\', expires_at = now() - interval \'1 second\' WHERE request_id = $1',
          [replayRequestId],
        );
        const expiredReplayClaim = await claimReplayRequest(replayRequestId, 'attestor-k2', 'b'.repeat(64));
        assert.equal(expiredReplayClaim.rows[0].claimed, true);
        const postReclaimReplay = await claimReplayRequest(replayRequestId, 'attestor-k2', 'b'.repeat(64));
        assert.equal(postReclaimReplay.rows[0].claimed, false);

        // 1. Verify deep readiness check + role privilege isolation
        const readyRes = await client.query('SELECT public.check_custody_signer_durable_state_ready() AS out');
        assert.equal(readyRes.rows[0].out.ready, true);
        assert.equal(readyRes.rows[0].out.columns_ok, true);
        assert.equal(readyRes.rows[0].out.indexes_ok, true);
        assert.equal(readyRes.rows[0].out.constraints_ok, true);
        assert.equal(readyRes.rows[0].out.ops_force_rls, true);
        assert.equal(readyRes.rows[0].out.triggers_ok, true);
        assert.equal(readyRes.rows[0].out.funcs_and_grants_ok, true);

        const signerTablePrivileges = await client.query(
          `SELECT
            has_table_privilege('service_role', 'public.custody_signer_operations', 'SELECT') AS service_can_read_ops,
            has_table_privilege('service_role', 'public.custody_signer_operations', 'INSERT') AS service_can_insert_ops,
            has_table_privilege('service_role', 'public.custody_signer_operations', 'UPDATE') AS service_can_update_ops,
            has_table_privilege('service_role', 'public.custody_signer_audit_events', 'SELECT') AS service_can_read_audit,
            has_table_privilege('service_role', 'public.custody_signer_audit_events', 'INSERT') AS service_can_insert_audit`,
        );
        assert.equal(signerTablePrivileges.rows[0].service_can_read_ops, true);
        assert.equal(signerTablePrivileges.rows[0].service_can_insert_ops, false);
        assert.equal(signerTablePrivileges.rows[0].service_can_update_ops, false);
        assert.equal(signerTablePrivileges.rows[0].service_can_read_audit, true);
        assert.equal(signerTablePrivileges.rows[0].service_can_insert_audit, false);

        const signerStatusDefault = await client.query(
          `SELECT column_default FROM information_schema.columns
            WHERE table_schema = 'public'
              AND table_name = 'custody_signer_operations'
              AND column_name = 'status'`,
        );
        assert.equal(signerStatusDefault.rows[0].column_default, "'RESERVED'::text");

        await assert.rejects(
          () => withRole(client, 'service_role', '', () =>
            client.query('INSERT INTO public.custody_signer_operations DEFAULT VALUES'),
          ),
          /permission denied/i,
        );
        await assert.rejects(
          () => withRole(client, 'service_role', '', () =>
            client.query('INSERT INTO public.custody_signer_audit_events DEFAULT VALUES'),
          ),
          /permission denied/i,
        );

        for (const role of ['anon', 'authenticated']) {
          const sub = role === 'authenticated' ? userA : '';
          await assert.rejects(
            () => withRole(client, role, sub, () => client.query('SELECT * FROM public.custody_signer_audit_events')),
            /permission denied/i,
          );
          await assert.rejects(
            () => withRole(client, role, sub, () => client.query('SELECT * FROM public.custody_operation_approvals')),
            /permission denied/i,
          );
          await assert.rejects(
            () => withRole(client, role, sub, () => client.query('SELECT public.check_custody_signer_durable_state_ready()')),
            /permission denied/i,
          );
          await assert.rejects(
            () => withRole(client, role, sub, () => client.query('SELECT public.retire_interrupted_custody_signer_operations()')),
            /permission denied/i,
          );
        }

        // Legacy v1 reservation RPC must be revoked from service_role!
        await assert.rejects(
          () =>
            withRole(client, 'service_role', '', () =>
              client.query(
                `SELECT public.reserve_custody_signer_operation(
                  'req-v1', 'wd:v1', 'idem-v1', 'WITHDRAWAL', $1, 'ERC20', 'USDT',
                  '0xdAC17F958D2ee523a2206206994597C13D831ec7', '0x1111111111111111111111111111111111111111',
                  $2, '1000000', '50000', $3, 'wayones-main-k1', 'wayones_dkls23_0.6.2_gateway',
                  'pubaml-ref-valid-1', now() + interval '10 minutes', 'sess-v1', 2::smallint
                )`,
                [userA, destEth, 'a'.repeat(64)],
              ),
            ),
          /permission denied/i,
        );

        // 2. Insert approved fresh KYT screening row
        const kytApprovedId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1';
        await client.query(
          `INSERT INTO public.onchain_kyt_screenings (
            id, operation_type, operation_id, user_id, direction, network_code, asset_code,
            counterparty_addresses, provider_name, decision, canonical_outcome, screening_reference,
            risk_score, reason_codes, raw_response_sha256, evaluated_at, expires_at
          ) VALUES (
            $1, 'withdrawal', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb9', $2, 'withdrawal', 'ERC20', 'USDT',
            ARRAY[$3], 'publicaml', 'APPROVED', 'APPROVED', 'pubaml-ref-valid-1',
            5, ARRAY['CLEAN'], $4, now() - interval '1 minute', now() + interval '10 minutes'
          )`,
          [kytApprovedId, userA, destEth, 'e'.repeat(64)],
        );

        // 3. Authoritative admin approvals (Priority 1): self, support, suspended, stale AAL2 rejected; valid admins succeed & consume atomically
        const digest1 = 'a'.repeat(64);
        const withdrawalOpId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb9';
        const priorWithdrawalId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb8';
        await client.query(
          "INSERT INTO public.withdrawals(id, user_id, status, created_at, usd_equivalent) VALUES ($1, $3, 'processing', now(), 100.00), ($2, $3, 'completed', now() - interval '1 hour', 3950.00)",
          [withdrawalOpId, priorWithdrawalId, userA],
        );
        const policySnapshot = await withRole(client, 'service_role', '', () => client.query(
          'SELECT public.load_authoritative_custody_withdrawal_limits($1, $2) AS out', [userA, withdrawalOpId],
        ));
        assert.equal(Number(policySnapshot.rows[0].out.maxSingleWithdrawalUsd), 4000);
        assert.equal(Number(policySnapshot.rows[0].out.dailyWithdrawalLimitUsd), 10000);
        assert.equal(Number(policySnapshot.rows[0].out.rolling24hUsd), 3950);
        assert.equal(policySnapshot.rows[0].out.withdrawalsEnabled, true);
        assert.equal(policySnapshot.rows[0].out.globalKillSwitchActive, false);
        assert.equal(policySnapshot.rows[0].out.preventWithdrawals, false);
        assert.equal(policySnapshot.rows[0].out.emergencyMode, false);
        const policyFunctionPrivileges = await client.query(
          "SELECT has_function_privilege('service_role', 'public.load_authoritative_custody_withdrawal_limits(uuid,uuid)', 'EXECUTE') AS service_can_call, has_function_privilege('authenticated', 'public.load_authoritative_custody_withdrawal_limits(uuid,uuid)', 'EXECUTE') AS user_can_call, has_function_privilege('anon', 'public.load_authoritative_custody_withdrawal_limits(uuid,uuid)', 'EXECUTE') AS anon_can_call",
        );
        assert.equal(policyFunctionPrivileges.rows[0].service_can_call, true);
        assert.equal(policyFunctionPrivileges.rows[0].user_can_call, false);
        assert.equal(policyFunctionPrivileges.rows[0].anon_can_call, false);
        await assert.rejects(
          () => withRole(client, 'authenticated', userA, () => client.query(
            'SELECT public.load_authoritative_custody_withdrawal_limits($1, $2)', [userA, withdrawalOpId],
          )),
          /permission denied/i,
        );
        await client.query("UPDATE public.system_settings SET value = 'true'::jsonb WHERE key = 'prevent_withdrawals'");
        const pauseSnapshot = await withRole(client, 'service_role', '', () => client.query(
          'SELECT public.load_authoritative_custody_withdrawal_limits($1, $2) AS out', [userA, withdrawalOpId],
        ));
        assert.equal(pauseSnapshot.rows[0].out.preventWithdrawals, true);
        await client.query("UPDATE public.system_settings SET value = 'false'::jsonb WHERE key = 'prevent_withdrawals'");
        await client.query('UPDATE public.platform_settings SET withdrawals_enabled = false WHERE id = 1');
        const disabledSnapshot = await withRole(client, 'service_role', '', () => client.query(
          'SELECT public.load_authoritative_custody_withdrawal_limits($1, $2) AS out', [userA, withdrawalOpId],
        ));
        assert.equal(disabledSnapshot.rows[0].out.withdrawalsEnabled, false);
        await client.query('UPDATE public.platform_settings SET withdrawals_enabled = true, global_kill_switch_active = false WHERE id = 1');
        await client.query("INSERT INTO public.withdrawals(id, user_id, status, created_at, usd_equivalent) VALUES ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb7', $1, 'broadcasted', now() - interval '10 minutes', NULL)", [userA]);
        await assert.rejects(
          () => withRole(client, 'service_role', '', () => client.query(
            'SELECT public.load_authoritative_custody_withdrawal_limits($1, $2)', [userA, withdrawalOpId],
          )),
          /CUSTODY_WITHDRAWAL_POLICY_DAILY_HISTORY_UNVERIFIABLE/,
        );
        await client.query("DELETE FROM public.withdrawals WHERE id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb7'");

        const atomicPolicyDigest = 'f'.repeat(64);
        const runAtomicPolicyProbe = (attestationId, usdAmount) => withRole(client, 'service_role', '', () => client.query(
          "SELECT public.consume_authoritative_custody_approvals($1, $2, 'WITHDRAWAL', $3, $4, 'USDT', 'ERC20', '0xdAC17F958D2ee523a2206206994597C13D831ec7', '0x1111111111111111111111111111111111111111', '0x2222222222222222222222222222222222222222', $5, '50000', $6)",
          [attestationId, withdrawalOpId, atomicPolicyDigest, userA, '1000000', usdAmount],
        ));
        await client.query('UPDATE public.platform_settings SET max_single_withdrawal_usd = 50 WHERE id = 1');
        await assert.rejects(() => runAtomicPolicyProbe('att-atomic-single-cap', 100), /CUSTODY_WITHDRAWAL_POLICY_MAX_SINGLE_LIMIT_EXCEEDED/);
        await client.query('UPDATE public.platform_settings SET max_single_withdrawal_usd = 4000, daily_withdrawal_limit_usd = 4000 WHERE id = 1');
        await assert.rejects(() => runAtomicPolicyProbe('att-atomic-daily-cap', 100), /CUSTODY_WITHDRAWAL_POLICY_DAILY_LIMIT_EXCEEDED/);
        await client.query('UPDATE public.platform_settings SET daily_withdrawal_limit_usd = 10000 WHERE id = 1');
        await client.query("UPDATE public.system_settings SET value = 'true'::jsonb WHERE key = 'prevent_withdrawals'");
        await assert.rejects(() => runAtomicPolicyProbe('att-atomic-system-pause', 100), /CUSTODY_WITHDRAWAL_POLICY_PAUSED/);
        await client.query("UPDATE public.system_settings SET value = 'false'::jsonb WHERE key = 'prevent_withdrawals'");

        await client.query('UPDATE public.profiles SET is_suspended = true WHERE id = $1', [userA]);
        await assert.rejects(() => runAtomicPolicyProbe('att-atomic-profile-suspended', 100), /CUSTODY_WITHDRAWAL_POLICY_PROFILE_RESTRICTED/);
        await client.query("UPDATE public.profiles SET is_suspended = false, status = 'active' WHERE id = $1", [userA]);
        await client.query("UPDATE public.profiles SET kyc_status = 'pending' WHERE id = $1", [userA]);
        await assert.rejects(() => runAtomicPolicyProbe('att-atomic-kyc-downgrade', 100), /CUSTODY_WITHDRAWAL_POLICY_KYC_REQUIRED/);
        await client.query("UPDATE public.profiles SET kyc_status = 'approved' WHERE id = $1", [userA]);
        await client.query('UPDATE public.profiles SET password_changed_at = now() WHERE id = $1', [userA]);
        await assert.rejects(() => runAtomicPolicyProbe('att-atomic-password-hold', 100), /CUSTODY_WITHDRAWAL_POLICY_PASSWORD_CHANGE_HOLD/);
        await client.query('UPDATE public.profiles SET password_changed_at = NULL WHERE id = $1', [userA]);

        const approvalPrivileges = await client.query(`
          SELECT
            has_table_privilege('service_role', 'public.custody_operation_approvals', 'SELECT') AS can_select,
            has_table_privilege('service_role', 'public.custody_operation_approvals', 'INSERT') AS can_insert,
            has_table_privilege('service_role', 'public.custody_operation_approvals', 'UPDATE') AS can_update,
            has_function_privilege('service_role', 'public.record_authoritative_custody_approval(text,text,text,uuid,uuid,text,text,text,text,text,text,text,timestamptz,text,text,timestamptz)', 'EXECUTE') AS can_record,
            has_function_privilege('service_role', 'public.revoke_authoritative_custody_approval(uuid,text)', 'EXECUTE') AS can_revoke,
            has_function_privilege('service_role', 'public.consume_authoritative_custody_approvals(text,text,text,text,uuid,text,text,text,text,text,text,text,numeric)', 'EXECUTE') AS can_consume,
            has_function_privilege('service_role', 'public.finalize_authoritative_custody_approval_reservation(text,text,text,text,integer,jsonb,text,text)', 'EXECUTE') AS can_finalize,
            has_function_privilege('service_role', 'public.get_authoritative_custody_policy_attestation(text)', 'EXECUTE') AS can_recover,
            has_table_privilege('service_role', 'public.custody_policy_attestations', 'SELECT') AS can_read_attestation_table,
            has_table_privilege('authenticated', 'public.custody_policy_attestations', 'SELECT') AS browser_can_read_attestation_table
        `);
        assert.equal(approvalPrivileges.rows[0].can_select, true);
        assert.equal(approvalPrivileges.rows[0].can_insert, false);
        assert.equal(approvalPrivileges.rows[0].can_update, false);
        assert.equal(approvalPrivileges.rows[0].can_record, false);
        assert.equal(approvalPrivileges.rows[0].can_revoke, false);
        assert.equal(approvalPrivileges.rows[0].can_consume, true);
        assert.equal(approvalPrivileges.rows[0].can_finalize, true);
        assert.equal(approvalPrivileges.rows[0].can_recover, true);
        assert.equal(approvalPrivileges.rows[0].can_read_attestation_table, false);
        assert.equal(approvalPrivileges.rows[0].browser_can_read_attestation_table, false);

        const authAal1Claims = { aal: 'aal1', session_id: 'pg17-aal1-session-00000001', iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 3600 };
        await assert.rejects(
          () => withJwtClaims(client, admin1, authAal1Claims, () => client.query(
            `SELECT public.record_authoritative_custody_approval_authenticated(
              '${withdrawalOpId}', 'WITHDRAWAL', $1, $2, 'USDT', 'ERC20',
              '0xdAC17F958D2ee523a2206206994597C13D831ec7', '0x1111111111111111111111111111111111111111',
              $3, '1000000', '50000'
            )`, [digest1, userA, destEth],
          )),
          /CUSTODY_APPROVAL_AAL2_REQUIRED/
        );

        const validJwtClaims = (sessionId) => ({ aal: 'aal2', session_id: sessionId, iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 3600 });
        const seedApprovalOperation = async (operationId, digest, screeningId, sessionId) => {
          await client.query(
            "INSERT INTO public.withdrawals(id, user_id, status, created_at, usd_equivalent) VALUES ($1, $2, 'processing', now(), 100)",
            [operationId, userA],
          );
          await client.query(
            "INSERT INTO public.onchain_kyt_screenings (id, operation_type, operation_id, user_id, direction, network_code, asset_code, counterparty_addresses, provider_name, decision, canonical_outcome, screening_reference, risk_score, reason_codes, raw_response_sha256, evaluated_at, expires_at) VALUES ($1, 'withdrawal', $2, $3, 'withdrawal', 'ERC20', 'USDT', ARRAY[$4], 'publicaml', 'APPROVED', 'APPROVED', $5, 5, ARRAY['CLEAN'], $6, now() - interval '1 minute', now() + interval '10 minutes')",
            [screeningId, operationId, userA, destEth, 'pg17-' + screeningId, digest],
          );
          await withJwtClaims(client, admin1, validJwtClaims(sessionId), () => client.query(
            "SELECT public.record_authoritative_custody_approval_authenticated($1, 'WITHDRAWAL', $2, $3, 'USDT', 'ERC20', '0xdAC17F958D2ee523a2206206994597C13D831ec7', '0x1111111111111111111111111111111111111111', $4, '1000000', '50000')",
            [operationId, digest, userA, destEth],
          ));
        };
        const consumeApprovalSet = (dbClient, attestationId, operationId, digest) =>
          withRole(dbClient, 'service_role', '', () => dbClient.query(
            "SELECT public.consume_authoritative_custody_approvals($1, $2, 'WITHDRAWAL', $3, $4, 'USDT', 'ERC20', '0xdAC17F958D2ee523a2206206994597C13D831ec7', '0x1111111111111111111111111111111111111111', $5, '1000000', '50000', 100) AS out",
            [attestationId, operationId, digest, userA, destEth],
          ));
        const buildApprovalPayload = (attestationId, operationId, digest, approvedBy) => ({
          version: 'wayones-policy-attestation-v1',
          attestationId,
          operationId,
          operationType: 'WITHDRAWAL',
          intentDigest: digest,
          approvalsRequired: 1,
          approvedBy,
          expiresAtIso: new Date(Date.now() + 120_000).toISOString(),
        });
        const finalizeApprovalSet = (dbClient, attestationId, operationId, digest, approvedBy, payloadOverride = null) => {
          const payload = payloadOverride || buildApprovalPayload(attestationId, operationId, digest, approvedBy);
          return withRole(dbClient, 'service_role', '', () => dbClient.query(
            "SELECT public.finalize_authoritative_custody_approval_reservation($1, $2, 'WITHDRAWAL', $3, 1, $4::jsonb, $5, $6) AS out",
            [attestationId, operationId, digest, JSON.stringify(payload), 'attestor-k1', 'a'.repeat(128)],
          ));
        };
        await assert.rejects(
          () => withJwtClaims(client, userA, validJwtClaims('pg17-nonadmin-session-0001'), () => client.query(
            `SELECT public.record_authoritative_custody_approval_authenticated(
              '${withdrawalOpId}', 'WITHDRAWAL', $1, $2, 'USDT', 'ERC20',
              '0xdAC17F958D2ee523a2206206994597C13D831ec7', '0x1111111111111111111111111111111111111111',
              $3, '1000000', '50000'
            )`, [digest1, userA, destEth],
          )),
          /CUSTODY_APPROVAL_ADMIN_NOT_ACTIVE/
        );
        await assert.rejects(
          () =>
            client.query(
              `SELECT public.record_authoritative_custody_approval(
                '${withdrawalOpId}', 'WITHDRAWAL', $1, $2, $2, 'USDT', 'ERC20',
                '0xdAC17F958D2ee523a2206206994597C13D831ec7', '0x1111111111111111111111111111111111111111',
                $3, '1000000', '50000', now() - interval '1 minute', 'admin_2fa_hmac_session', $4
              )`,
              [digest1, userA, destEth, '1'.repeat(64)],
            ),
          /CUSTODY_APPROVAL_SELF_APPROVAL_FORBIDDEN/,
        );

        await assert.rejects(
          () =>
            client.query(
              `SELECT public.record_authoritative_custody_approval(
                '${withdrawalOpId}', 'WITHDRAWAL', $1, $2, $3, 'USDT', 'ERC20',
                '0xdAC17F958D2ee523a2206206994597C13D831ec7', '0x1111111111111111111111111111111111111111',
                $4, '1000000', '50000', now() - interval '1 minute', 'admin_2fa_hmac_session', $5
              )`,
              [digest1, userA, supportAdmin, destEth, '1'.repeat(64)],
            ),
          /CUSTODY_APPROVAL_ROLE_UNAUTHORIZED/,
        );

        await assert.rejects(
          () =>
            client.query(
              `SELECT public.record_authoritative_custody_approval(
                '${withdrawalOpId}', 'WITHDRAWAL', $1, $2, $3, 'USDT', 'ERC20',
                '0xdAC17F958D2ee523a2206206994597C13D831ec7', '0x1111111111111111111111111111111111111111',
                $4, '1000000', '50000', now() - interval '1 minute', 'admin_2fa_hmac_session', $5
              )`,
              [digest1, userA, suspendedAdmin, destEth, '1'.repeat(64)],
            ),
          /CUSTODY_APPROVAL_ADMIN_NOT_ACTIVE/,
        );

        await withJwtClaims(client, admin1, validJwtClaims('pg17-admin1-session-00000001'), () => client.query(
          `SELECT public.record_authoritative_custody_approval_authenticated(
            '${withdrawalOpId}', 'WITHDRAWAL', $1, $2, 'USDT', 'ERC20',
            '0xdAC17F958D2ee523a2206206994597C13D831ec7', '0x1111111111111111111111111111111111111111',
            $3, '1000000', '50000'
          )`,
          [digest1, userA, destEth],
        ));
        await client.query('UPDATE public.withdrawals SET usd_equivalent = 2500.00 WHERE id = $1', [withdrawalOpId]);

        // Dual approval ($2500 >= $2000) rejects with only 1 admin
        await assert.rejects(
          () => withRole(client, 'service_role', '', () => client.query(
            `SELECT public.consume_authoritative_custody_approvals(
              'eeeeeeee-eeee-4eee-8eee-000000000001', '${withdrawalOpId}', 'WITHDRAWAL', $1, $2, 'USDT', 'ERC20',
              '0xdAC17F958D2ee523a2206206994597C13D831ec7', '0x1111111111111111111111111111111111111111',
              $3, '1000000', '50000', 2500
            )`,
            [digest1, userA, destEth],
          )),
          /POLICY_ATTESTOR_AUTHORITATIVE_APPROVALS_INSUFFICIENT:required_2_matched_1/,
        );

        // Add second active admin -> dual approval succeeds and consumes atomically
        await withJwtClaims(client, admin2, validJwtClaims('pg17-admin2-session-00000002'), () => client.query(
          `SELECT public.record_authoritative_custody_approval_authenticated(
            '${withdrawalOpId}', 'WITHDRAWAL', $1, $2, 'USDT', 'ERC20',
            '0xdAC17F958D2ee523a2206206994597C13D831ec7', '0x1111111111111111111111111111111111111111',
            $3, '1000000', '50000'
          )`,
          [digest1, userA, destEth],
        ));

        const highAttestationId = 'eeeeeeee-eeee-4eee-8eee-000000000099';
        const consumed = await withRole(client, 'service_role', '', () => client.query(
          `SELECT public.consume_authoritative_custody_approvals(
            '${highAttestationId}', '${withdrawalOpId}', 'WITHDRAWAL', $1, $2, 'USDT', 'ERC20',
            '0xdAC17F958D2ee523a2206206994597C13D831ec7', '0x1111111111111111111111111111111111111111',
            $3, '1000000', '50000', 2500
          ) AS out`,
          [digest1, userA, destEth],
        ));
        assert.equal(consumed.rows[0].out.approvalsRequired, 2);
        assert.equal(consumed.rows[0].out.approvedBy.length, 2);

        const pendingReservation = await client.query(
          "SELECT count(*)::int AS n FROM public.custody_operation_approvals WHERE operation_id = $1 AND reserved_by_attestation_id = $2 AND consumed_at IS NULL AND reservation_expires_at > now()",
          [withdrawalOpId, highAttestationId],
        );
        assert.equal(pendingReservation.rows[0].n, 2, 'approvals must be reserved but not consumed before attestation signing');
        const testSignedPayload = {
          version: 'wayones-policy-attestation-v1',
          attestationId: highAttestationId,
          operationId: withdrawalOpId,
          operationType: 'WITHDRAWAL',
          intentDigest: digest1,
          approvalsRequired: 2,
          approvedBy: consumed.rows[0].out.approvedBy,
          expiresAtIso: new Date(Date.now() + 120_000).toISOString(),
        };
        const finalizerParams = [
          withdrawalOpId,
          digest1,
          JSON.stringify(testSignedPayload),
          'attestor-k1',
          'a'.repeat(128),
        ];
        const finalized = await withRole(client, 'service_role', '', () => client.query(
          "SELECT public.finalize_authoritative_custody_approval_reservation($1, $2, 'WITHDRAWAL', $3, 2, $4::jsonb, $5, $6) AS out",
          [highAttestationId, ...finalizerParams],
        ));
        assert.equal(finalized.rows[0].out, true);
        const consumedAfterFinalize = await client.query(
          "SELECT count(*)::int AS n FROM public.custody_operation_approvals WHERE operation_id = $1 AND consumed_by_attestation_id = $2 AND consumed_at IS NOT NULL",
          [withdrawalOpId, highAttestationId],
        );
        assert.equal(consumedAfterFinalize.rows[0].n, 2, 'finalization must atomically consume the reserved quorum');
        const durableAttestation = await withRole(client, 'service_role', '', () => client.query(
          "SELECT public.get_authoritative_custody_policy_attestation($1) AS out",
          [highAttestationId],
        ));
        assert.deepEqual(durableAttestation.rows[0].out.payload, testSignedPayload);
        assert.equal(durableAttestation.rows[0].out.signatureHex, 'a'.repeat(128));
        await assert.rejects(
          () => client.query(
            "UPDATE public.custody_policy_attestations SET signature_hex = repeat('b', 128) WHERE attestation_id = $1",
            [highAttestationId],
          ),
          /CUSTODY_POLICY_ATTESTATION_IMMUTABLE/,
        );
        await assert.rejects(
          () => client.query(
            'DELETE FROM public.custody_policy_attestations WHERE attestation_id = $1',
            [highAttestationId],
          ),
          /CUSTODY_POLICY_ATTESTATION_IMMUTABLE/,
        );
        const finalizeReplay = await withRole(client, 'service_role', '', () => client.query(
          "SELECT public.finalize_authoritative_custody_approval_reservation($1, $2, 'WITHDRAWAL', $3, 2, $4::jsonb, $5, $6) AS out",
          [highAttestationId, ...finalizerParams],
        ));
        assert.equal(finalizeReplay.rows[0].out, true, 'finalization retry must be idempotent');
        // 3A. Expired reservations can be safely reclaimed by a new attestation.
        const expiryOperationId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbba1';
        const expiryDigest = '1'.repeat(64);
        const expiryAttestationId = 'eeeeeeee-eeee-4eee-8eee-000000000101';
        const reclaimedAttestationId = 'eeeeeeee-eeee-4eee-8eee-000000000102';
        await seedApprovalOperation(expiryOperationId, expiryDigest, 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbba2', 'pg17-expiry-session-0001');
        const expiryReserved = await consumeApprovalSet(client, expiryAttestationId, expiryOperationId, expiryDigest);
        assert.equal(expiryReserved.rows[0].out.approvedBy.length, 1);
        await client.query('SET session_replication_role = replica');
        try {
          await client.query(
            "UPDATE public.custody_operation_approvals SET reserved_at = now() - interval '2 seconds', reservation_expires_at = now() - interval '1 second' WHERE operation_id = $1 AND reserved_by_attestation_id = $2",
            [expiryOperationId, expiryAttestationId],
          );
        } finally {
          await client.query('SET session_replication_role = origin');
        }
        const reclaimed = await consumeApprovalSet(client, reclaimedAttestationId, expiryOperationId, expiryDigest);
        assert.equal(reclaimed.rows[0].out.approvedBy.length, 1);
        const reclaimedRows = await client.query(
          "SELECT count(*)::int AS n FROM public.custody_operation_approvals WHERE operation_id = $1 AND reserved_by_attestation_id = $2 AND consumed_at IS NULL AND reservation_expires_at > now()",
          [expiryOperationId, reclaimedAttestationId],
        );
        assert.equal(reclaimedRows.rows[0].n, 1, 'expired reservation must be reclaimed by the retry');

        // 3B. Two concurrent attestation attempts cannot reserve the same approval.
        const concurrentOperationId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbba3';
        const concurrentDigest = '2'.repeat(64);
        const concurrentAttestationA = 'eeeeeeee-eeee-4eee-8eee-000000000201';
        const concurrentAttestationB = 'eeeeeeee-eeee-4eee-8eee-000000000202';
        await seedApprovalOperation(concurrentOperationId, concurrentDigest, 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbba4', 'pg17-concurrent-session-0001');
        const concurrentClientA = await pool.connect();
        const concurrentClientB = await pool.connect();
        let concurrentResults;
        try {
          concurrentResults = await Promise.allSettled([
            consumeApprovalSet(concurrentClientA, concurrentAttestationA, concurrentOperationId, concurrentDigest),
            consumeApprovalSet(concurrentClientB, concurrentAttestationB, concurrentOperationId, concurrentDigest),
          ]);
        } finally {
          concurrentClientA.release();
          concurrentClientB.release();
        }
        assert.equal(concurrentResults.filter((result) => result.status === 'fulfilled').length, 1);
        assert.equal(concurrentResults.filter((result) => result.status === 'rejected').length, 1);
        const concurrentWinner = concurrentResults[0].status === 'fulfilled' ? concurrentAttestationA : concurrentAttestationB;
        const concurrentReservation = await client.query(
          'SELECT count(*)::int AS n FROM public.custody_operation_approvals WHERE operation_id = $1 AND reserved_by_attestation_id = $2 AND consumed_at IS NULL',
          [concurrentOperationId, concurrentWinner],
        );
        assert.equal(concurrentReservation.rows[0].n, 1, 'exactly one concurrent attempt may own the approval reservation');

        // 3C. Revocation wins a deliberately overlapped finalization race.
        const revokeOperationId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbba5';
        const revokeDigest = '3'.repeat(64);
        const revokeAttestationId = 'eeeeeeee-eeee-4eee-8eee-000000000301';
        await seedApprovalOperation(revokeOperationId, revokeDigest, 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbba6', 'pg17-revoke-session-0001');
        const revokeReserved = await consumeApprovalSet(client, revokeAttestationId, revokeOperationId, revokeDigest);
        const revokeClaims = revokeReserved.rows[0].out.approvedBy;
        const revokeRecordId = revokeClaims[0].approvalRecordId;
        const revokerClient = await pool.connect();
        const finalizerClient = await pool.connect();
        try {
          await revokerClient.query('BEGIN');
          const revokerJwt = { ...validJwtClaims('pg17-revoker-session-00001'), sub: admin2, role: 'authenticated' };
          await revokerClient.query("SELECT set_config('request.jwt.claim.role', 'authenticated', true)");
          await revokerClient.query("SELECT set_config('request.jwt.claim.sub', $1, true)", [admin2]);
          await revokerClient.query("SELECT set_config('request.jwt.claims', $1, true)", [JSON.stringify(revokerJwt)]);
          await revokerClient.query('SET LOCAL ROLE authenticated');
          const revokeResult = await revokerClient.query(
            'SELECT public.revoke_authoritative_custody_approval_authenticated($1, $2) AS out',
            [revokeRecordId, 'PG17 finalization race'],
          );
          assert.equal(revokeResult.rows[0].out, true);
          await finalizerClient.query("SET application_name = 'wayones-pg17-finalizer-race'");
          const finalizationRace = finalizeApprovalSet(finalizerClient, revokeAttestationId, revokeOperationId, revokeDigest, revokeClaims);
          let observedLockWait = false;
          for (let attempt = 0; attempt < 40; attempt += 1) {
            const waitState = await client.query(
              "SELECT count(*)::int AS n FROM pg_catalog.pg_stat_activity WHERE application_name = 'wayones-pg17-finalizer-race' AND wait_event_type = 'Lock'",
            );
            if (waitState.rows[0].n > 0) {
              observedLockWait = true;
              break;
            }
            await new Promise((resolve) => setTimeout(resolve, 25));
          }
          assert.equal(observedLockWait, true, 'finalizer must overlap and wait on the in-flight revocation row lock');
          await revokerClient.query('COMMIT');
          await assert.rejects(() => finalizationRace, /CUSTODY_APPROVAL_FINALIZE_RESERVATION_INVALID/);
        } finally {
          await revokerClient.query('ROLLBACK').catch(() => {});
          revokerClient.release();
          finalizerClient.release();
        }
        const revokedRaceState = await client.query(
          "SELECT revoked_at IS NOT NULL AS revoked, consumed_at IS NOT NULL AS consumed FROM public.custody_operation_approvals WHERE id = $1",
          [revokeRecordId],
        );
        assert.equal(revokedRaceState.rows[0].revoked, true);
        assert.equal(revokedRaceState.rows[0].consumed, false);
        const revokedAttestation = await client.query(
          'SELECT count(*)::int AS n FROM public.custody_policy_attestations WHERE attestation_id = $1',
          [revokeAttestationId],
        );
        assert.equal(revokedAttestation.rows[0].n, 0, 'revoked quorum must not produce a durable attestation');

        // 3D. A failure after artifact insertion rolls back both the artifact and approval consumption.
        const rollbackOperationId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbba7';
        const rollbackDigest = '4'.repeat(64);
        const rollbackAttestationId = 'eeeeeeee-eeee-4eee-8eee-000000000401';
        await seedApprovalOperation(rollbackOperationId, rollbackDigest, 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbba8', 'pg17-rollback-session-0001');
        const rollbackReserved = await consumeApprovalSet(client, rollbackAttestationId, rollbackOperationId, rollbackDigest);
        const rollbackClaims = rollbackReserved.rows[0].out.approvedBy;
        await client.query("CREATE OR REPLACE FUNCTION public.test_fail_custody_approval_consumption() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.consumed_at IS NOT NULL THEN RAISE EXCEPTION 'TEST_APPROVAL_FINALIZE_ABORT'; END IF; RETURN NEW; END; $$");
        await client.query("CREATE TRIGGER trg_test_fail_custody_approval_consumption BEFORE UPDATE ON public.custody_operation_approvals FOR EACH ROW EXECUTE FUNCTION public.test_fail_custody_approval_consumption()");
        await assert.rejects(
          () => finalizeApprovalSet(client, rollbackAttestationId, rollbackOperationId, rollbackDigest, rollbackClaims),
          /TEST_APPROVAL_FINALIZE_ABORT/,
        );
        await client.query('DROP TRIGGER trg_test_fail_custody_approval_consumption ON public.custody_operation_approvals');
        await client.query('DROP FUNCTION public.test_fail_custody_approval_consumption()');
        const rollbackState = await client.query(
          "SELECT count(*) FILTER (WHERE consumed_at IS NOT NULL)::int AS consumed, count(*) FILTER (WHERE reserved_by_attestation_id = $2 AND reservation_expires_at > now())::int AS reserved FROM public.custody_operation_approvals WHERE operation_id = $1",
          [rollbackOperationId, rollbackAttestationId],
        );
        assert.equal(rollbackState.rows[0].consumed, 0);
        assert.equal(rollbackState.rows[0].reserved, 1);
        const rolledBackArtifact = await client.query(
          'SELECT count(*)::int AS n FROM public.custody_policy_attestations WHERE attestation_id = $1',
          [rollbackAttestationId],
        );
        assert.equal(rolledBackArtifact.rows[0].n, 0, 'failed finalization must roll back the inserted signed artifact');

        // 3E. Simulate a lost application acknowledgement: discard the committed RPC response and recover the exact artifact.
        const recoveryOperationId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbba9';
        const recoveryDigest = '5'.repeat(64);
        const recoveryAttestationId = 'eeeeeeee-eeee-4eee-8eee-000000000501';
        await seedApprovalOperation(recoveryOperationId, recoveryDigest, 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbaa', 'pg17-recovery-session-0001');
        const recoveryReserved = await consumeApprovalSet(client, recoveryAttestationId, recoveryOperationId, recoveryDigest);
        const recoveryClaims = recoveryReserved.rows[0].out.approvedBy;
        const recoveryPayload = buildApprovalPayload(recoveryAttestationId, recoveryOperationId, recoveryDigest, recoveryClaims);
        await finalizeApprovalSet(client, recoveryAttestationId, recoveryOperationId, recoveryDigest, recoveryClaims, recoveryPayload);
        // The caller intentionally ignores the finalizer response, as if its acknowledgement were lost.
        const recoveredArtifact = await withRole(client, 'service_role', '', () => client.query(
          'SELECT public.get_authoritative_custody_policy_attestation($1) AS out',
          [recoveryAttestationId],
        ));
        assert.deepEqual(recoveredArtifact.rows[0].out.payload, recoveryPayload);
        assert.equal(recoveredArtifact.rows[0].out.signatureHex, 'a'.repeat(128));
        const recoveredConsumption = await client.query(
          'SELECT count(*)::int AS n FROM public.custody_operation_approvals WHERE operation_id = $1 AND consumed_by_attestation_id = $2 AND consumed_at IS NOT NULL',
          [recoveryOperationId, recoveryAttestationId],
        );
        assert.equal(recoveredConsumption.rows[0].n, 1);

        // Second consume on already-consumed approvals fails closed!
        await assert.rejects(
          () => withRole(client, 'service_role', '', () => client.query(
            `SELECT public.consume_authoritative_custody_approvals(
              'eeeeeeee-eeee-4eee-8eee-000000000003', '${withdrawalOpId}', 'WITHDRAWAL', $1, $2, 'USDT', 'ERC20',
              '0xdAC17F958D2ee523a2206206994597C13D831ec7', '0x1111111111111111111111111111111111111111',
              $3, '1000000', '50000', 2500
            )`,
            [digest1, userA, destEth],
          )),
          /POLICY_ATTESTOR_AUTHORITATIVE_APPROVALS_INSUFFICIENT:required_2_matched_0/,
        );

        // 4. Null attestation ID / expired intent rejected at DB boundary
        await assert.rejects(
          () =>
            client.query(
              `SELECT public.reserve_custody_signer_operation_v2(
                'req-no-att', 'wd:no-att', 'idem-no-att', 'WITHDRAWAL', $1, 'ERC20', 'USDT',
                '0xdAC17F958D2ee523a2206206994597C13D831ec7', '0x1111111111111111111111111111111111111111',
                $2, '1000000', '50000', $3, 'wayones-main-k1', 'wayones_dkls23_0.6.2_gateway',
                'pubaml-ref-valid-1', now() + interval '10 minutes', 'sess-no-att', 2::smallint,
                NULL, NULL
              )`,
              [userA, destEth, digest1],
            ),
          /CUSTODY_SIGNER_ATTESTATION_REQUIRED/,
        );

        // 5. Valid v2 reservation -> quorum check -> SIGNED -> exact-byte IDEMPOTENT_REPLAY
        const v2Res = await withRole(client, 'service_role', '', () => client.query(
          `SELECT public.reserve_custody_signer_operation_v2(
            'req-pg-v2-1', '${withdrawalOpId}', 'idem-pg-v2-1', 'WITHDRAWAL', $1, 'ERC20', 'USDT',
            '0xdAC17F958D2ee523a2206206994597C13D831ec7', '0x1111111111111111111111111111111111111111',
            $2, '1000000', '50000', $3, 'wayones-main-k1', 'wayones_dkls23_0.6.2_gateway',
            'pubaml-ref-valid-1', now() + interval '10 minutes', 'sess-v2-1', 2::smallint,
            'att-pg17-unique-0001', 'attestor-k1'
          ) AS out`,
          [userA, destEth, digest1],
        ));
        const opRowId = v2Res.rows[0].out.id;
        assert.equal(v2Res.rows[0].out.outcome, 'RESERVED');

        await assert.rejects(
          () => withRole(client, 'service_role', '', () =>
            client.query(
              "UPDATE public.custody_signer_operations SET status = 'SIGNED' WHERE id = $1",
              [opRowId],
            ),
          ),
          /permission denied/i,
        );

        await assert.rejects(
          () =>
            client.query(
              "SELECT public.record_custody_signer_outcome($1::uuid, 'SIGNED', $2, $3, 'sess-v2-1', ARRAY[1]::smallint[], NULL)",
              [opRowId, '0x' + 'c'.repeat(64), 'd'.repeat(64)],
            ),
          /CUSTODY_SIGNER_QUORUM_NOT_MET/,
        );

        const txHash1 = '0x' + 'e'.repeat(64);
        await withRole(client, 'service_role', '', () => client.query(
          "SELECT public.record_custody_signer_outcome($1::uuid, 'SIGNED', $2, $3, 'sess-v2-1', ARRAY[1, 3]::smallint[], NULL)",
          [opRowId, txHash1, 'f'.repeat(64)],
        ));

        await assert.rejects(() => withRole(client, 'service_role', '', () => client.query("SELECT public.record_custody_signer_outcome($1::uuid, 'SIGNED', $2, $3, 'sess-v2-1', ARRAY[1, 3]::smallint[], NULL)", [opRowId, txHash1, 'f'.repeat(64)])), /CUSTODY_SIGNER_TRANSITION_NOT_ALLOWED/);
        await assert.rejects(() => withRole(client, 'service_role', '', () => client.query("SELECT public.record_custody_signer_outcome($1::uuid, 'CONFIRMED', NULL, NULL, NULL, NULL, NULL)", [opRowId])), /CUSTODY_SIGNER_TRANSITION_NOT_ALLOWED/);
        await assert.rejects(() => withRole(client, 'service_role', '', () => client.query("SELECT public.record_custody_signer_outcome($1::uuid, 'BROADCASTED', $2, NULL, NULL, NULL, NULL)", [opRowId, '0x' + 'a'.repeat(64)])), /CUSTODY_SIGNER_TX_HASH_IMMUTABLE/);
        await withRole(client, 'service_role', '', () => client.query("SELECT public.record_custody_signer_outcome($1::uuid, 'BROADCASTED', $2, NULL, NULL, NULL, NULL)", [opRowId, txHash1]));
        await withRole(client, 'service_role', '', () => client.query("SELECT public.record_custody_signer_outcome($1::uuid, 'CONFIRMED', $2, NULL, NULL, NULL, NULL)", [opRowId, txHash1]));
        await assert.rejects(() => withRole(client, 'service_role', '', () => client.query("SELECT public.record_custody_signer_outcome($1::uuid, 'BROADCASTED', NULL, NULL, NULL, NULL, NULL)", [opRowId])), /CUSTODY_SIGNER_TRANSITION_NOT_ALLOWED/);
        // The append-only custody audit must reject direct UPDATE and DELETE,
        // including when the caller is the database owner.
        await assert.rejects(
          () => client.query(
            "UPDATE public.custody_signer_audit_events SET reason = 'tampered' WHERE operation_row_id = $1",
            [opRowId],
          ),
          /CUSTODY_SIGNER_AUDIT_IMMUTABLE/,
        );
        await assert.rejects(
          () => client.query(
            "DELETE FROM public.custody_signer_audit_events WHERE operation_row_id = $1",
            [opRowId],
          ),
          /CUSTODY_SIGNER_AUDIT_IMMUTABLE/,
        );

        const replayRes = await withRole(client, 'service_role', '', () => client.query(
          `SELECT public.reserve_custody_signer_operation_v2(
            'req-pg-v2-retry', '${withdrawalOpId}', 'idem-pg-v2-1', 'WITHDRAWAL', $1, 'ERC20', 'USDT',
            '0xdAC17F958D2ee523a2206206994597C13D831ec7', '0x1111111111111111111111111111111111111111',
            $2, '1000000', '50000', $3, 'wayones-main-k1', 'wayones_dkls23_0.6.2_gateway',
            'pubaml-ref-valid-1', now() + interval '10 minutes', 'sess-v2-retry', 2::smallint,
            'att-pg17-unique-0001-unused', 'attestor-k1'
          ) AS out`,
          [userA, destEth, digest1],
        ));
        assert.equal(replayRes.rows[0].out.outcome, 'IDEMPOTENT_REPLAY');
        assert.equal(replayRes.rows[0].out.tx_hash, txHash1);

        // 6. Interrupted RESERVED expiration -> retire_interrupted_custody_signer_operations -> safe reauthorization!
        const staleRes = await client.query(
          `SELECT public.reserve_custody_signer_operation_v2(
            'req-pg-stale-1', 'wd:pg:reauth', 'idem-pg-stale-1', 'WITHDRAWAL', $1, 'ERC20', 'USDT',
            '0xdAC17F958D2ee523a2206206994597C13D831ec7', '0x1111111111111111111111111111111111111111',
            $2, '1000000', '50000', $3, 'wayones-main-k1', 'wayones_dkls23_0.6.2_gateway',
            'pubaml-ref-valid-1', now() + interval '5 minutes', 'sess-stale-1', 2::smallint,
            'att-pg17-stale-0001', 'attestor-k1'
          ) AS out`,
          [userA, destEth, '7'.repeat(64)],
        );
        const staleId = staleRes.rows[0].out.id;
        await assert.rejects(() => withRole(client, 'service_role', '', () => client.query("SELECT public.record_custody_signer_outcome($1::uuid, 'SIGNED', $2, $3, 'sess-stale-1', ARRAY[1, 1]::smallint[], NULL)", [staleId, '0x' + 'a'.repeat(64), 'b'.repeat(64)])), /CUSTODY_SIGNER_PEER_SET_INVALID/);
        await assert.rejects(() => withRole(client, 'service_role', '', () => client.query("SELECT public.record_custody_signer_outcome($1::uuid, 'SIGNED', $2, NULL, 'sess-stale-1', ARRAY[1, 3]::smallint[], NULL)", [staleId, '0x' + 'a'.repeat(64)])), /CUSTODY_SIGNER_SIGNED_EVIDENCE_INCOMPLETE/);

        await client.query(
          "UPDATE public.custody_signer_operations SET expires_at = now() - interval '1 minute' WHERE id = $1",
          [staleId],
        );
        const retiredCount = await client.query(
          "SELECT public.retire_interrupted_custody_signer_operations('wd:pg:reauth') AS cnt",
        );
        assert.equal(Number(retiredCount.rows[0].cnt), 1);

        // Reauthorizing with a fresh expiry/digest/idempotencyKey/attestationId succeeds!
        const reauthRes = await client.query(
          `SELECT public.reserve_custody_signer_operation_v2(
            'req-pg-reauth-2', 'wd:pg:reauth', 'idem-pg-reauth-2', 'WITHDRAWAL', $1, 'ERC20', 'USDT',
            '0xdAC17F958D2ee523a2206206994597C13D831ec7', '0x1111111111111111111111111111111111111111',
            $2, '1000000', '50000', $3, 'wayones-main-k1', 'wayones_dkls23_0.6.2_gateway',
            'pubaml-ref-valid-1', now() + interval '10 minutes', 'sess-reauth-2', 2::smallint,
            'att-pg17-reauth-0002', 'attestor-k1'
          ) AS out`,
          [userA, destEth, '6'.repeat(64)],
        );
        assert.equal(reauthRes.rows[0].out.outcome, 'RESERVED');

        // 7. Roll back executable authorization features without deleting or rewriting evidence.
        const evidenceBeforeRollback = await client.query(
          "SELECT (SELECT count(*) FROM public.custody_signer_audit_events) AS audit_count, (SELECT count(*) FROM public.custody_operation_approvals) AS approval_count, (SELECT count(*) FROM public.custody_policy_attestor_requests) AS replay_count",
        );
        const rollbackSql = readFileSync(
          join(process.cwd(), 'supabase/rollbacks/20261219110000_120000_custody_rollback.sql'),
          'utf8',
        );
        await client.query(rollbackSql);
        const regCheck = await client.query(
          "SELECT pg_catalog.to_regclass('public.custody_operation_approvals') AS app_tbl, pg_catalog.to_regclass('public.custody_policy_attestor_requests') AS replay_tbl, pg_catalog.to_regprocedure('public.check_custody_signer_durable_state_ready()') AS ready_fn",
        );
        assert.notEqual(regCheck.rows[0].app_tbl, null);
        assert.notEqual(regCheck.rows[0].replay_tbl, null);
        assert.equal(regCheck.rows[0].ready_fn, null);

        const evidenceAfterRollback = await client.query(
          "SELECT (SELECT count(*) FROM public.custody_signer_audit_events) AS audit_count, (SELECT count(*) FROM public.custody_operation_approvals) AS approval_count, (SELECT count(*) FROM public.custody_policy_attestor_requests) AS replay_count",
        );
        assert.deepEqual(evidenceAfterRollback.rows[0], evidenceBeforeRollback.rows[0]);
        const archivedApprovalPrivileges = await client.query(
          "SELECT has_table_privilege('service_role', 'public.custody_operation_approvals', 'SELECT') AS can_read, has_table_privilege('service_role', 'public.custody_operation_approvals', 'INSERT') AS can_insert, has_table_privilege('service_role', 'public.custody_operation_approvals', 'UPDATE') AS can_update, has_table_privilege('service_role', 'public.custody_operation_approvals', 'DELETE') AS can_delete",
        );
        assert.equal(archivedApprovalPrivileges.rows[0].can_read, true);
        assert.equal(archivedApprovalPrivileges.rows[0].can_insert, false);
        assert.equal(archivedApprovalPrivileges.rows[0].can_update, false);
        assert.equal(archivedApprovalPrivileges.rows[0].can_delete, false);
        const auditTriggerAfterRollback = await client.query(
          "SELECT t.tgenabled FROM pg_catalog.pg_trigger t WHERE t.tgrelid = 'public.custody_signer_audit_events'::regclass AND t.tgname = 'trg_prevent_custody_signer_audit_mutation' AND NOT t.tgisinternal",
        );
        assert.equal(auditTriggerAfterRollback.rows[0].tgenabled, 'O');

        // Re-apply forward migrations cleanly
        await pool.query('INSERT INTO public.support_admin_grants(user_id, is_enabled) VALUES ($1, true) ON CONFLICT (user_id) DO UPDATE SET is_enabled = EXCLUDED.is_enabled', [supportAdmin]);

      for (const relPath of [
          'supabase/migrations/20261219110000_custody_signer_strict_recovery.sql',
          'supabase/migrations/20261219120000_custody_authoritative_approvals.sql',
          'supabase/migrations/20261219130000_custody_approval_authenticated_boundary.sql',
          'supabase/migrations/20261219140000_custody_authoritative_withdrawal_limits.sql',
          'supabase/migrations/20261219150000_custody_atomic_withdrawal_approval_policy.sql',
          'supabase/migrations/20261219160000_custody_durable_attestor_replay.sql',
          'supabase/migrations/20261220240000_lock_custody_signer_state_writes_to_rpcs.sql',
          'supabase/migrations/20261220330000_enforce_monotonic_custody_signer_transitions.sql',
          'supabase/migrations/20261220340000_serialize_custody_approval_consumption.sql',
          'supabase/migrations/20261220350000_two_phase_custody_approval_reservations.sql',
          'supabase/migrations/20261220134610_harden_custody_approval_authenticated_search_path.sql',
        'supabase/migrations/20261220134929_index_custody_approval_actor_foreign_keys.sql',
        ]) {
          await client.query(readFileSync(join(process.cwd(), relPath), 'utf8'));
        }
        const withdrawalBindingMigration = readFileSync(
          join(process.cwd(), 'supabase/migrations/20261222174221_custody_signer_withdrawal_kyt_reservation_guard.sql'),
          'utf8',
        );
        await client.query(withdrawalBindingMigration);
        await client.query(withdrawalBindingMigration); // idempotency and postflight
        const reWithdrawalKytReady = await client.query('SELECT public.check_custody_signer_withdrawal_kyt_binding_ready() AS out');
        assert.equal(reWithdrawalKytReady.rows[0].out.ready, true);
        assert.equal(reWithdrawalKytReady.rows[0].out.trigger, true);
        assert.equal(reWithdrawalKytReady.rows[0].out.function, true);
        const reReady = await client.query('SELECT public.check_custody_signer_durable_state_ready() AS out');
        assert.equal(reReady.rows[0].out.ready, true);
      } finally {
        client.release();
      }
    } finally {
      await pool.end().catch(() => {});
      if (pgProc && pgProc.exitCode === null) {
        try {
          execFileSync(PG_CTL_BIN, ['-D', clusterDir, 'stop', '-m', 'immediate'], {
            stdio: 'ignore',
          });
        } catch {
          pgProc.kill('SIGKILL');
        }
      }
      rmSync(clusterDir, { recursive: true, force: true });
    }
  },
);
