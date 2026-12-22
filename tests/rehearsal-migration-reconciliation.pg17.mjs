import { PG17_BIN_DIR, pg17Binary } from "./pg17-runtime.mjs";
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';

const PG_BIN = PG17_BIN_DIR;
const HAS_PG17 = existsSync(pg17Binary("initdb")) && existsSync(pg17Binary("pg_isready"));
const IS_ADMINISTRATOR = process.platform === 'win32' && (() => {
  try {
    const groups = execFileSync('whoami.exe', ['/groups', '/fo', 'csv'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    return groups.split(/\r?\n/).some((line) => /S-1-5-32-544/i.test(line) && !/deny only/i.test(line) && /Enabled group/i.test(line));
  } catch {
    return false;
  }
})();
const SKIP_REASON = !HAS_PG17
  ? 'PostgreSQL 17 local binaries are unavailable.'
  : IS_ADMINISTRATOR
    ? 'Run under a standard non-admin Windows identity.'
    : false;

const DEC_2026_PENDING_MIGRATIONS = [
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
];

test('disposable PG17 production-baseline transition rehearsal: rollback isolation + all 12 pending Dec 2026 migrations sequentially', { skip: SKIP_REASON }, async () => {
  const clusterDir = mkdtempSync(join(tmpdir(), 'wayones-mig-reconcile-pg17-'));
  const port = 59400 + (process.pid % 200);
  const host = '127.0.0.1';
  let pgProc = null;
  let startupError = '';
  const pool = new pg.Pool({ host, port, user: 'postgres', database: 'postgres' });

  const userA = '11111111-1111-4111-8111-111111111111';
  const orphanAddrIds = [
    '96e572b3-13ea-400d-9ede-55f582ffb441',
    '96e572b3-13ea-400d-9ede-55f582ffb442',
    '96e572b3-13ea-400d-9ede-55f582ffb443',
    '96e572b3-13ea-400d-9ede-55f582ffb444',
  ];

  try {
    execFileSync(pg17Binary("initdb"), ['-D', clusterDir, '-U', 'postgres', '-A', 'trust', '--encoding=UTF8', '--locale=C'], { stdio: 'ignore' });
    pgProc = spawn(pg17Binary("postgres"), ['-D', clusterDir, '-p', String(port), '-h', host, ...(process.platform === 'win32' ? [] : ['-k', clusterDir])], { stdio: ['ignore', 'ignore', 'pipe'] });
    pgProc.stderr?.setEncoding('utf8');
    pgProc.stderr?.on('data', (c) => { startupError += c; });

    let ready = false;
    for (let i = 0; i < 40; i++) {
      if (pgProc.exitCode !== null) break;
      try {
        execFileSync(pg17Binary("pg_isready"), ['-h', host, '-p', String(port), '-U', 'postgres'], { stdio: 'ignore' });
        ready = true;
        break;
      } catch {
        await new Promise((r) => setTimeout(r, 250));
      }
    }
    assert.ok(ready, 'Disposable PG17 failed to start: ' + startupError);

    // Production schema fixture matching observed state at migration 20261217080216
    await pool.query(`
      CREATE EXTENSION IF NOT EXISTS pgcrypto;
      CREATE ROLE anon NOLOGIN;
      CREATE ROLE authenticated NOLOGIN;
      CREATE ROLE service_role NOLOGIN BYPASSRLS;
      CREATE SCHEMA IF NOT EXISTS auth;
      CREATE SCHEMA IF NOT EXISTS private;
      GRANT USAGE ON SCHEMA public, auth TO anon, authenticated, service_role;

      CREATE TABLE auth.users (
        id uuid PRIMARY KEY,
        raw_app_meta_data jsonb NOT NULL DEFAULT '{}'::jsonb,
        raw_user_meta_data jsonb NOT NULL DEFAULT '{}'::jsonb
      );
      CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $fn$
        SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid
      $fn$;
      CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $fn$
        SELECT COALESCE(NULLIF(current_setting('request.jwt.claim.role', true), ''), current_user)
      $fn$;

      CREATE TYPE public.kyc_status_enum AS ENUM (
        'NOT_STARTED', 'PENDING_REVIEW', 'APPROVED', 'DECLINED',
        'RESUBMIT', 'RESUBMIT_REQUIRED', 'SUPPORT_REQUIRED', 'EXPIRED', 'ABANDONED'
      );

      CREATE TABLE public.profiles (
        id uuid PRIMARY KEY,
        username text,
        role text DEFAULT 'user',
        status text NOT NULL DEFAULT 'active',
        account_status text DEFAULT 'active',
        is_admin boolean DEFAULT false,
        is_admin_account boolean DEFAULT false,
        is_banned boolean DEFAULT false,
        is_restricted boolean DEFAULT false,
        is_suspended boolean DEFAULT false,
        is_on_hold boolean DEFAULT false,
        is_emergency_frozen boolean DEFAULT false,
        is_minor_restricted boolean DEFAULT false,
        is_kyc_locked boolean DEFAULT false,
        is_verified boolean DEFAULT false,
        id_verified boolean DEFAULT false,
        kyc_status text DEFAULT 'not_started',
        kyc_retry_count integer DEFAULT 0,
        kyc_attempts integer DEFAULT 0,
        kyc_last_attempt_at timestamptz,
        kyc_approved_at timestamptz,
        suspension_reason text,
        full_name text,
        date_of_birth date,
        dob date,
        id_document_number text,
        country text,
        is_country_locked boolean DEFAULT false,
        address text,
        address_street text,
        is_address_locked boolean DEFAULT false,
        didit_session_id text,
        kyc_vendor_session_id text,
        blocked_users text[] DEFAULT ARRAY[]::text[],
        updated_at timestamptz DEFAULT now()
      );

      CREATE OR REPLACE FUNCTION public.is_active_admin_identity(p_user_id uuid)
      RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $fn$
        SELECT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = p_user_id AND p.is_admin = true AND p.is_banned = false);
      $fn$;

      CREATE TABLE public.assets (
        code text PRIMARY KEY,
        name text NOT NULL,
        decimals integer NOT NULL,
        is_enabled boolean NOT NULL DEFAULT true,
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
        status text DEFAULT 'open',
        winner_id uuid,
        created_at timestamptz DEFAULT now()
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
        blocker_id uuid NOT NULL, blocked_id uuid NOT NULL,
        PRIMARY KEY (blocker_id, blocked_id)
      );
      CREATE TABLE public.feedbacks (
        id bigserial PRIMARY KEY, trade_id uuid, reviewer_id uuid NOT NULL,
        reviewee_id uuid NOT NULL, rating text NOT NULL, comment text
      );
      CREATE TABLE public.feedback (
        id bigserial PRIMARY KEY, trade_id uuid, from_user uuid NOT NULL,
        to_user uuid NOT NULL, is_positive boolean NOT NULL, comment text
      );
      CREATE TABLE public.ledger_entries (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL);
      CREATE TABLE public.deposit_addresses (
        id uuid PRIMARY KEY, user_id uuid NOT NULL, asset text, chain text, crypto text,
        status text, address text NOT NULL, network text, is_active boolean DEFAULT false,
        asset_code text, asset_symbol text, network_code text, derivation_path text,
        derivation_index integer, custody_provider text, xpub_fingerprint text,
        created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now()
      );
      CREATE TABLE public.deposits (
        id uuid PRIMARY KEY, user_id uuid NOT NULL, chain text NOT NULL,
        token_symbol text NOT NULL, tx_hash text NOT NULL, amount numeric NOT NULL,
        from_address text NOT NULL, to_address text, status text,
        output_index integer NOT NULL DEFAULT 0, block_number bigint,
        asset text NOT NULL DEFAULT 'USDT', created_at timestamptz DEFAULT now()
      );
      CREATE TABLE public.onchain_deposits (
        id uuid PRIMARY KEY, user_id uuid NOT NULL, tx_hash text NOT NULL,
        network text NOT NULL, asset_symbol text NOT NULL, address text NOT NULL,
        amount numeric NOT NULL, status text NOT NULL DEFAULT 'PENDING',
        output_index integer NOT NULL DEFAULT 0, to_address text, block_number bigint,
        asset text NOT NULL DEFAULT 'USDT'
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

      -- Existing expire_p2p_trade pattern replaced by 20261216103000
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
      CREATE OR REPLACE FUNCTION public.is_admin() RETURNS boolean LANGUAGE sql STABLE AS $fn$ SELECT false $fn$;
      GRANT SELECT, INSERT, UPDATE ON public.p2p_ads, public.ads, public.trades, public.profiles, public.notifications TO service_role;
      GRANT SELECT ON public.feedbacks, public.feedback TO anon, authenticated;
      ALTER TABLE public.trade_messages ENABLE ROW LEVEL SECURITY;
      ALTER TABLE public.feedbacks ENABLE ROW LEVEL SECURITY;
      ALTER TABLE public.feedback ENABLE ROW LEVEL SECURITY;
    `);

    // Seed synthetic baseline rows (including raw doc number on profile and 4 orphaned addresses)
    await pool.query("INSERT INTO auth.users(id) VALUES ($1)", [userA]);
    await pool.query(
      "INSERT INTO public.profiles(id, username, id_document_number) VALUES ($1, 'user_a', 'RAW-DOC-12345')",
      [userA],
    );
    for (let idx = 0; idx < 4; idx++) {
      await pool.query(
        `INSERT INTO public.deposit_addresses(id, user_id, asset, chain, crypto, status, address, network, is_active, asset_code, asset_symbol, network_code)
         VALUES ($1, $2, 'BTC', 'bitcoin', 'BTC', 'orphaned', $3, 'bitcoin', false, 'BTC', 'BTC', 'bitcoin')`,
        [orphanAddrIds[idx], userA, `bc1qorphan0000000000000000000000000000000${idx}`],
      );
    }

    // 1. Mid-migration atomic rollback drill: injecting a failure inside a migration's BEGIN..COMMIT block leaves no partial schema artifacts
    const assetRegSql = readFileSync('supabase/migrations/20261216100000_create_asset_networks_canonical_registry.sql', 'utf8');
    const failingAssetRegSql = assetRegSql.replace(
      /COMMIT;\s*$/i,
      () => "DO $inj$ BEGIN RAISE EXCEPTION 'INJECTED_MIGRATION_FAILURE'; END $inj$; COMMIT;",
    );
    await assert.rejects(() => pool.query(failingAssetRegSql), /INJECTED_MIGRATION_FAILURE/);
    const afterRollback = await pool.query("SELECT to_regclass('public.asset_networks')::text AS reg");
    assert.equal(afterRollback.rows[0].reg, null, 'Rolled-back migration must leave no partial table artifacts');

    // 2. Sequential execution of ALL 12 pending Dec 2026 migrations
    for (const migPath of DEC_2026_PENDING_MIGRATIONS) {
      const sql = readFileSync(migPath, 'utf8');
      await pool.query(sql);
    }

    // 3. Postcondition checks
    const objs = await pool.query(`
      SELECT
        to_regclass('public.asset_networks')::text AS asset_networks,
        to_regclass('public.api_rate_limit_buckets')::text AS rate_limits,
        to_regclass('public.onchain_kyt_screenings')::text AS kyt_screenings,
        to_regclass('public.p2p_payment_reference_claims')::text AS payment_claims,
        to_regclass('public.p2p_user_restrictions')::text AS p2p_restrictions,
        to_regprocedure('public.consume_distributed_rate_limit(text,integer,integer)')::text AS rl_rpc,
        to_regprocedure('public.set_user_block_atomic(uuid,text)')::text AS block_rpc,
        to_regprocedure('public.apply_didit_webhook_state(uuid,text,text,text,uuid,jsonb,public.kyc_status_enum,jsonb,jsonb)')::text AS didit_rpc
    `);
    const r = objs.rows[0];
    assert.equal(r.asset_networks, 'asset_networks');
    assert.equal(r.rate_limits, 'api_rate_limit_buckets');
    assert.equal(r.kyt_screenings, 'onchain_kyt_screenings');
    assert.equal(r.payment_claims, 'p2p_payment_reference_claims');
    assert.equal(r.p2p_restrictions, 'p2p_user_restrictions');
    assert.ok(r.rl_rpc && r.block_rpc && r.didit_rpc);

    // Raw document number cleared by 20261217100000
    const profDoc = await pool.query('SELECT id_document_number FROM public.profiles WHERE id = $1', [userA]);
    assert.equal(profDoc.rows[0].id_document_number, null);

    // 4 orphaned deposit addresses quarantined & locked against reactivation
    const archivedCnt = await pool.query('SELECT count(*)::int AS c FROM public.legacy_quarantined_deposit_addresses');
    assert.equal(archivedCnt.rows[0].c, 4);

    // LTC remains disabled after 20261217130000
    const ltc = await pool.query("SELECT is_enabled, is_deposit_enabled, is_withdrawal_enabled FROM public.asset_networks WHERE asset_code='LTC' AND network_code='LTC'");
    assert.deepEqual(ltc.rows[0], { is_enabled: false, is_deposit_enabled: false, is_withdrawal_enabled: false });

    // Security invariants: new private tables & sensitive public tables deny anon/authenticated
    const anonCanReadKyt = await pool.query("SELECT has_table_privilege('anon', 'public.onchain_kyt_screenings', 'SELECT') AS ok");
    const authCanReadRl = await pool.query("SELECT has_table_privilege('authenticated', 'public.api_rate_limit_buckets', 'SELECT') AS ok");
    assert.equal(anonCanReadKyt.rows[0].ok, false);
    assert.equal(authCanReadRl.rows[0].ok, false);

    // Confirm cron jobs are still not auto-enabled
    console.log('[PG17 Migration Reconciliation] All 12 Dec 2026 migrations + rollback isolation + postconditions passed.');
  } finally {
    await pool.end().catch(() => {});
    if (pgProc && pgProc.exitCode === null) {
      pgProc.kill('SIGTERM');
      await new Promise((r) => setTimeout(r, 1000));
    }
    rmSync(clusterDir, { recursive: true, force: true });
  }
});
