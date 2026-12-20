import { PG17_BIN_DIR, pg17Binary } from "./pg17-runtime.mjs";
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';

const PG_BIN = PG17_BIN_DIR;
const HAS_PG17 =
  existsSync(pg17Binary("initdb")) && existsSync(pg17Binary("pg_isready"));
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
  'disposable PostgreSQL 17: Stage 6 KYT block-hash reorg trigger, custody_signer_operations KYT gate, RLS, and idempotent migration',
  { skip: SKIP_REASON },
  async () => {
    const clusterDir = mkdtempSync(join(tmpdir(), 'wayones-stage6-pg17-'));
    const port = 62100 + (process.pid % 700);
    const host = '127.0.0.1';
    let pgProc = null;
    let startupError = '';
    const pool = new pg.Pool({ host, port, user: 'postgres', database: 'postgres' });

    const userA = '11111111-1111-4111-8111-111111111111';
    const depReorg = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
    const depExpired = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2';
    const depValid = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3';
    const txReorg = '0x' + '1'.repeat(64);
    const txExpired = '0x' + '2'.repeat(64);
    const txValid = '0x' + '3'.repeat(64);
    const blockHash1 = '0x' + 'a'.repeat(64);
    const blockHashReorg = '0x' + 'b'.repeat(64);
    const destEth = '0x7777777777777777777777777777777777777777';

    try {
      execFileSync(
        pg17Binary("initdb"),
        ['-D', clusterDir, '-U', 'postgres', '-A', 'trust', '--encoding=UTF8', '--locale=C'],
        { stdio: 'ignore' },
      );
      pgProc = spawn(
        pg17Binary("postgres"),
        ['-D', clusterDir, '-p', String(port), '-h', host, ...(process.platform === 'win32' ? [] : ['-k', clusterDir])],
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
          execFileSync(pg17Binary("pg_isready"), ['-h', host, '-p', String(port), '-U', 'postgres'], {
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
      await pool.query(
        "INSERT INTO public.onchain_deposits(id,user_id,tx_hash,network,asset_symbol,address,amount,status,output_index,to_address,block_number) VALUES ($1,$2,$3,'ERC20','USDT',$4,50,'PENDING',0,$4,20000100),($5,$2,$6,'ERC20','USDT',$4,50,'PENDING',0,$4,20000101),($7,$2,$8,'ERC20','USDT',$4,50,'PENDING',0,$4,20000102)",
        [depReorg, userA, txReorg, destEth, depExpired, txExpired, depValid, txValid],
      );
      await pool.query(
        "INSERT INTO public.deposits(id,user_id,chain,token_symbol,tx_hash,amount,from_address,to_address,status,output_index,block_number) VALUES ($1,$2,'ERC20','USDT',$3,50,'0xsrc',$4,'PENDING',0,20000100),($5,$2,'ERC20','USDT',$6,50,'0xsrc',$4,'PENDING',0,20000101),($7,$2,'ERC20','USDT',$8,50,'0xsrc',$4,'PENDING',0,20000102)",
        [depReorg, userA, txReorg, destEth, depExpired, txExpired, depValid, txValid],
      );

      // Apply canonical registry -> 20261217130000 -> Stage 6 20261218130000 TWICE to verify idempotency
      const m0 = readFileSync(
        join(process.cwd(), 'supabase/migrations/20261216100000_create_asset_networks_canonical_registry.sql'),
        'utf8',
      );
      const m1 = readFileSync(
        join(process.cwd(), 'supabase/migrations/20261217130000_publicaml_kyt_audit_and_deposit_credit_gate.sql'),
        'utf8',
      );
      const m2 = readFileSync(
        join(process.cwd(), 'supabase/migrations/20261218130000_kyt_evidence_audit_and_signer_intent_binding.sql'),
        'utf8',
      );
      await pool.query(m0);
      await pool.query(m1);
      await pool.query(m2);
      await pool.query(m2);

      const client = await pool.connect();
      try {
        // RLS & permission check on custody_signer_operations
        const rlsCheck = await client.query(
          "SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid='public.custody_signer_operations'::regclass",
        );
        assert.equal(rlsCheck.rows[0].relrowsecurity, true);
        assert.equal(rlsCheck.rows[0].relforcerowsecurity, true);

        await assert.rejects(
          () => withRole(client, 'anon', '', () => client.query('SELECT * FROM public.custody_signer_operations')),
          /permission denied/i,
        );
        await assert.rejects(
          () =>
            withRole(client, 'authenticated', userA, () =>
              client.query('SELECT * FROM public.custody_signer_operations'),
            ),
          /permission denied/i,
        );

        // 1. Insert KYT records for reorg, expired, valid deposits & withdrawal cases
        const kytValidDeposit = (
          await client.query(
            "INSERT INTO public.onchain_kyt_screenings(operation_type,operation_id,user_id,direction,network_code,asset_code,counterparty_addresses,tx_hash,provider_name,decision,canonical_outcome,policy_version,block_hash,transaction_screening_reference,transaction_risk_score,transaction_risk_level,transaction_decision,transaction_block_number,transaction_focus_address,evaluated_at,expires_at) VALUES ('deposit',$1,$2,'deposit','ERC20','USDT',ARRAY['0xsrc'],$3,'publicaml','APPROVED','APPROVED','publicaml-kyt-2026-12-18',$4,'ref-valid',0,'low','allow',20000102,$5,now(),now() + interval '10 minutes') RETURNING id",
            [depValid, userA, txValid, blockHash1, destEth],
          )
        ).rows[0].id;
        assert.ok(kytValidDeposit);

        await client.query(
          "INSERT INTO public.onchain_kyt_screenings(operation_type,operation_id,user_id,direction,network_code,asset_code,counterparty_addresses,tx_hash,provider_name,decision,canonical_outcome,block_hash,transaction_screening_reference,transaction_risk_score,transaction_risk_level,transaction_decision,transaction_block_number,transaction_focus_address,evaluated_at,expires_at) VALUES ('deposit',$1,$2,'deposit','ERC20','USDT',ARRAY['0xsrc'],$3,'publicaml','APPROVED','APPROVED',$4,'ref-reorg',0,'low','allow',20000100,$5,now(),now() + interval '10 minutes')",
          [depReorg, userA, txReorg, blockHash1, destEth],
        );

        await client.query(
          "INSERT INTO public.onchain_kyt_screenings(operation_type,operation_id,user_id,direction,network_code,asset_code,counterparty_addresses,tx_hash,provider_name,decision,canonical_outcome,block_hash,transaction_screening_reference,transaction_risk_score,transaction_risk_level,transaction_decision,transaction_block_number,transaction_focus_address,evaluated_at,expires_at) VALUES ('deposit',$1,$2,'deposit','ERC20','USDT',ARRAY['0xsrc'],$3,'publicaml','APPROVED','APPROVED',$4,'ref-exp',0,'low','allow',20000101,$5,now(),now() - interval '1 minute')",
          [depExpired, userA, txExpired, blockHash1, destEth],
        );

        // Same-height block reorg (block_hash changed!) must fail closed at DB credit trigger
        await assert.rejects(
          () =>
            client.query(
              "UPDATE public.onchain_deposits SET status='CREDITED', block_hash=$2 WHERE id=$1",
              [depReorg, blockHashReorg],
            ),
          /STAGE6_KYT_BLOCK_HASH_OR_EXPIRY_GATE_FAILED/,
        );

        // Expired KYT evidence must fail closed at DB credit trigger
        await assert.rejects(
          () =>
            client.query(
              "UPDATE public.onchain_deposits SET status='CREDITED', block_hash=$2 WHERE id=$1",
              [depExpired, blockHash1],
            ),
          /STAGE6_KYT_BLOCK_HASH_OR_EXPIRY_GATE_FAILED/,
        );

        // Matching block_hash + fresh APPROVED canonical KYT succeeds cleanly
        await client.query(
          "UPDATE public.onchain_deposits SET status='CREDITED', block_hash=$2 WHERE id=$1",
          [depValid, blockHash1],
        );

        // 2. Custody signer operations gate tests
        const kytWdApproved = (
          await client.query(
            "INSERT INTO public.onchain_kyt_screenings(operation_type,user_id,direction,network_code,asset_code,counterparty_addresses,provider_name,decision,canonical_outcome,evaluated_at,expires_at) VALUES ('withdrawal',$1,'withdrawal','ERC20','USDT',ARRAY[$2],'publicaml','APPROVED','APPROVED',now(),now() + interval '10 minutes') RETURNING id",
            [userA, destEth],
          )
        ).rows[0].id;
        const kytWdReview = (
          await client.query(
            "INSERT INTO public.onchain_kyt_screenings(operation_type,user_id,direction,network_code,asset_code,counterparty_addresses,provider_name,decision,canonical_outcome,evaluated_at,expires_at) VALUES ('withdrawal',$1,'withdrawal','ERC20','USDT',ARRAY[$2],'publicaml','MANUAL_REVIEW','REVIEW',now(),now() + interval '10 minutes') RETURNING id",
            [userA, destEth],
          )
        ).rows[0].id;
        const kytWdStale = (
          await client.query(
            "INSERT INTO public.onchain_kyt_screenings(operation_type,user_id,direction,network_code,asset_code,counterparty_addresses,provider_name,decision,canonical_outcome,evaluated_at,expires_at) VALUES ('withdrawal',$1,'withdrawal','ERC20','USDT',ARRAY[$2],'publicaml','APPROVED','APPROVED',now() - interval '20 minutes',now() + interval '5 minutes') RETURNING id",
            [userA, destEth],
          )
        ).rows[0].id;

        // REVIEW KYT rejected
        await assert.rejects(
          () =>
            client.query(
              "INSERT INTO public.custody_signer_operations(request_id,operation_id,idempotency_key,operation_type,user_id,network_code,asset_code,token_contract,source_address,destination_address,amount_base_units,max_fee_base_units,intent_digest,key_id,signer_provider,kyt_screening_id,expires_at) VALUES ('req-r1','op-r1','idem-r1','WITHDRAWAL',$1,'ERC20','USDT','0xdac','0xsrc',$2,'1000','100','digest-r1','k1','mpc-gw',$3,now() + interval '5 minutes')",
              [userA, destEth, kytWdReview],
            ),
          /CUSTODY_SIGNER_KYT_GATE_FAILED/,
        );

        // Stale > 15m KYT rejected
        await assert.rejects(
          () =>
            client.query(
              "INSERT INTO public.custody_signer_operations(request_id,operation_id,idempotency_key,operation_type,user_id,network_code,asset_code,token_contract,source_address,destination_address,amount_base_units,max_fee_base_units,intent_digest,key_id,signer_provider,kyt_screening_id,expires_at) VALUES ('req-s1','op-s1','idem-s1','WITHDRAWAL',$1,'ERC20','USDT','0xdac','0xsrc',$2,'1000','100','digest-s1','k1','mpc-gw',$3,now() + interval '5 minutes')",
              [userA, destEth, kytWdStale],
            ),
          /CUSTODY_SIGNER_KYT_GATE_FAILED/,
        );

        // Wrong destination address vs KYT record rejected
        await assert.rejects(
          () =>
            client.query(
              "INSERT INTO public.custody_signer_operations(request_id,operation_id,idempotency_key,operation_type,user_id,network_code,asset_code,token_contract,source_address,destination_address,amount_base_units,max_fee_base_units,intent_digest,key_id,signer_provider,kyt_screening_id,expires_at) VALUES ('req-d1','op-d1','idem-d1','WITHDRAWAL',$1,'ERC20','USDT','0xdac','0xsrc','0x8888888888888888888888888888888888888888','1000','100','digest-d1','k1','mpc-gw',$2,now() + interval '5 minutes')",
              [userA, kytWdApproved],
            ),
          /CUSTODY_SIGNER_KYT_GATE_FAILED/,
        );

        // Litecoin strictly blocked
        await assert.rejects(
          () =>
            client.query(
              "INSERT INTO public.custody_signer_operations(request_id,operation_id,idempotency_key,operation_type,user_id,network_code,asset_code,token_contract,source_address,destination_address,amount_base_units,max_fee_base_units,intent_digest,key_id,signer_provider,kyt_screening_id,expires_at) VALUES ('req-ltc','op-ltc','idem-ltc','WITHDRAWAL',$1,'LTC','LTC',NULL,'ltc1qsrc','ltc1qdest','1000','100','digest-ltc','k1','mpc-gw',$2,now() + interval '5 minutes')",
              [userA, kytWdApproved],
            ),
          /LTC_CUSTODY_SIGNING_DISABLED/,
        );

        // Valid insert succeeds & duplicate (operation_id, intent_digest) replay rejected
        await client.query(
          "INSERT INTO public.custody_signer_operations(request_id,operation_id,idempotency_key,operation_type,user_id,network_code,asset_code,token_contract,source_address,destination_address,amount_base_units,max_fee_base_units,intent_digest,key_id,signer_provider,kyt_screening_id,expires_at) VALUES ('req-ok-1','op-ok-1','idem-ok-1','WITHDRAWAL',$1,'ERC20','USDT','0xdac','0xsrc',$2,'1000','100','digest-ok-1','k1','mpc-gw',$3,now() + interval '5 minutes')",
          [userA, destEth, kytWdApproved],
        );
        await assert.rejects(
          () =>
            client.query(
              "INSERT INTO public.custody_signer_operations(request_id,operation_id,idempotency_key,operation_type,user_id,network_code,asset_code,token_contract,source_address,destination_address,amount_base_units,max_fee_base_units,intent_digest,key_id,signer_provider,kyt_screening_id,expires_at) VALUES ('req-ok-2','op-ok-1','idem-ok-2','WITHDRAWAL',$1,'ERC20','USDT','0xdac','0xsrc',$2,'1000','100','digest-ok-1','k1','mpc-gw',$3,now() + interval '5 minutes')",
              [userA, destEth, kytWdApproved],
            ),
          /duplicate key/i,
        );
      } finally {
        client.release();
      }
    } finally {
      await pool.end().catch(() => {});
      if (pgProc && pgProc.exitCode === null) {
        try {
          execFileSync(pg17Binary("pg_ctl"), ['-D', clusterDir, 'stop', '-m', 'immediate'], {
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
