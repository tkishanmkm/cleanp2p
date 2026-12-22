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
  existsSync(pg17Binary("initdb")) &&
  existsSync(pg17Binary("pg_isready")) &&
  existsSync(pg17Binary("pg_dump")) &&
  existsSync(pg17Binary("pg_restore"));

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
  ? 'PostgreSQL 17 local binaries (including pg_dump/pg_restore) are unavailable.'
  : IS_ADMINISTRATOR
    ? 'Run under a standard non-admin Windows identity.'
    : false;

function extractExecuteInternalTransferSql() {
  const full = readFileSync('supabase/migrations/20261006020000_canonical_kyc_tier_business_rules.sql', 'utf8');
  const start = full.indexOf('CREATE OR REPLACE FUNCTION public.execute_internal_transfer(');
  const endMarker =
    'GRANT EXECUTE ON FUNCTION public.execute_internal_transfer(UUID, TEXT, TEXT, NUMERIC, TEXT) TO service_role, postgres;';
  const end = full.indexOf(endMarker, start);
  assert.ok(start >= 0 && end > start, 'Failed to slice execute_internal_transfer from 20261006020000');
  return full.slice(start, end + endMarker.length);
}

function extractTransferFeePatchSql() {
  const full = readFileSync(
    'supabase/migrations/20261123161900_authoritative_internal_transfer_and_escrow_fee_receipts.sql',
    'utf8',
  );
  const stopIdx = full.indexOf('-- P2P escrow:');
  assert.ok(stopIdx > 0, 'Failed to locate boundary in 20261123161900');
  return full.slice(0, stopIdx) + '\nEND;\n$migration$;\nCOMMIT;\n';
}

async function withRole(client, role, sub, fn) {
  await client.query('BEGIN');
  try {
    await client.query("SELECT set_config('request.jwt.claim.role', $1, true)", [role]);
    await client.query("SELECT set_config('request.jwt.claim.sub', $1, true)", [sub || '']);
    await client.query(`SET LOCAL ROLE ${role}`);
    const result = await fn();
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  }
}

