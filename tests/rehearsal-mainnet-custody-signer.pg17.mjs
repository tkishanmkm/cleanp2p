import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';

const IS_WIN = process.platform === 'win32';
const PG_BIN =
  process.env.PG17_BIN ||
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
      ]) {
        const sql = readFileSync(join(process.cwd(), relPath), 'utf8');
        await pool.query(sql);
        await pool.query(sql); // verify idempotency
      }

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
            has_function_privilege('service_role', 'public.consume_authoritative_custody_approvals(text,text,text,text,uuid,text,text,text,text,text,text,text,numeric)', 'EXECUTE') AS can_consume
        `);
        assert.equal(approvalPrivileges.rows[0].can_select, true);
        assert.equal(approvalPrivileges.rows[0].can_insert, false);
        assert.equal(approvalPrivileges.rows[0].can_update, false);
        assert.equal(approvalPrivileges.rows[0].can_record, false);
        assert.equal(approvalPrivileges.rows[0].can_revoke, false);
        assert.equal(approvalPrivileges.rows[0].can_consume, true);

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
              'att-high-1', '${withdrawalOpId}', 'WITHDRAWAL', $1, $2, 'USDT', 'ERC20',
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

        const consumed = await withRole(client, 'service_role', '', () => client.query(
          `SELECT public.consume_authoritative_custody_approvals(
            'att-high-2', '${withdrawalOpId}', 'WITHDRAWAL', $1, $2, 'USDT', 'ERC20',
            '0xdAC17F958D2ee523a2206206994597C13D831ec7', '0x1111111111111111111111111111111111111111',
            $3, '1000000', '50000', 2500
          ) AS out`,
          [digest1, userA, destEth],
        ));
        assert.equal(consumed.rows[0].out.approvalsRequired, 2);
        assert.equal(consumed.rows[0].out.approvedBy.length, 2);

        // Second consume on already-consumed approvals fails closed!
        await assert.rejects(
          () => withRole(client, 'service_role', '', () => client.query(
            `SELECT public.consume_authoritative_custody_approvals(
              'att-high-3', '${withdrawalOpId}', 'WITHDRAWAL', $1, $2, 'USDT', 'ERC20',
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
        const v2Res = await client.query(
          `SELECT public.reserve_custody_signer_operation_v2(
            'req-pg-v2-1', '${withdrawalOpId}', 'idem-pg-v2-1', 'WITHDRAWAL', $1, 'ERC20', 'USDT',
            '0xdAC17F958D2ee523a2206206994597C13D831ec7', '0x1111111111111111111111111111111111111111',
            $2, '1000000', '50000', $3, 'wayones-main-k1', 'wayones_dkls23_0.6.2_gateway',
            'pubaml-ref-valid-1', now() + interval '10 minutes', 'sess-v2-1', 2::smallint,
            'att-pg17-unique-0001', 'attestor-k1'
          ) AS out`,
          [userA, destEth, digest1],
        );
        const opRowId = v2Res.rows[0].out.id;
        assert.equal(v2Res.rows[0].out.outcome, 'RESERVED');

        await assert.rejects(
          () =>
            client.query(
              "SELECT public.record_custody_signer_outcome($1::uuid, 'SIGNED', $2, $3, 'sess-v2-1', ARRAY[1]::smallint[], NULL)",
              [opRowId, '0x' + 'c'.repeat(64), 'd'.repeat(64)],
            ),
          /CUSTODY_SIGNER_QUORUM_NOT_MET/,
        );

        const txHash1 = '0x' + 'e'.repeat(64);
        await client.query(
          "SELECT public.record_custody_signer_outcome($1::uuid, 'SIGNED', $2, $3, 'sess-v2-1', ARRAY[1, 3]::smallint[], NULL)",
          [opRowId, txHash1, 'f'.repeat(64)],
        );

        const replayRes = await client.query(
          `SELECT public.reserve_custody_signer_operation_v2(
            'req-pg-v2-retry', '${withdrawalOpId}', 'idem-pg-v2-1', 'WITHDRAWAL', $1, 'ERC20', 'USDT',
            '0xdAC17F958D2ee523a2206206994597C13D831ec7', '0x1111111111111111111111111111111111111111',
            $2, '1000000', '50000', $3, 'wayones-main-k1', 'wayones_dkls23_0.6.2_gateway',
            'pubaml-ref-valid-1', now() + interval '10 minutes', 'sess-v2-retry', 2::smallint,
            'att-pg17-unique-0001-unused', 'attestor-k1'
          ) AS out`,
          [userA, destEth, digest1],
        );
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

        // 7. Verify safe rollback + re-apply of 20261219110000 & 20261219120000!
        const rollbackSql = readFileSync(
          join(process.cwd(), 'supabase/rollbacks/20261219110000_120000_custody_rollback.sql'),
          'utf8',
        );
        await client.query(rollbackSql);
        const regCheck = await client.query(
          "SELECT pg_catalog.to_regclass('public.custody_operation_approvals') AS app_tbl, pg_catalog.to_regprocedure('public.check_custody_signer_durable_state_ready()') AS ready_fn",
        );
        assert.equal(regCheck.rows[0].app_tbl, null);
        assert.equal(regCheck.rows[0].ready_fn, null);

        // Re-apply forward migrations cleanly
        for (const relPath of [
          'supabase/migrations/20261219110000_custody_signer_strict_recovery.sql',
          'supabase/migrations/20261219120000_custody_authoritative_approvals.sql',
          'supabase/migrations/20261219130000_custody_approval_authenticated_boundary.sql',
          'supabase/migrations/20261219140000_custody_authoritative_withdrawal_limits.sql',
          'supabase/migrations/20261219150000_custody_atomic_withdrawal_approval_policy.sql',
        'supabase/migrations/20261219160000_custody_durable_attestor_replay.sql',
        ]) {
          await client.query(readFileSync(join(process.cwd(), relPath), 'utf8'));
        }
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
