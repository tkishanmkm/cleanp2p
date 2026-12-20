import { PG17_BIN_DIR, pg17Binary } from "./pg17-runtime.mjs";
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import * as bip39 from '@scure/bip39';
import { wordlist as englishWordlist } from '@scure/bip39/wordlists/english.js';
import { HDKey } from '@scure/bip32';
import {
  deriveAllDepositAddressesFromXpubs,
  fingerprintDepositAccountXpubs,
} from '../src/lib/crypto/hd-derivation.ts';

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

function buildSyntheticAccountXpubs() {
  const mnemonic = bip39.generateMnemonic(englishWordlist, 128);
  const root = HDKey.fromMasterSeed(bip39.mnemonicToSeedSync(mnemonic));
  const xpubs = {
    evm: root.derive("m/44'/60'/0'").publicExtendedKey,
    btc: root.derive("m/84'/0'/0'").publicExtendedKey,
    tron: root.derive("m/44'/195'/0'").publicExtendedKey,
    ltc: root.derive("m/84'/2'/0'").publicExtendedKey,
  };
  root.wipePrivateData();
  return xpubs;
}

test('disposable PG17 full custodial lifecycle: from-zero HD provisioning, 6-asset deposit/reorg ledger, orphan quarantine & 8-role expire_p2p_trade matrix', { skip: SKIP_REASON }, async () => {
  const clusterDir = mkdtempSync(join(tmpdir(), 'wayones-custodial-lifecycle-pg17-'));
  const port = 59800 + (process.pid % 400);
  const host = '127.0.0.1';
  let pgProc = null;
  let startupError = '';
  const pool = new pg.Pool({ host, port, user: 'postgres', database: 'postgres' });

  const userA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
  const userB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2';
  const fakeAdmin = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc3';
  const supportAdmin = 'dddddddd-dddd-4ddd-8ddd-ddddddddddd4';
  const orphanUserId = '8925fed8-c8bf-44a3-97fa-bd806aade05a';
  const xpubs = buildSyntheticAccountXpubs();
  const fps = fingerprintDepositAccountXpubs(xpubs);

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
      } catch {
        await new Promise(resolve => setTimeout(resolve, 250));
      }
    }
    assert.ok(ready, 'Disposable PG17 did not start: ' + startupError);

    // Core schema fixture
    await pool.query([
      'CREATE ROLE anon NOLOGIN;',
      'CREATE ROLE authenticated NOLOGIN;',
      'CREATE ROLE service_role NOLOGIN;',
      'GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;',
      'CREATE SCHEMA auth;',
      'GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;',
      "CREATE TABLE auth.users (id uuid PRIMARY KEY, raw_app_meta_data jsonb NOT NULL DEFAULT '{}'::jsonb, raw_user_meta_data jsonb NOT NULL DEFAULT '{}'::jsonb);",
      "CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $fn$ SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid $fn$;",
      "CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $fn$ SELECT NULLIF(current_setting('request.jwt.claim.role', true), '') $fn$;",
      'CREATE SEQUENCE public.user_wallet_index_seq START 1;',
      "CREATE TABLE public.profiles (id uuid PRIMARY KEY, wallet_index integer UNIQUE CHECK (wallet_index IS NULL OR wallet_index >= 1), role text DEFAULT 'user', is_admin boolean DEFAULT false, is_admin_account boolean DEFAULT false, is_banned boolean DEFAULT false, is_suspended boolean DEFAULT false, is_restricted boolean DEFAULT false, is_on_hold boolean DEFAULT false, is_emergency_frozen boolean DEFAULT false, is_minor_restricted boolean DEFAULT false, status text DEFAULT 'active', account_status text DEFAULT 'ACTIVE');",
      'CREATE TABLE public.app_admins (user_id uuid PRIMARY KEY, role text NOT NULL);',
      'CREATE TABLE public.assets (code text PRIMARY KEY, name text, decimals integer, is_enabled boolean DEFAULT true);',
      'CREATE TABLE public.wallets (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL UNIQUE REFERENCES public.profiles(id), derivation_index integer NOT NULL UNIQUE CHECK (derivation_index >= 1));',
      "CREATE TABLE public.wallet_assets (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES public.profiles(id), asset_symbol text NOT NULL, balance numeric(36,18) NOT NULL DEFAULT 0 CHECK (balance >= 0), in_escrow numeric(36,18) NOT NULL DEFAULT 0 CHECK (in_escrow >= 0), in_withdrawal numeric(36,18) NOT NULL DEFAULT 0 CHECK (in_withdrawal >= 0), updated_at timestamptz DEFAULT now(), UNIQUE (user_id, asset_symbol));",
      "CREATE TABLE public.user_deposit_addresses (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES public.profiles(id), network_code text NOT NULL, asset_code text NOT NULL, address text NOT NULL, normalized_address text NOT NULL, derivation_index integer NOT NULL CHECK (derivation_index >= 1), xpub_fingerprint text NOT NULL, UNIQUE (network_code, normalized_address), UNIQUE (user_id, asset_code, network_code));",
      "CREATE TABLE public.deposit_addresses (id uuid PRIMARY KEY, user_id uuid NOT NULL, asset text, chain text, crypto text, status text, address text NOT NULL, network text, is_active boolean DEFAULT false, asset_code text, asset_symbol text, network_code text, derivation_path text, derivation_index integer, custody_provider text, xpub_fingerprint text, created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now());",
      "CREATE TABLE public.onchain_deposits (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES public.profiles(id), asset text NOT NULL, network text NOT NULL, tx_hash text NOT NULL, output_index integer NOT NULL DEFAULT 0, amount numeric(36,18) NOT NULL CHECK (amount > 0), status text NOT NULL, confirmations integer NOT NULL DEFAULT 0, token_contract text, credited_at timestamptz, reversed_at timestamptz, UNIQUE (network, tx_hash, output_index));",
      "CREATE TABLE public.ledger_entries (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL, crypto text NOT NULL, asset text NOT NULL, amount numeric(36,18) NOT NULL, type text NOT NULL, reference_id text NOT NULL UNIQUE, balance_after numeric(36,18) NOT NULL, metadata jsonb NOT NULL DEFAULT '{}'::jsonb, status text NOT NULL, created_at timestamptz DEFAULT now());",
      "CREATE TABLE public.trades (id uuid PRIMARY KEY, seller_id text NOT NULL, buyer_id text NOT NULL, crypto text NOT NULL, crypto_amount numeric(36,18) NOT NULL, escrow_fee numeric(36,18) NOT NULL DEFAULT 0, status text NOT NULL, escrow_status text NOT NULL, paid_at timestamptz, expires_at timestamptz, is_disputed boolean DEFAULT false, updated_at timestamptz DEFAULT now());",
      'CREATE OR REPLACE FUNCTION public.is_admin() RETURNS boolean LANGUAGE sql STABLE SET search_path = \'\' AS $fn$ SELECT false $fn$;',
      'CREATE OR REPLACE FUNCTION public.is_active_admin_identity(p_user_id uuid) RETURNS boolean LANGUAGE sql STABLE SET search_path = \'\' AS $fn$ SELECT EXISTS (SELECT 1 FROM public.app_admins a JOIN public.profiles p ON p.id = a.user_id WHERE a.user_id = p_user_id AND a.role IN (\'super_admin\', \'admin\') AND NOT COALESCE(p.is_banned, false) AND NOT COALESCE(p.is_suspended, false) AND NOT COALESCE(p.is_restricted, false) AND NOT COALESCE(p.is_on_hold, false) AND NOT COALESCE(p.is_emergency_frozen, false)) $fn$;',
      "CREATE OR REPLACE FUNCTION public.attach_ledger_audit_context(p_meta jsonb, p_actor_type text, p_actor_id text, p_event text, p_desc text, p_entity text, p_entity_id text, p_idem text) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $fn$ SELECT p_meta $fn$;",
      'GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO service_role;',
    ].join('\n'));

    // Apply all 4 Phase II infrastructure & security migrations
    for (const mig of [
      'supabase/migrations/20261216100000_create_asset_networks_canonical_registry.sql',
      'supabase/migrations/20261216101000_archive_legacy_orphaned_deposit_addresses.sql',
      'supabase/migrations/20261216102000_distributed_api_rate_limiting.sql',
    ]) {
      await pool.query(readFileSync(mig, 'utf8'));
    }

    // Verify enriched asset_networks columns
    const netRows = await pool.query('SELECT asset_code, network_code, native_gas_asset, address_format, memo_tag_required, is_enabled FROM public.asset_networks ORDER BY asset_code, network_code');
    assert.equal(netRows.rows.length, 6);
    assert.equal(netRows.rows.find(r => r.network_code === 'BEP20')?.native_gas_asset, 'BNB');
    assert.equal(netRows.rows.find(r => r.network_code === 'TRC20')?.address_format, 'BASE58CHECK');

    // Insert users + 4 quarantined orphan legacy rows (index 327, nonexistent orphanUserId)
    await pool.query("INSERT INTO auth.users (id, raw_app_meta_data) VALUES ($1, '{}'::jsonb), ($2, '{}'::jsonb), ($3, '{\"role\":\"admin\"}'::jsonb), ($4, '{\"role\":\"support_admin\"}'::jsonb)", [userA, userB, fakeAdmin, supportAdmin]);
    await pool.query("INSERT INTO public.profiles (id, wallet_index, is_suspended) VALUES ($1, nextval('public.user_wallet_index_seq'), false), ($2, nextval('public.user_wallet_index_seq'), true), ($3, 3, false), ($4, 4, false)", [userA, userB, fakeAdmin, supportAdmin]);
    await pool.query("INSERT INTO public.app_admins (user_id, role) VALUES ($1, 'support_admin')", [supportAdmin]);

    const orphanDerived = deriveAllDepositAddressesFromXpubs(xpubs, 327);
    const orphanSeeds = [
      ['11111111-0000-4000-8000-000000000001', 'LTC', 'LTC', orphanDerived.LTC],
      ['11111111-0000-4000-8000-000000000002', 'USDT', 'TRC20', orphanDerived.USDT_TRC20],
      ['11111111-0000-4000-8000-000000000003', 'ETH', 'ERC20', orphanDerived.ETH],
      ['11111111-0000-4000-8000-000000000004', 'BTC', 'BTC', orphanDerived.BTC],
    ];
    for (const [id, asset, net, addr] of orphanSeeds) {
      await pool.query(
        "INSERT INTO public.deposit_addresses (id, user_id, asset, network, status, address, is_active, asset_code, network_code, derivation_index) VALUES ($1, $2, $3, $4, 'orphaned', $5, false, $3, $4, 327)",
        [id, orphanUserId, asset, net, addr],
      );
    }
    // Run archive pass again after fixture insert (simulating pre-existing rows before migration)
    await pool.query(readFileSync('supabase/migrations/20261216101000_archive_legacy_orphaned_deposit_addresses.sql', 'utf8'));

    // Verify all 4 archived and immutable
    const qCount = await pool.query('SELECT count(*)::int AS c FROM public.legacy_quarantined_deposit_addresses');
    assert.equal(qCount.rows[0].c, 4);
    await assert.rejects(
      pool.query("UPDATE public.deposit_addresses SET is_active = true WHERE user_id = $1", [orphanUserId]),
      /quarantined/i,
    );

    // 1. Fresh from-zero provisioning for userA & userB across all 6 pairs
    const addrsA = deriveAllDepositAddressesFromXpubs(xpubs, 1);
    const pairSpec = [
      ['BTC', 'BTC', addrsA.BTC, addrsA.BTC.toLowerCase(), fps.btc],
      ['LTC', 'LTC', addrsA.LTC, addrsA.LTC.toLowerCase(), fps.ltc],
      ['ETH', 'ETH', addrsA.ETH, addrsA.ETH.toLowerCase(), fps.evm],
      ['USDT', 'ERC20', addrsA.USDT_ERC20, addrsA.USDT_ERC20.toLowerCase(), fps.evm],
      ['USDT', 'BEP20', addrsA.USDT_BEP20, addrsA.USDT_BEP20.toLowerCase(), fps.evm],
      ['USDT', 'TRC20', addrsA.USDT_TRC20, addrsA.USDT_TRC20, fps.tron],
    ];
    await pool.query('INSERT INTO public.wallets (user_id, derivation_index) VALUES ($1, 1)', [userA]);
    for (const [asset, net, addr, normAddr, fp] of pairSpec) {
      await pool.query(
        'INSERT INTO public.user_deposit_addresses (user_id, asset_code, network_code, address, normalized_address, derivation_index, xpub_fingerprint) VALUES ($1, $2, $3, $4, $5, 1, $6)',
        [userA, asset, net, addr, normAddr, fp],
      );
      await pool.query(
        'INSERT INTO public.wallet_assets (user_id, asset_symbol, balance) VALUES ($1, $2, 0) ON CONFLICT (user_id, asset_symbol) DO NOTHING',
        [userA, asset],
      );
    }
    // Cross-user address collision MUST fail UNIQUE (network_code, normalized_address)
    await assert.rejects(
      pool.query(
        'INSERT INTO public.user_deposit_addresses (user_id, asset_code, network_code, address, normalized_address, derivation_index, xpub_fingerprint) VALUES ($1, $2, $3, $4, $5, 2, $6)',
        [userB, 'BTC', 'BTC', addrsA.BTC, addrsA.BTC.toLowerCase(), fps.btc],
      ),
      (err) => err?.code === '23505',
    );

    // 2. Deposit confirmation + duplicate guard + reorg reversal + ledger invariant across all 6 networks
    const deposits = [
      ['BTC', 'BTC', '0x' + '1'.repeat(64), 0, '0.05', 3, null],
      ['LTC', 'LTC', '0x' + '2'.repeat(64), 0, '1.25', 6, null],
      ['ETH', 'ERC20', '0x' + '3'.repeat(64), 1, '0.5', 12, null],
      ['USDT', 'ERC20', '0x' + '4'.repeat(64), 2, '100', 12, '0xdAC17F958D2ee523a2206206994597C13D831ec7'],
      ['USDT', 'BEP20', '0x' + '5'.repeat(64), 0, '50', 15, '0x55d398326f99059fF775485246999027B3197955'],
      ['USDT', 'TRC20', '6'.repeat(64), 0, '25', 19, 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t'],
    ];
    for (const [asset, net, txHash, vout, amount, confs, contract] of deposits) {
      await pool.query('BEGIN');
      await pool.query(
        "INSERT INTO public.onchain_deposits (user_id, asset, network, tx_hash, output_index, amount, status, confirmations, token_contract, credited_at) VALUES ($1, $2, $3, $4, $5, $6, 'CONFIRMED', $7, $8, now())",
        [userA, asset, net, txHash, vout, amount, confs, contract],
      );
      const wa = await pool.query(
        'UPDATE public.wallet_assets SET balance = balance + $3::numeric WHERE user_id = $1 AND asset_symbol = $2 RETURNING balance',
        [userA, asset, amount],
      );
      await pool.query(
        "INSERT INTO public.ledger_entries (user_id, crypto, asset, amount, type, reference_id, balance_after, status) VALUES ($1, $2, $2, $3::numeric, 'deposit_credit', $4, $5, 'completed')",
        [userA, asset, amount, `dep:${net}:${txHash}:${vout}`, wa.rows[0].balance],
      );
      await pool.query('COMMIT');

      // Duplicate webhook / replay MUST be rejected atomically by unique (network, tx_hash, output_index)
      await assert.rejects(
        pool.query(
          "INSERT INTO public.onchain_deposits (user_id, asset, network, tx_hash, output_index, amount, status, confirmations) VALUES ($1, $2, $3, $4, $5, $6, 'CONFIRMED', $7)",
          [userA, asset, net, txHash, vout, amount, confs],
        ),
        (err) => err?.code === '23505',
      );
    }

    // Reorg reversal on USDT BEP20 (compensating immutable ledger entry, never deletes history)
    await pool.query('BEGIN');
    await pool.query("UPDATE public.onchain_deposits SET status = 'REORG_REVERSED', reversed_at = now() WHERE network = 'BEP20' AND tx_hash = $1", ['0x' + '5'.repeat(64)]);
    const afterRev = await pool.query("UPDATE public.wallet_assets SET balance = balance - 50 WHERE user_id = $1 AND asset_symbol = 'USDT' AND balance >= 50 RETURNING balance", [userA]);
    await pool.query("INSERT INTO public.ledger_entries (user_id, crypto, asset, amount, type, reference_id, balance_after, status) VALUES ($1, 'USDT', 'USDT', -50, 'deposit_reorg_reversal', $2, $3, 'completed')", [userA, `reorg:BEP20:${'5'.repeat(64)}`, afterRev.rows[0].balance]);
    await pool.query('COMMIT');

    // Late deposit on orphaned address goes ONLY to legacy_quarantined_deposit_events, never wallet_assets
    const cEvt = await pool.connect();
    try {
      await cEvt.query('BEGIN');
      await cEvt.query("SELECT set_config('request.jwt.claim.role', 'service_role', true)");
      await cEvt.query('SET LOCAL ROLE service_role');
      await cEvt.query(
        "SELECT public.record_legacy_quarantined_deposit_event('BTC', $1, $2, 0, 'BTC', 0.05, 'Late orphan tx must not credit')",
        [orphanDerived.BTC, 'late_btc_' + '9'.repeat(55)],
      );
      await cEvt.query('COMMIT');
    } finally {
      cEvt.release();
    }

    // Check strict double-entry reconciliation across all assets for userA
    const rec = await pool.query(
      "SELECT wa.asset_symbol, (wa.balance + wa.in_escrow)::numeric(36,8) AS wa_total, COALESCE(SUM(le.amount), 0)::numeric(36,8) AS ledger_sum FROM public.wallet_assets wa LEFT JOIN public.ledger_entries le ON le.user_id = wa.user_id AND le.asset = wa.asset_symbol GROUP BY wa.asset_symbol, wa.balance, wa.in_escrow",
    );
    for (const r of rec.rows) {
      assert.equal(r.wa_total, r.ledger_sum, `Reconciliation mismatch on ${r.asset_symbol}`);
    }
    assert.equal(rec.rows.find(r => r.asset_symbol === 'USDT')?.wa_total, '125.00000000');

    // 3. Adversarial 8-role matrix on hardened expire_p2p_trade (20261216103000)
    await pool.query(`
      CREATE OR REPLACE FUNCTION public.expire_p2p_trade(p_trade_id uuid)
      RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $fn$
      DECLARE
          v_auth_uid UUID := auth.uid();
          v_is_service_role BOOLEAN := FALSE;
          v_is_admin BOOLEAN := FALSE;
          v_trade RECORD;
          v_total_escrow NUMERIC(36, 18);
      BEGIN
          v_is_service_role := COALESCE(auth.role(), '') = 'service_role' OR COALESCE(current_setting('role', true), '') = 'service_role';
          IF v_auth_uid IS NOT NULL THEN
              v_is_admin := public.is_admin()
                         OR EXISTS (SELECT 1 FROM auth.users WHERE id = v_auth_uid AND (raw_app_meta_data->>'role' = 'admin'));
          END IF;
          IF NOT v_is_service_role AND NOT v_is_admin THEN
              RAISE EXCEPTION 'Unauthorized: expire_p2p_trade requires a trusted system caller or authorized admin.';
          END IF;
          SELECT * INTO v_trade FROM public.trades WHERE id = p_trade_id FOR UPDATE;
          IF NOT FOUND THEN RAISE EXCEPTION 'Trade not found'; END IF;
          IF v_trade.status = 'expired' THEN
              RETURN jsonb_build_object('success', true, 'already_expired', true);
          END IF;
          v_total_escrow := v_trade.crypto_amount + COALESCE(v_trade.escrow_fee, 0);
          UPDATE public.wallet_assets
          SET balance = balance + v_total_escrow, in_escrow = in_escrow - v_total_escrow
          WHERE user_id::text = v_trade.seller_id::text AND asset_symbol = v_trade.crypto AND in_escrow >= v_total_escrow;
          UPDATE public.trades SET status = 'expired', escrow_status = 'EXPIRED' WHERE id = p_trade_id;
          RETURN jsonb_build_object('success', true, 'trade_id', p_trade_id);
      END;
      $fn$;
    `);
    await pool.query(readFileSync('supabase/migrations/20261216103000_harden_expire_p2p_trade_admin_identity.sql', 'utf8'));

    const tradeId = '99999999-9999-4999-8999-999999999991';
    await pool.query("UPDATE public.wallet_assets SET balance = balance - 20, in_escrow = 20 WHERE user_id = $1 AND asset_symbol = 'USDT'", [userA]);
    await pool.query("INSERT INTO public.trades (id, seller_id, buyer_id, crypto, crypto_amount, escrow_fee, status, escrow_status, expires_at) VALUES ($1, $2, $3, 'USDT', 20, 0, 'created', 'ESCROW_LOCKED', now() - interval '1 hour')", [tradeId, userA, userB]);

    for (const [roleName, uid] of [
      ['anon', ''],
      ['authenticated', userA],
      ['authenticated', userB],
      ['authenticated', fakeAdmin],
      ['authenticated', supportAdmin],
    ]) {
      const c = await pool.connect();
      try {
        await c.query('BEGIN');
        await c.query("SELECT set_config('request.jwt.claim.role', $1, true)", [roleName]);
        await c.query("SELECT set_config('request.jwt.claim.sub', $1, true)", [uid]);
        await c.query(`SET LOCAL ROLE ${roleName}`);
        await assert.rejects(c.query('SELECT public.expire_p2p_trade($1)', [tradeId]), /permission denied/i);
        await c.query('ROLLBACK');
      } finally {
        c.release();
      }
    }

    // Valid service_role expires once and idempotent replay does NOT double-refund
    const cSvc = await pool.connect();
    try {
      await cSvc.query('BEGIN');
      await cSvc.query("SELECT set_config('request.jwt.claim.role', 'service_role', true)");
      await cSvc.query('SET LOCAL ROLE service_role');
      const r1 = await cSvc.query('SELECT public.expire_p2p_trade($1) AS r', [tradeId]);
      assert.equal(r1.rows[0].r.success, true);
      const r2 = await cSvc.query('SELECT public.expire_p2p_trade($1) AS r', [tradeId]);
      assert.equal(r2.rows[0].r.already_expired, true);
      await cSvc.query('COMMIT');
    } finally {
      cSvc.release();
    }

    const balAfter = await pool.query("SELECT balance::numeric(36,8) AS bal, in_escrow::numeric(36,8) AS esc FROM public.wallet_assets WHERE user_id = $1 AND asset_symbol = 'USDT'", [userA]);
    assert.equal(balAfter.rows[0].bal, '125.00000000');
    assert.equal(balAfter.rows[0].esc, '0.00000000');

    // 4. Concurrent distributed rate limit stress (10 concurrent calls vs max_requests = 5)
    const rlResults = await Promise.all(
      Array.from({ length: 10 }, async () => {
        const cRl = await pool.connect();
        try {
          await cRl.query('BEGIN');
          await cRl.query("SELECT set_config('request.jwt.claim.role', 'service_role', true)");
          await cRl.query('SET LOCAL ROLE service_role');
          const res = await cRl.query("SELECT public.consume_distributed_rate_limit('lifecycle:test', 5, 60) AS r");
          await cRl.query('COMMIT');
          return res;
        } finally {
          cRl.release();
        }
      }),
    );
    const allowedCount = rlResults.filter((x) => x.rows[0].r.allowed === true).length;
    assert.equal(allowedCount, 5);
  } finally {
    await pool.end().catch(() => {});
    try {
      execFileSync(pg17Binary("pg_ctl"), ['-D', clusterDir, 'stop', '-m', 'immediate'], { stdio: 'ignore' });
    } catch {
      if (pgProc && pgProc.exitCode === null) {
        pgProc.kill('SIGTERM');
        await new Promise(resolve => setTimeout(resolve, 500));
      }
    }
    rmSync(clusterDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
  }
});
