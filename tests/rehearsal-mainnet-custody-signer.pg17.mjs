import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';

const PG_BIN = 'C:\\Program Files\\PostgreSQL\\17\\bin';
const HAS_PG17 =
  existsSync(join(PG_BIN, 'initdb.exe')) && existsSync(join(PG_BIN, 'pg_isready.exe'));
const IS_ADMINISTRATOR =
  process.platform === 'win32' &&
  (() => {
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
  })();

const SKIP_REASON = !HAS_PG17
  ? 'PostgreSQL 17 local binaries are unavailable.'
  : IS_ADMINISTRATOR
    ? 'Run under a standard non-admin Windows identity.'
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
  'disposable PostgreSQL 17: 20261219100000 custody signer durable reservation, idempotent replay, immutable audit, quorum check, and RLS',
  { skip: SKIP_REASON },
  async () => {
    const clusterDir = mkdtempSync(join(tmpdir(), 'wayones-signer-durable-pg17-'));
    const port = 62300 + (process.pid % 600);
    const host = '127.0.0.1';
    let pgProc = null;
    let startupError = '';
    const pool = new pg.Pool({ host, port, user: 'postgres', database: 'postgres' });

    const userA = '11111111-1111-4111-8111-111111111111';
    const destEth = '0x7777777777777777777777777777777777777777';

    try {
      execFileSync(
        join(PG_BIN, 'initdb.exe'),
        ['-D', clusterDir, '-U', 'postgres', '-A', 'trust', '--encoding=UTF8', '--locale=C'],
        { stdio: 'ignore' },
      );
      pgProc = spawn(
        join(PG_BIN, 'postgres.exe'),
        ['-D', clusterDir, '-p', String(port), '-h', host],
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
          execFileSync(join(PG_BIN, 'pg_isready.exe'), ['-h', host, '-p', String(port), '-U', 'postgres'], {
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
        'CREATE TABLE auth.users (id uuid PRIMARY KEY);',
        "CREATE TABLE public.assets (code text PRIMARY KEY, name text NOT NULL, decimals integer NOT NULL, is_enabled boolean NOT NULL DEFAULT true, created_at timestamptz NOT NULL DEFAULT now());",
        "CREATE TABLE public.deposits (id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES auth.users(id), chain text NOT NULL, token_symbol text NOT NULL, tx_hash text NOT NULL, amount numeric NOT NULL, from_address text NOT NULL, to_address text, status text, output_index integer NOT NULL DEFAULT 0, block_number bigint, asset text NOT NULL DEFAULT 'USDT', created_at timestamptz NOT NULL DEFAULT now());",
        "CREATE TABLE public.onchain_deposits (id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES auth.users(id), tx_hash text NOT NULL, network text NOT NULL, asset_symbol text NOT NULL, address text NOT NULL, amount numeric NOT NULL, status text NOT NULL DEFAULT 'PENDING', output_index integer NOT NULL DEFAULT 0, to_address text, block_number bigint, asset text NOT NULL DEFAULT 'USDT');",
      ].join('\n'));

      await pool.query('INSERT INTO auth.users(id) VALUES ($1)', [userA]);

      for (const relPath of [
        'supabase/migrations/20261216100000_create_asset_networks_canonical_registry.sql',
        'supabase/migrations/20261217130000_publicaml_kyt_audit_and_deposit_credit_gate.sql',
        'supabase/migrations/20261218130000_kyt_evidence_audit_and_signer_intent_binding.sql',
        'supabase/migrations/20261219100000_custody_signer_durable_state.sql',
        'supabase/migrations/20261219110000_custody_signer_strict_recovery.sql',
      ]) {
        const sql = readFileSync(join(process.cwd(), relPath), 'utf8');
        await pool.query(sql);
        await pool.query(sql); // verify idempotency
      }

      const client = await pool.connect();
      try {
        // 1. Verify RLS & privilege isolation on custody_signer_audit_events and new RPCs
        const rlsCheck = await client.query(
          "SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid='public.custody_signer_audit_events'::regclass",
        );
        assert.equal(rlsCheck.rows[0]?.relrowsecurity, true);
        assert.equal(rlsCheck.rows[0]?.relforcerowsecurity, true);

        await assert.rejects(
          () => withRole(client, 'anon', '', () => client.query('SELECT * FROM public.custody_signer_audit_events')),
          /permission denied/i,
        );
        await assert.rejects(
          () => withRole(client, 'authenticated', userA, () => client.query('SELECT * FROM public.custody_signer_audit_events')),
          /permission denied/i,
        );

        // Insert approved fresh KYT screening row with screening_reference
        const kytApprovedId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1';
        await client.query(
          `INSERT INTO public.onchain_kyt_screenings (
            id, operation_type, operation_id, user_id, direction, network_code, asset_code,
            counterparty_addresses, provider_name, decision, canonical_outcome, screening_reference,
            risk_score, reason_codes, evaluated_at, expires_at
          ) VALUES (
            $1, 'withdrawal', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb9', $2, 'withdrawal', 'ERC20', 'USDT',
            ARRAY[$3], 'publicaml', 'APPROVED', 'APPROVED', 'pubaml-ref-valid-1',
            5, ARRAY['CLEAN'], now() - interval '1 minute', now() + interval '10 minutes'
          )`,
          [kytApprovedId, userA, destEth],
        );

        // 2. Reserve operation using screening_reference (tests ::text cast resolution without uuid/text errors)
        const digest1 = 'a'.repeat(64);
        const resReserve = await client.query(
          `SELECT public.reserve_custody_signer_operation(
            'req-pg-1', 'wd:pg:1', 'idem-pg-1', 'WITHDRAWAL', $1, 'ERC20', 'USDT',
            '0xdAC17F958D2ee523a2206206994597C13D831ec7', '0x1111111111111111111111111111111111111111',
            $2, '1000000', '50000', $3, 'wayones-main-k1', 'wayones_dkls23_0.6.2_gateway',
            'pubaml-ref-valid-1', now() + interval '10 minutes', 'sess-1', 2::smallint
          ) AS out`,
          [userA, destEth, digest1],
        );
        const reserved = resReserve.rows[0].out;
        assert.equal(reserved.outcome, 'RESERVED');
        assert.equal(reserved.kyt_screening_id, kytApprovedId);

        // 3. In-flight second reservation with same idempotency_key must fail with CUSTODY_SIGNER_IN_FLIGHT
        await assert.rejects(
          () =>
            client.query(
              `SELECT public.reserve_custody_signer_operation(
                'req-pg-1b', 'wd:pg:1', 'idem-pg-1', 'WITHDRAWAL', $1, 'ERC20', 'USDT',
                '0xdAC17F958D2ee523a2206206994597C13D831ec7', '0x1111111111111111111111111111111111111111',
                $2, '1000000', '50000', $3, 'wayones-main-k1', 'wayones_dkls23_0.6.2_gateway',
                'pubaml-ref-valid-1', now() + interval '10 minutes', 'sess-1b', 2::smallint
              )`,
              [userA, destEth, digest1],
            ),
          /CUSTODY_SIGNER_IN_FLIGHT/,
        );

        // 4. Attempting to mark SIGNED with < 2 peers fails closed (CUSTODY_SIGNER_QUORUM_NOT_MET)
        await assert.rejects(
          () =>
            client.query(
              "SELECT public.record_custody_signer_outcome($1::uuid, 'SIGNED', $2, $3, 'sess-1', ARRAY[1]::smallint[], NULL)",
              [reserved.id, '0x' + 'c'.repeat(64), 'd'.repeat(64)],
            ),
          /CUSTODY_SIGNER_QUORUM_NOT_MET/,
        );

        // 5. Mark SIGNED with 2-of-3 peers [1, 3]
        const txHash1 = '0x' + 'e'.repeat(64);
        const envSha1 = 'f'.repeat(64);
        const outcomeRes = await client.query(
          "SELECT public.record_custody_signer_outcome($1::uuid, 'SIGNED', $2, $3, 'sess-1', ARRAY[1, 3]::smallint[], NULL) AS out",
          [reserved.id, txHash1, envSha1],
        );
        assert.equal(outcomeRes.rows[0].out.status, 'SIGNED');

        // 6. Terminal state locked: cannot downgrade SIGNED -> FAILED
        await assert.rejects(
          () =>
            client.query(
              "SELECT public.record_custody_signer_outcome($1::uuid, 'FAILED', NULL, NULL, NULL, NULL, 'tamper')",
              [reserved.id],
            ),
          /CUSTODY_SIGNER_TERMINAL_STATE_LOCKED/,
        );

        // 7. Idempotent retry with same idempotency_key + same digest returns IDEMPOTENT_REPLAY without re-signing
        const replayRes = await client.query(
          `SELECT public.reserve_custody_signer_operation(
            'req-pg-retry-2', 'wd:pg:1', 'idem-pg-1', 'WITHDRAWAL', $1, 'ERC20', 'USDT',
            '0xdAC17F958D2ee523a2206206994597C13D831ec7', '0x1111111111111111111111111111111111111111',
            $2, '1000000', '50000', $3, 'wayones-main-k1', 'wayones_dkls23_0.6.2_gateway',
            'pubaml-ref-valid-1', now() + interval '10 minutes', 'sess-2', 2::smallint
          ) AS out`,
          [userA, destEth, digest1],
        );
        assert.equal(replayRes.rows[0].out.outcome, 'IDEMPOTENT_REPLAY');
        assert.equal(replayRes.rows[0].out.tx_hash, txHash1);

        // 8. Idempotency digest conflict rejected
        await assert.rejects(
          () =>
            client.query(
              `SELECT public.reserve_custody_signer_operation(
                'req-pg-conf-3', 'wd:pg:1', 'idem-pg-1', 'WITHDRAWAL', $1, 'ERC20', 'USDT',
                '0xdAC17F958D2ee523a2206206994597C13D831ec7', '0x1111111111111111111111111111111111111111',
                $2, '1000000', '50000', $3, 'wayones-main-k1', 'wayones_dkls23_0.6.2_gateway',
                'pubaml-ref-valid-1', now() + interval '10 minutes', 'sess-3', 2::smallint
              )`,
              [userA, destEth, '9'.repeat(64)],
            ),
          /CUSTODY_SIGNER_IDEMPOTENCY_CONFLICT/,
        );

        // 9. LTC blocked by guard trigger even through RPC
        await assert.rejects(
          () =>
            client.query(
              `SELECT public.reserve_custody_signer_operation(
                'req-pg-ltc', 'wd:pg:ltc', 'idem-pg-ltc', 'WITHDRAWAL', $1, 'LTC', 'LTC',
                NULL, 'ltc1qsrc', 'ltc1qdest', '10000', '1000', $2, 'wayones-main-k1',
                'wayones_dkls23_0.6.2_gateway', $3, now() + interval '10 minutes', 'sess-ltc', 2::smallint
              )`,
              [userA, '8'.repeat(64), kytApprovedId],
            ),
          /LTC_CUSTODY_SIGNING_DISABLED/,
        );

        // 10. Audit events recorded (RESERVED, SIGNED, IDEMPOTENT_REPLAY) and immutable!
        const auditRes = await client.query(
          'SELECT event_type FROM public.custody_signer_audit_events WHERE operation_row_id = $1 ORDER BY created_at ASC',
          [reserved.id],
        );
        assert.deepEqual(
          auditRes.rows.map((r) => r.event_type),
          ['RESERVED', 'SIGNED', 'IDEMPOTENT_REPLAY'],
        );

        await assert.rejects(
          () =>
            client.query(
              "UPDATE public.custody_signer_audit_events SET event_type = 'FAILED' WHERE operation_row_id = $1",
              [reserved.id],
            ),
          /CUSTODY_SIGNER_AUDIT_IMMUTABLE/,
        );
        await assert.rejects(
          () =>
            client.query(
              'DELETE FROM public.custody_signer_audit_events WHERE operation_row_id = $1',
              [reserved.id],
            ),
          /CUSTODY_SIGNER_AUDIT_IMMUTABLE/,
        );

        // 11. Verify check_custody_signer_durable_state_ready() & role privilege isolation on v2 RPCs
        const readyRes = await client.query('SELECT public.check_custody_signer_durable_state_ready() AS out');
        assert.equal(readyRes.rows[0].out.ready, true);
        assert.equal(readyRes.rows[0].out.ops_force_rls, true);
        assert.equal(readyRes.rows[0].out.kyt_trigger, true);

        await assert.rejects(
          () => withRole(client, 'anon', '', () => client.query('SELECT public.check_custody_signer_durable_state_ready()')),
          /permission denied/i,
        );
        await assert.rejects(
          () => withRole(client, 'authenticated', userA, () => client.query('SELECT public.retire_interrupted_custody_signer_operations()')),
          /permission denied/i,
        );

        // 12. Reserve v2 with attestation_id + attestor_key_id and verify ATTESTATION_VERIFIED audit event
        const v2Res = await client.query(
          `SELECT public.reserve_custody_signer_operation_v2(
            'req-pg-v2-1', 'wd:pg:v2-1', 'idem-pg-v2-1', 'WITHDRAWAL', $1, 'ERC20', 'USDT',
            '0xdAC17F958D2ee523a2206206994597C13D831ec7', '0x1111111111111111111111111111111111111111',
            $2, '1000000', '50000', $3, 'wayones-main-k1', 'wayones_dkls23_0.6.2_gateway',
            'pubaml-ref-valid-1', now() + interval '10 minutes', 'sess-v2-1', 2::smallint,
            'att-pg17-unique-0001', 'attestor-k1'
          ) AS out`,
          [userA, destEth, '7'.repeat(64)],
        );
        assert.equal(v2Res.rows[0].out.outcome, 'RESERVED');

        const v2AuditRes = await client.query(
          'SELECT event_type FROM public.custody_signer_audit_events WHERE operation_row_id = $1 ORDER BY created_at ASC',
          [v2Res.rows[0].out.id],
        );
        assert.deepEqual(
          v2AuditRes.rows.map((r) => r.event_type),
          ['RESERVED', 'ATTESTATION_VERIFIED'],
        );

        // 13. Attestation replay across a different idempotency_key/operation fails closed
        await assert.rejects(
          () =>
            client.query(
              `SELECT public.reserve_custody_signer_operation_v2(
                'req-pg-v2-rep', 'wd:pg:v2-rep', 'idem-pg-v2-rep', 'WITHDRAWAL', $1, 'ERC20', 'USDT',
                '0xdAC17F958D2ee523a2206206994597C13D831ec7', '0x1111111111111111111111111111111111111111',
                $2, '1000000', '50000', $3, 'wayones-main-k1', 'wayones_dkls23_0.6.2_gateway',
                'pubaml-ref-valid-1', now() + interval '10 minutes', 'sess-v2-rep', 2::smallint,
                'att-pg17-unique-0001', 'attestor-k1'
              )`,
              [userA, destEth, '6'.repeat(64)],
            ),
          /CUSTODY_SIGNER_ATTESTATION_REPLAY_DETECTED/,
        );

        // 14. retire_interrupted_custody_signer_operations retires expired RESERVED row but preserves SIGNED row
        await client.query(
          "UPDATE public.custody_signer_operations SET expires_at = now() - interval '1 minute' WHERE id = $1",
          [v2Res.rows[0].out.id],
        );
        const retiredRes = await client.query('SELECT public.retire_interrupted_custody_signer_operations() AS retired_count');
        assert.equal(Number(retiredRes.rows[0].retired_count), 1);
        const checkStates = await client.query(
          'SELECT id, status FROM public.custody_signer_operations WHERE id = ANY($1::uuid[])',
          [[reserved.id, v2Res.rows[0].out.id]],
        );
        const stateById = new Map(checkStates.rows.map((r) => [r.id, r.status]));
        assert.equal(stateById.get(reserved.id), 'SIGNED');
        assert.equal(stateById.get(v2Res.rows[0].out.id), 'EXPIRED');
      } finally {
        client.release();
      }
    } finally {
      await pool.end().catch(() => {});
      if (pgProc && pgProc.exitCode === null) {
        try {
          execFileSync(join(PG_BIN, 'pg_ctl.exe'), ['-D', clusterDir, 'stop', '-m', 'immediate'], {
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