test(
  'disposable PG17 Stage 7 backup/restore (pg_dump -Fc -> pg_restore), ledger conservation, constraints, triggers, RLS, and LIKE escape verification',
  { skip: SKIP_REASON },
  async () => {
    const workDir = mkdtempSync(join(tmpdir(), 'wayones-stage7-backup-pg17-'));
    const clusterDir = join(workDir, 'cluster');
    const dumpFile = join(workDir, 'wayones_backup.dump');
    const port = 59700 + (process.pid % 200);
    const host = '127.0.0.1';
    let pgProc = null;
    let startupError = '';
    const sourcePool = new pg.Pool({ host, port, user: 'postgres', database: 'postgres', max: 6 });
    const restoredPool = new pg.Pool({
      host,
      port,
      user: 'postgres',
      database: 'wayones_restored',
      max: 6,
    });

    const userA = '11111111-1111-4111-8111-111111111111';
    const userB = '22222222-2222-4222-8222-222222222222';
    const depId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
    const txHash = '0x' + 'de'.repeat(32);
    const blockHash1 = '0x' + 'ab'.repeat(32);
    const blockHashReorg = '0x' + 'ff'.repeat(32);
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
          await new Promise((r) => setTimeout(r, 250));
        }
      }
      assert.ok(ready, 'Disposable PG17 cluster failed to start: ' + startupError);

      // Bootstrap canonical Supabase roles, schemas, core financial tables, and baseline dependencies
      await sourcePool.query(`
        CREATE EXTENSION IF NOT EXISTS pgcrypto;
        CREATE ROLE anon NOLOGIN;
        CREATE ROLE authenticated NOLOGIN;
        CREATE ROLE service_role NOLOGIN BYPASSRLS;
        CREATE ROLE supabase_auth_admin NOLOGIN;
        GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
        CREATE SCHEMA auth;
        GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
        CREATE TABLE auth.users (id uuid PRIMARY KEY, raw_app_meta_data jsonb DEFAULT '{}'::jsonb);
        CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $fn$
          SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid
        $fn$;
        CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $fn$
          SELECT NULLIF(current_setting('request.jwt.claim.role', true), '')
        $fn$;

        CREATE TYPE public.kyc_status_enum AS ENUM (
          'NOT_STARTED', 'PENDING_REVIEW', 'APPROVED', 'DECLINED',
          'RESUBMIT', 'RESUBMIT_REQUIRED', 'SUPPORT_REQUIRED', 'EXPIRED', 'ABANDONED'
        );

        CREATE TABLE public.profiles (
          id uuid PRIMARY KEY, username text UNIQUE, role text DEFAULT 'user',
          status text NOT NULL DEFAULT 'active', account_status text DEFAULT 'active',
          is_admin boolean DEFAULT false, is_admin_account boolean DEFAULT false,
          is_banned boolean DEFAULT false, is_restricted boolean DEFAULT false,
          is_suspended boolean DEFAULT false, is_on_hold boolean DEFAULT false,
          is_emergency_frozen boolean DEFAULT false, is_minor_restricted boolean DEFAULT false,
          is_kyc_locked boolean DEFAULT false, is_verified boolean DEFAULT false,
          id_verified boolean DEFAULT false, kyc_tier integer DEFAULT 2,
          kyc_status text DEFAULT 'not_started', kyc_retry_count integer DEFAULT 0,
          kyc_attempts integer DEFAULT 0, kyc_last_attempt_at timestamptz,
          kyc_approved_at timestamptz, suspension_reason text, full_name text,
          date_of_birth date, dob date, id_document_number text, country text,
          is_country_locked boolean DEFAULT false, address text, address_street text,
          is_address_locked boolean DEFAULT false, didit_session_id text,
          kyc_vendor_session_id text, blocked_users text[] DEFAULT ARRAY[]::text[],
          updated_at timestamptz DEFAULT now()
        );

        CREATE OR REPLACE FUNCTION public.is_active_admin_identity(p_user_id uuid)
        RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $fn$
          SELECT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = p_user_id AND p.is_admin = true AND p.is_banned = false);
        $fn$;
        CREATE OR REPLACE FUNCTION public.is_admin() RETURNS boolean LANGUAGE sql STABLE AS $fn$ SELECT false $fn$;
        CREATE OR REPLACE FUNCTION public.get_user_kyc_tier(p_uid uuid) RETURNS integer LANGUAGE sql STABLE SET search_path = '' AS $fn$
          SELECT COALESCE((SELECT kyc_tier FROM public.profiles WHERE id = p_uid), 2)
        $fn$;
        CREATE OR REPLACE FUNCTION public.has_pending_withdrawal_approval(p_uid uuid) RETURNS boolean LANGUAGE sql STABLE SET search_path = '' AS $fn$
          SELECT false
        $fn$;

        CREATE TABLE public.assets (
          code text PRIMARY KEY, name text NOT NULL DEFAULT 'Asset', decimals integer NOT NULL DEFAULT 8,
          is_enabled boolean NOT NULL DEFAULT true, created_at timestamptz NOT NULL DEFAULT now()
        );
        CREATE TABLE public.app_settings (key text PRIMARY KEY, value text NOT NULL, updated_at timestamptz DEFAULT now());
        CREATE TABLE public.system_settings (key text PRIMARY KEY, value jsonb NOT NULL);
        CREATE TABLE public.wallet_assets (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          user_id uuid NOT NULL REFERENCES auth.users(id),
          asset_symbol text NOT NULL,
          balance numeric(36,18) NOT NULL DEFAULT 0 CHECK (balance >= 0),
          in_escrow numeric(36,18) NOT NULL DEFAULT 0 CHECK (in_escrow >= 0),
          created_at timestamptz DEFAULT now(),
          updated_at timestamptz DEFAULT now(),
          UNIQUE (user_id, asset_symbol)
        );
        CREATE TABLE public.transfers (
          id uuid PRIMARY KEY, public_id text NOT NULL, sender_id uuid NOT NULL,
          recipient_id uuid NOT NULL, amount numeric(36,18) NOT NULL, crypto text NOT NULL,
          fee_amount numeric(36,18) NOT NULL, fee numeric(36,18) NOT NULL, status text NOT NULL,
          transfer_id text NOT NULL, sender_username text NOT NULL, recipient_username text NOT NULL,
          asset_symbol text NOT NULL, idempotency_key text NOT NULL, request_fingerprint text NOT NULL,
          created_at timestamptz NOT NULL DEFAULT now(),
          UNIQUE (sender_id, idempotency_key)
        );
        CREATE TABLE public.ledger_entries (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          user_id uuid NOT NULL, crypto text NOT NULL DEFAULT 'USDT',
          asset text NOT NULL DEFAULT 'USDT', chain text NOT NULL DEFAULT 'INTERNAL',
          amount numeric(36,18) NOT NULL DEFAULT 0, type text NOT NULL DEFAULT 'transfer',
          status text NOT NULL DEFAULT 'completed', reference_id text NOT NULL DEFAULT 'ref',
          balance_after numeric(36,18) NOT NULL DEFAULT 0,
          metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
          created_at timestamptz NOT NULL DEFAULT now()
        );
        CREATE TABLE public.ads (
          id text PRIMARY KEY, public_ad_id text, user_id uuid NOT NULL,
          type text, asset_symbol text, fiat_symbol text, price numeric,
          min_limit numeric, max_limit numeric, active boolean DEFAULT true,
          is_active boolean DEFAULT true, status text DEFAULT 'active',
          is_deleted boolean DEFAULT false, updated_at timestamptz DEFAULT now()
        );
        CREATE TABLE public.p2p_ads (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(), public_ad_id text, user_id uuid NOT NULL,
          ad_type text, type text, asset_symbol text, crypto_currency text, coin text,
          fiat_symbol text, fiat_currency text, price numeric, min_limit numeric, max_limit numeric,
          active boolean DEFAULT true, is_active boolean DEFAULT true, status text DEFAULT 'ACTIVE',
          is_deleted boolean DEFAULT false, created_at timestamptz DEFAULT now()
        );
        CREATE TABLE public.trades (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(), trade_id text, public_id text,
          buyer_id text NOT NULL, seller_id text NOT NULL, crypto text DEFAULT 'USDT',
          fiat_currency text DEFAULT 'USD', status text NOT NULL DEFAULT 'created',
          escrow_status text DEFAULT 'escrow_locked', is_disputed boolean DEFAULT false,
          paid_at timestamptz, marked_paid_at timestamptz, released_at timestamptz,
          completed_at timestamptz, created_at timestamptz DEFAULT now()
        );
        CREATE TABLE public.disputes (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          trade_id uuid REFERENCES public.trades(id),
          status text DEFAULT 'open', winner_id uuid, created_at timestamptz DEFAULT now()
        );
        CREATE TABLE public.notifications (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          user_id uuid NOT NULL, title text, message text, type text,
          read boolean DEFAULT false, is_read boolean DEFAULT false, dedupe_key text,
          metadata jsonb DEFAULT '{}'::jsonb, created_at timestamptz DEFAULT now(),
          UNIQUE (user_id, dedupe_key)
        );
        CREATE TABLE public.trade_messages (
          id bigserial PRIMARY KEY, trade_id text NOT NULL, sender_id text NOT NULL,
          message text, media_url text, media_type text DEFAULT 'none', file_name text,
          file_size bigint, is_moderator boolean DEFAULT false, visibility text DEFAULT 'all',
          created_at timestamptz DEFAULT now()
        );
        CREATE TABLE public.trade_chat_messages (
          id bigserial PRIMARY KEY, trade_id text NOT NULL, sender_id text NOT NULL,
          message text, created_at timestamptz DEFAULT now()
        );
        CREATE TABLE public.user_blocks (
          blocker_id uuid NOT NULL, blocked_id uuid NOT NULL, PRIMARY KEY (blocker_id, blocked_id)
        );
        CREATE TABLE public.feedbacks (
          id bigserial PRIMARY KEY, trade_id uuid, reviewer_id uuid NOT NULL,
          reviewee_id uuid NOT NULL, rating text NOT NULL DEFAULT 'positive', comment text
        );
        CREATE TABLE public.feedback (
          id bigserial PRIMARY KEY, trade_id uuid, from_user uuid NOT NULL,
          to_user uuid NOT NULL, is_positive boolean NOT NULL DEFAULT true, comment text
        );
        CREATE TABLE public.deposit_addresses (
          id uuid PRIMARY KEY, user_id uuid NOT NULL, asset text, chain text, crypto text,
          status text, address text NOT NULL, network text, is_active boolean DEFAULT false,
          asset_code text, asset_symbol text, network_code text, derivation_path text,
          derivation_index integer, custody_provider text, xpub_fingerprint text,
          created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now()
        );
        CREATE TABLE public.deposits (
          id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES auth.users(id),
          chain text NOT NULL, token_symbol text NOT NULL, tx_hash text NOT NULL,
          amount numeric NOT NULL, from_address text NOT NULL, to_address text, status text,
          output_index integer NOT NULL DEFAULT 0, block_number bigint,
          asset text NOT NULL DEFAULT 'USDT', created_at timestamptz DEFAULT now()
        );
        CREATE TABLE public.onchain_deposits (
          id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES auth.users(id),
          tx_hash text NOT NULL, network text NOT NULL, asset_symbol text NOT NULL,
          address text NOT NULL, amount numeric NOT NULL, status text NOT NULL DEFAULT 'PENDING',
          output_index integer NOT NULL DEFAULT 0, to_address text, block_number bigint,
          asset text NOT NULL DEFAULT 'USDT'
        );
        CREATE TABLE public.onchain_withdrawals (
          id uuid PRIMARY KEY, user_id uuid NOT NULL, status text NOT NULL
        );
        CREATE TABLE public.kyc_verifications (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL,
          session_id text NOT NULL, status public.kyc_status_enum NOT NULL,
          decision jsonb DEFAULT '{}'::jsonb, vendor_data jsonb DEFAULT '{}'::jsonb,
          updated_at timestamptz DEFAULT now()
        );
        CREATE TABLE public.kyc_webhook_events (
          id bigserial PRIMARY KEY, session_id text NOT NULL, event_key text NOT NULL,
          payload_digest text NOT NULL, status text NOT NULL, lease_token uuid,
          lease_expires_at timestamptz, processed_at timestamptz, updated_at timestamptz DEFAULT now(),
          CONSTRAINT kyc_webhook_events_session_event_key UNIQUE (session_id, event_key)
        );
        CREATE OR REPLACE FUNCTION public.expire_p2p_trade(p_trade_id uuid)
        RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER AS $fn$
        DECLARE
          v_auth_uid uuid := auth.uid();
          v_is_admin boolean;
        BEGIN
          v_is_admin := public.is_admin() OR EXISTS (SELECT 1 FROM auth.users WHERE id = v_auth_uid AND (raw_app_meta_data->>'role' = 'admin'));
          RETURN jsonb_build_object('ok', v_is_admin);
        END;
        $fn$;
        GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO service_role;
        GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO service_role;
      `);

      // Apply internal transfer RPCs + all pending Dec 2026 migrations in sequence
      await sourcePool.query(extractExecuteInternalTransferSql().replace(/\r\n/g, '\n'));
      await sourcePool.query(extractTransferFeePatchSql().replace(/\r\n/g, '\n'));
      for (const migPath of [
        'supabase/migrations/20261107170000_snapshot_transfer_fee_rate_in_authoritative_receipt.sql',
        'supabase/migrations/20261129093044_enforce_internal_transfer_participant_eligibility.sql',
        'supabase/migrations/20261129093335_internal_transfer_asset_error_code.sql',
        'supabase/migrations/20261216090000_trade_chat_server_side_security_guards.sql',
        'supabase/migrations/20261216091000_atomic_user_block_operation.sql',
        'supabase/migrations/20261216092000_feedback_ledger_private_reads.sql',
        'supabase/migrations/20261216100000_create_asset_networks_canonical_registry.sql',
        'supabase/migrations/20261216101000_archive_legacy_orphaned_deposit_addresses.sql',
        'supabase/migrations/20261216102000_distributed_api_rate_limiting.sql',
        'supabase/migrations/20261216103000_harden_expire_p2p_trade_admin_identity.sql',
        'supabase/migrations/20261217090000_p2p_three_active_trade_cap_and_capacity_ads.sql',
        'supabase/migrations/20261217091000_p2p_reliability_strikes_cancellations_reputation_appeals.sql',
        'supabase/migrations/20261217092000_p2p_ad_spam_guard_and_fraud_evidence_registry.sql',
        'supabase/migrations/20261217100000_kyc_identity_fingerprint_minimisation.sql',
        'supabase/migrations/20261217130000_publicaml_kyt_audit_and_deposit_credit_gate.sql',
        'supabase/migrations/20261218100000_gcra_distributed_rate_limiting.sql',
        'supabase/migrations/20261218130000_kyt_evidence_audit_and_signer_intent_binding.sql',
      ]) {
        const sql = readFileSync(migPath, 'utf8').replace(/\r\n/g, '\n');
        await sourcePool.query(sql);
      }

      // Seed accounts, wallets, transfer ledger rows, KYT record, and custody operation BEFORE dump
      await sourcePool.query(
        "INSERT INTO public.assets (code, name, decimals, is_enabled) VALUES ('USDT', 'Tether', 6, true), ('BTC', 'Bitcoin', 8, true), ('ETH', 'Ethereum', 18, true) ON CONFLICT (code) DO NOTHING;",
      );
      await sourcePool.query(
        "INSERT INTO public.system_settings (key, value) VALUES ('emergency_mode', 'false'::jsonb), ('prevent_transfers', 'false'::jsonb);",
      );
      await sourcePool.query('INSERT INTO auth.users(id) VALUES ($1), ($2)', [userA, userB]);
      await sourcePool.query(
        "INSERT INTO public.profiles(id, username, kyc_tier) VALUES ($1, 'alice_1', 2), ($2, 'bob_2', 2)",
        [userA, userB],
      );
      await sourcePool.query(
        "INSERT INTO public.wallet_assets(user_id, asset_symbol, balance, in_escrow) VALUES ($1, 'USDT', 200, 0), ($2, 'USDT', 50, 0)",
        [userA, userB],
      );

      // Perform a real internal transfer under service_role so transfers + ledger_entries are populated
      const srcClient = await sourcePool.connect();
      try {
        const transferRes = await withRole(srcClient, 'service_role', '', () =>
          srcClient.query(
            "SELECT public.execute_internal_transfer($1::uuid, 'bob_2', 'USDT', 25::numeric, 'stage7-backup-idem-1') AS res",
            [userA],
          ),
        );
        assert.equal(transferRes.rows[0].res.success, true);
      } finally {
        srcClient.release();
      }

      await sourcePool.query(
        "INSERT INTO public.onchain_deposits(id,user_id,tx_hash,network,asset_symbol,address,amount,status,output_index,to_address,block_number) VALUES ($1,$2,$3,'ERC20','USDT',$4,75,'PENDING',0,$4,20000500)",
        [depId, userA, txHash, destEth],
      );
      await sourcePool.query(
        "INSERT INTO public.deposits(id,user_id,chain,token_symbol,tx_hash,amount,from_address,to_address,status,output_index,block_number) VALUES ($1,$2,'ERC20','USDT',$3,75,'0xsrc',$4,'PENDING',0,20000500)",
        [depId, userA, txHash, destEth],
      );
      await sourcePool.query(
        "INSERT INTO public.onchain_kyt_screenings(operation_type,operation_id,user_id,direction,network_code,asset_code,counterparty_addresses,tx_hash,provider_name,decision,canonical_outcome,policy_version,block_hash,transaction_screening_reference,transaction_risk_score,transaction_risk_level,transaction_decision,transaction_block_number,transaction_focus_address,evaluated_at,expires_at) VALUES ('deposit',$1,$2,'deposit','ERC20','USDT',ARRAY['0xsrc'],$3,'publicaml','APPROVED','APPROVED','publicaml-kyt-2026-12-18',$4,'ref-bkp',0,'low','allow',20000500,$5,now(),now() + interval '15 minutes')",
        [depId, userA, txHash, blockHash1, destEth],
      );

      // Real custom-format pg_dump -> pg_restore into clean second database
      execFileSync(
        pg17Binary("pg_dump"),
        ['-h', host, '-p', String(port), '-U', 'postgres', '-Fc', '-f', dumpFile, 'postgres'],
        { stdio: 'pipe' },
      );

      await sourcePool.query('CREATE DATABASE wayones_restored;');
      execFileSync(
        pg17Binary("pg_restore"),
        ['-h', host, '-p', String(port), '-U', 'postgres', '-d', 'wayones_restored', '--exit-on-error', dumpFile],
        { stdio: 'pipe' },
      );

      // Verify exact balance/fee conservation and row counts survived restore
      const parity = await restoredPool.query(`
        SELECT
          (SELECT count(*)::int FROM public.profiles) AS profiles_cnt,
          (SELECT count(*)::int FROM public.wallet_assets) AS wallets_cnt,
          (SELECT count(*)::int FROM public.transfers) AS transfers_cnt,
          (SELECT count(*)::int FROM public.ledger_entries) AS ledger_cnt,
          (SELECT count(*)::int FROM public.onchain_kyt_screenings) AS kyt_cnt,
          (SELECT SUM(balance) FROM public.wallet_assets WHERE asset_symbol = 'USDT') AS sum_bal,
          (SELECT COALESCE(SUM(fee_amount), 0) FROM public.transfers) AS sum_fee,
          (SELECT COUNT(*)::int FROM public.asset_networks WHERE asset_code = 'LTC' AND is_enabled = true) AS ltc_enabled_cnt
      `);
      const p = parity.rows[0];
      assert.equal(p.profiles_cnt, 2);
      assert.equal(p.wallets_cnt, 2);
      assert.equal(p.transfers_cnt, 1);
      assert.ok(p.ledger_cnt >= 2, 'Restored database must contain double-entry transfer ledger rows');
      assert.equal(p.kyt_cnt, 1);
      assert.equal(p.ltc_enabled_cnt, 0);
      assert.ok(Math.abs(Number(p.sum_bal) + Number(p.sum_fee) - 250) < 1e-8);

      // Verify CHECK constraints survived restore (no negative balance)
      await assert.rejects(
        () => restoredPool.query("UPDATE public.wallet_assets SET balance = -1 WHERE user_id = $1", [userA]),
        (err) => err?.code === '23514',
      );

      // Verify KYT block-hash reorg trigger survived restore
      await assert.rejects(
        () =>
          restoredPool.query("UPDATE public.onchain_deposits SET status='CREDITED', block_hash=$2 WHERE id=$1", [
            depId,
            blockHashReorg,
          ]),
        /STAGE6_KYT_BLOCK_HASH_OR_EXPIRY_GATE_FAILED/,
      );

      // Verify RLS and FORCE RLS survived restore on private custody/KYT/rate-limit tables
      const rlsRestored = await restoredPool.query(`
        SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public'
          AND c.relname IN ('custody_signer_operations', 'onchain_kyt_screenings', 'api_rate_limit_buckets')
        ORDER BY c.relname
      `);
      assert.equal(rlsRestored.rows.length, 3);
      for (const row of rlsRestored.rows) {
        assert.equal(row.relrowsecurity, true, `${row.relname} must retain RLS after restore`);
        if (row.relname !== 'api_rate_limit_buckets') {
          assert.equal(row.relforcerowsecurity, true, `${row.relname} must retain FORCE RLS after restore`);
        }
      }

      const privRestored = await restoredPool.query(`
        SELECT
          has_table_privilege('anon', 'public.api_rate_limit_buckets', 'SELECT') AS anon_rl,
          has_table_privilege('authenticated', 'public.api_rate_limit_buckets', 'SELECT') AS auth_rl,
          has_table_privilege('anon', 'public.onchain_kyt_screenings', 'SELECT') AS anon_kyt,
          has_table_privilege('authenticated', 'public.custody_signer_operations', 'SELECT') AS auth_signer
      `);
      assert.deepEqual(privRestored.rows[0], {
        anon_rl: false,
        auth_rl: false,
        anon_kyt: false,
        auth_signer: false,
      });

      const restClient = await restoredPool.connect();
      try {
        await assert.rejects(
          () => withRole(restClient, 'authenticated', userA, () => restClient.query('SELECT * FROM public.custody_signer_operations')),
          /permission denied/i,
        );
        // Verify idempotency key constraint still holds on restored DB
        const idemRes = await withRole(restClient, 'service_role', '', () =>
          restClient.query(
            "SELECT public.execute_internal_transfer($1::uuid, 'bob_2', 'USDT', 26::numeric, 'stage7-backup-idem-1') AS res",
            [userA],
          ),
        );
        assert.equal(idemRes.rows[0].res.code, 'IDEMPOTENCY_KEY_REUSE_CONFLICT');
      } finally {
        restClient.release();
      }

      // Verify LIKE/ILIKE escaping behavior directly against PostgreSQL 17 engine
      const likeCheck = await restoredPool.query(`
        SELECT
          ('alice_1' ILIKE $1) AS match_underscore_exact,
          ('aliceX1' ILIKE $1) AS reject_underscore_wildcard,
          ('100%' ILIKE $2) AS match_percent_exact,
          ('1000' ILIKE $2) AS reject_percent_wildcard
      `, ['alice\\_1', '100\\%']);
      assert.deepEqual(likeCheck.rows[0], {
        match_underscore_exact: true,
        reject_underscore_wildcard: false,
        match_percent_exact: true,
        reject_percent_wildcard: false,
      });

      console.log('[Stage 7 PG17 Backup/Restore & Ledger Rehearsal] pg_dump -Fc -> pg_restore, double-entry conservation, RLS, triggers, idempotency, and LIKE escaping all passed.');
    } finally {
      await restoredPool.end().catch(() => {});
      await sourcePool.end().catch(() => {});
      try {
        execFileSync(pg17Binary("pg_ctl"), ['-D', clusterDir, 'stop', '-m', 'immediate'], {
          stdio: 'ignore',
        });
      } catch {
        if (pgProc && pgProc.exitCode === null) {
          pgProc.kill('SIGTERM');
          await new Promise((r) => setTimeout(r, 500));
        }
      }
      rmSync(workDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
    }
  },
);
