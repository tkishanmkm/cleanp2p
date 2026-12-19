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
          is_minor_restricted boolean DEFAULT false
        );`,
        'CREATE TABLE public.app_admins (user_id uuid PRIMARY KEY REFERENCES auth.users(id));',
        'CREATE TABLE public.platform_settings (id int PRIMARY KEY DEFAULT 1, withdrawal_approval_threshold_usd numeric NOT NULL DEFAULT 2000.00);',
        'INSERT INTO public.platform_settings (id, withdrawal_approval_threshold_usd) VALUES (1, 2000.00);',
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
      ]) {
        const sql = readFileSync(join(process.cwd(), relPath), 'utf8');
        await pool.query(sql);
        await pool.query(sql); // verify idempotency
      }

      const client = await pool.connect();
      try {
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
        await assert.rejects(
          () =>
            client.query(
              `SELECT public.record_authoritative_custody_approval(
                'wd:pg:v2-1', 'WITHDRAWAL', $1, $2, $2, 'USDT', 'ERC20',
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
                'wd:pg:v2-1', 'WITHDRAWAL', $1, $2, $3, 'USDT', 'ERC20',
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
                'wd:pg:v2-1', 'WITHDRAWAL', $1, $2, $3, 'USDT', 'ERC20',
                '0xdAC17F958D2ee523a2206206994597C13D831ec7', '0x1111111111111111111111111111111111111111',
                $4, '1000000', '50000', now() - interval '1 minute', 'admin_2fa_hmac_session', $5
              )`,
              [digest1, userA, suspendedAdmin, destEth, '1'.repeat(64)],
            ),
          /CUSTODY_APPROVAL_ADMIN_NOT_ACTIVE/,
        );

        await client.query(
          `SELECT public.record_authoritative_custody_approval(
            'wd:pg:v2-1', 'WITHDRAWAL', $1, $2, $3, 'USDT', 'ERC20',
            '0xdAC17F958D2ee523a2206206994597C13D831ec7', '0x1111111111111111111111111111111111111111',
            $4, '1000000', '50000', now() - interval '1 minute', 'admin_2fa_hmac_session', $5
          )`,
          [digest1, userA, admin1, destEth, '1'.repeat(64)],
        );

        // Dual approval ($2500 >= $2000) rejects with only 1 admin
        await assert.rejects(
          () =>
            client.query(
              `SELECT public.consume_authoritative_custody_approvals(
                'att-high-1', 'wd:pg:v2-1', 'WITHDRAWAL', $1, $2, 'USDT', 'ERC20',
                '0xdAC17F958D2ee523a2206206994597C13D831ec7', '0x1111111111111111111111111111111111111111',
                $3, '1000000', '50000', 2500
              )`,
              [digest1, userA, destEth],
            ),
          /POLICY_ATTESTOR_AUTHORITATIVE_APPROVALS_INSUFFICIENT:required_2_matched_1/,
        );

        // Add second active admin -> dual approval succeeds and consumes atomically
        await client.query(
          `SELECT public.record_authoritative_custody_approval(
            'wd:pg:v2-1', 'WITHDRAWAL', $1, $2, $3, 'USDT', 'ERC20',
            '0xdAC17F958D2ee523a2206206994597C13D831ec7', '0x1111111111111111111111111111111111111111',
            $4, '1000000', '50000', now() - interval '1 minute', 'supabase_aal2_jwt', $5
          )`,
          [digest1, userA, admin2, destEth, '2'.repeat(64)],
        );

        const consumed = await client.query(
          `SELECT public.consume_authoritative_custody_approvals(
            'att-high-2', 'wd:pg:v2-1', 'WITHDRAWAL', $1, $2, 'USDT', 'ERC20',
            '0xdAC17F958D2ee523a2206206994597C13D831ec7', '0x1111111111111111111111111111111111111111',
            $3, '1000000', '50000', 2500
          ) AS out`,
          [digest1, userA, destEth],
        );
        assert.equal(consumed.rows[0].out.approvalsRequired, 2);
        assert.equal(consumed.rows[0].out.approvedBy.length, 2);

        // Second consume on already-consumed approvals fails closed!
        await assert.rejects(
          () =>
            client.query(
              `SELECT public.consume_authoritative_custody_approvals(
                'att-high-3', 'wd:pg:v2-1', 'WITHDRAWAL', $1, $2, 'USDT', 'ERC20',
                '0xdAC17F958D2ee523a2206206994597C13D831ec7', '0x1111111111111111111111111111111111111111',
                $3, '1000000', '50000', 2500
              )`,
              [digest1, userA, destEth],
            ),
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
            'req-pg-v2-1', 'wd:pg:v2-1', 'idem-pg-v2-1', 'WITHDRAWAL', $1, 'ERC20', 'USDT',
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
            'req-pg-v2-retry', 'wd:pg:v2-1', 'idem-pg-v2-1', 'WITHDRAWAL', $1, 'ERC20', 'USDT',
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
