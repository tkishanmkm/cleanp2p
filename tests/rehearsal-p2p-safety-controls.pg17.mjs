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

test('disposable PG17 P2P rehearsal: 3-active-trade cap, ad auto-hide/restore, 3-strike seller cooldown, buyer cancels, 30d reputation, ad spam & UTR/receipt fraud', { skip: SKIP_REASON }, async () => {
  const clusterDir = mkdtempSync(join(tmpdir(), 'wayones-p2p-safety-pg17-'));
  const port = 59400 + (process.pid % 400);
  const host = '127.0.0.1';
  let pgProc = null;
  let startupError = '';
  const pool = new pg.Pool({ host, port, user: 'postgres', database: 'postgres' });

  const sellerId = '11111111-1111-4111-8111-111111111111';
  const buyer1 = '22222222-2222-4222-8222-222222222222';
  const buyer2 = '33333333-3333-4333-8333-333333333333';
  const buyer3 = '44444444-4444-4444-8444-444444444444';
  const buyer4 = '55555555-5555-4555-8555-555555555555';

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

    // Bootstrap minimal production-faithful public schema
    await pool.query([
      'CREATE ROLE anon NOLOGIN;',
      'CREATE ROLE authenticated NOLOGIN;',
      'CREATE ROLE service_role NOLOGIN;',
      'GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;',
      'CREATE SCHEMA auth;',
      'GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;',
      "CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $fn$ SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid $fn$;",
      "CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $fn$ SELECT NULLIF(current_setting('request.jwt.claim.role', true), '') $fn$;",
      "CREATE TABLE public.profiles (id uuid PRIMARY KEY, status text DEFAULT 'active', account_status text DEFAULT 'ACTIVE', is_banned boolean DEFAULT false, is_restricted boolean DEFAULT false, is_suspended boolean DEFAULT false, is_on_hold boolean DEFAULT false, is_emergency_frozen boolean DEFAULT false, is_minor_restricted boolean DEFAULT false);",
      "CREATE TABLE public.ads (id text PRIMARY KEY, public_ad_id text, user_id uuid NOT NULL, type text, asset_symbol text, fiat_symbol text, price numeric, min_limit numeric, max_limit numeric, active boolean DEFAULT true, is_active boolean DEFAULT true, status text DEFAULT 'active', is_deleted boolean DEFAULT false, updated_at timestamptz DEFAULT now());",
      "CREATE TABLE public.p2p_ads (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), public_ad_id text, user_id uuid NOT NULL, ad_type text, type text, asset_symbol text, crypto_currency text, coin text, fiat_symbol text, fiat_currency text, price numeric, min_limit numeric, max_limit numeric, active boolean DEFAULT true, is_active boolean DEFAULT true, status text DEFAULT 'ACTIVE', is_deleted boolean DEFAULT false, created_at timestamptz DEFAULT now());",
      "CREATE TABLE public.trades (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), public_id text, buyer_id text NOT NULL, seller_id text NOT NULL, crypto text DEFAULT 'USDT', fiat_currency text DEFAULT 'USD', status text DEFAULT 'created', escrow_status text DEFAULT 'escrow_locked', is_disputed boolean DEFAULT false, paid_at timestamptz, marked_paid_at timestamptz, released_at timestamptz, completed_at timestamptz, created_at timestamptz DEFAULT now());",
      "CREATE TABLE public.disputes (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), trade_id uuid REFERENCES public.trades(id), status text DEFAULT 'open', winner_id uuid, created_at timestamptz DEFAULT now());",
      "CREATE TABLE public.notifications (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL, title text, message text, type text, read boolean DEFAULT false, is_read boolean DEFAULT false, dedupe_key text, metadata jsonb DEFAULT '{}'::jsonb, created_at timestamptz DEFAULT now(), UNIQUE(user_id, dedupe_key));",
      "GRANT SELECT, INSERT, UPDATE ON public.p2p_ads, public.ads, public.trades, public.profiles, public.notifications TO service_role;",
      "GRANT SELECT, INSERT ON public.trades TO authenticated;",
    ].join('\n'));
    await pool.query("INSERT INTO public.profiles (id) VALUES ($1), ($2), ($3), ($4), ($5);", [sellerId, buyer1, buyer2, buyer3, buyer4]);

    const normalizeLf = (value) => value.replace(/\r\n/g, '\n');
    // Apply P2P safety, appeal ownership/deduplication, active-trade count, and capacity RPC hardening migrations
    for (const migFile of [
      'supabase/migrations/20261217090000_p2p_three_active_trade_cap_and_capacity_ads.sql',
      'supabase/migrations/20261217091000_p2p_reliability_strikes_cancellations_reputation_appeals.sql',
      'supabase/migrations/20261217092000_p2p_ad_spam_guard_and_fraud_evidence_registry.sql',
      'supabase/migrations/20261220054417_harden_p2p_appeal_reference_ownership.sql',
      'supabase/migrations/20261220070217_fail_closed_active_trade_count_rpc.sql',
      'supabase/migrations/20261220073514_fail_closed_p2p_capacity_rpc.sql',
      'supabase/migrations/20261220073702_prevent_duplicate_pending_p2p_appeals.sql',
      'supabase/migrations/20261220073725_restrict_p2p_helper_rpc_acl.sql',
    ]) {
      const sql = readFileSync(migFile, 'utf8');
      if (migFile === 'supabase/migrations/20261220073514_fail_closed_p2p_capacity_rpc.sql') {
        // Exercise the legacy declaration/identity generation first.
        const legacyDefinition = normalizeLf((await pool.query(
          "SELECT pg_catalog.pg_get_functiondef('public.compute_user_p2p_30d_reputation(uuid)'::regprocedure) AS definition",
        )).rows[0].definition);
        const legacyDeclaration = normalizeLf(`DECLARE
  v_now timestamptz := pg_catalog.clock_timestamp();`);
        const legacyNullGuard = normalizeLf(`  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'User ID required' USING ERRCODE = '22023';
  END IF;`);
        assert.ok(legacyDefinition.includes(legacyDeclaration), 'legacy declaration source anchor exists');
        assert.ok(legacyDefinition.includes(legacyNullGuard), 'legacy null-ID identity anchor exists');

        await pool.query(sql);
        let rewritten = normalizeLf((await pool.query(
          "SELECT pg_catalog.pg_get_functiondef('public.compute_user_p2p_30d_reputation(uuid)'::regprocedure) AS definition",
        )).rows[0].definition);
        assert.ok(rewritten.includes('WAYONES_P2P_REPUTATION_CALLER_BOUNDARY_V1'));
        assert.equal(/\n[ \t]+IF v_role NOT IN \('service_role', 'postgres'\)/.test(rewritten), false);

        // Restore the exact shape of the reviewed deployed intermediate
        // production generation: caller/role variables plus its self-only
        // predicate after the null-ID check. The migration must replace both.
        const productionDeclaration = normalizeLf(`DECLARE
  v_caller_id uuid := (SELECT auth.uid());
  v_role text := COALESCE(
    NULLIF((SELECT auth.role()), ''),
    NULLIF(pg_catalog.current_setting('role', true), ''),
    current_user
  );
  v_now timestamptz := pg_catalog.clock_timestamp();`);
        const productionIdentity = normalizeLf(`${legacyNullGuard}

  IF v_role NOT IN ('service_role', 'postgres')
     AND (v_caller_id IS NULL OR v_caller_id IS DISTINCT FROM p_user_id) THEN
    RAISE EXCEPTION 'Cannot inspect another user P2P reputation.'
      USING ERRCODE = '42501';
  END IF;`);
        const productionGenerationDefinition = legacyDefinition
          .replace(legacyDeclaration, productionDeclaration)
          .replace(legacyNullGuard, productionIdentity);
        assert.notEqual(productionGenerationDefinition, legacyDefinition, 'production-generation source transformation applied');
        await pool.query(productionGenerationDefinition);
        const restoredProductionDefinition = normalizeLf((await pool.query(
          "SELECT pg_catalog.pg_get_functiondef('public.compute_user_p2p_30d_reputation(uuid)'::regprocedure) AS definition",
        )).rows[0].definition);
        assert.ok(
          restoredProductionDefinition.includes(productionDeclaration),
          'database round-trip preserves the complete production declaration anchor',
        );
        assert.ok(
          restoredProductionDefinition.includes(productionIdentity),
          'database round-trip preserves the complete production identity guard anchor',
        );

        // The second application exercises the production-specific complete
        // identity anchor and proves idempotent replacement without leaving
        // the old self-only predicate in place.
        await pool.query(sql);
        rewritten = normalizeLf((await pool.query(
          "SELECT pg_catalog.pg_get_functiondef('public.compute_user_p2p_30d_reputation(uuid)'::regprocedure) AS definition",
        )).rows[0].definition);
        assert.ok(rewritten.includes('WAYONES_P2P_REPUTATION_CALLER_BOUNDARY_V1'));
        assert.ok(rewritten.includes('pg_catalog.pg_trigger_depth() = 0'));
        assert.equal(/\n[ \t]+IF v_role NOT IN \('service_role', 'postgres'\)/.test(rewritten), false);
      } else {
        await pool.query(sql);
      }
    }

    // Seed seller ads: 1 manual paused ad + 2 active ads across different pairs
    await pool.query("INSERT INTO public.ads (id, public_ad_id, user_id, type, asset_symbol, fiat_symbol, price, min_limit, max_limit, active, is_active, status) VALUES ('AD_CAP_1', 'AD_CAP_1', $1, 'SELL', 'USDT', 'USD', 1.01, 10, 1000, true, true, 'active'), ('AD_MAN_2', 'AD_MAN_2', $1, 'SELL', 'BTC', 'INR', 9000000, 1000, 50000, false, false, 'paused')", [sellerId]);
    await pool.query("UPDATE public.ads SET pause_reason = 'manual_owner' WHERE id = 'AD_MAN_2'");
    await pool.query("INSERT INTO public.p2p_ads (public_ad_id, user_id, ad_type, type, asset_symbol, crypto_currency, coin, fiat_symbol, fiat_currency, price, min_limit, max_limit, active, is_active, status) VALUES ('AD_CAP_1', $1, 'sell', 'SELL', 'USDT', 'USDT', 'USDT', 'USD', 'USD', 1.01, 10, 1000, true, true, 'ACTIVE'), ('AD_MAN_2', $1, 'sell', 'SELL', 'BTC', 'BTC', 'BTC', 'INR', 'INR', 9000000, 1000, 50000, false, false, 'PAUSED')", [sellerId]);
    await pool.query("UPDATE public.p2p_ads SET pause_reason = 'manual_owner' WHERE public_ad_id = 'AD_MAN_2'");

    // 1. User 0 -> 1 -> 2 -> 3 across roles (2 as seller, 1 as buyer), coins & states (paid, disputed, created)
    const t1 = 'aaaa0000-0000-4000-8000-000000000001';
    const t2 = 'aaaa0000-0000-4000-8000-000000000002';
    const t3 = 'aaaa0000-0000-4000-8000-000000000003';
    await pool.query("INSERT INTO public.trades (id, buyer_id, seller_id, crypto, fiat_currency, status, escrow_status) VALUES ($1, $2, $3, 'USDT', 'USD', 'paid', 'escrow_locked')", [t1, buyer1, sellerId]);
    await pool.query("INSERT INTO public.trades (id, buyer_id, seller_id, crypto, fiat_currency, status, escrow_status, is_disputed) VALUES ($1, $2, $3, 'BTC', 'INR', 'disputed', 'escrow_locked', true)", [t2, buyer2, sellerId]);
    // Mix role: sellerId acts as buyer in t3
    await pool.query("INSERT INTO public.trades (id, buyer_id, seller_id, crypto, fiat_currency, status, escrow_status) VALUES ($1, $2, $3, 'ETH', 'EUR', 'created', 'escrow_locked')", [t3, sellerId, buyer3]);

    // 4th trade MUST fail (ACTIVE_TRADE_LIMIT_REACHED), and public active ad AD_CAP_1 auto-hidden
    await assert.rejects(
      () => pool.query("INSERT INTO public.trades (buyer_id, seller_id, crypto, fiat_currency, status, escrow_status) VALUES ($1, $2, 'LTC', 'USD', 'created', 'escrow_locked')", [buyer4, sellerId]),
      (err) => err.message.includes('Active trade limit reached (3 / 3'),
    );

    const hiddenCheck = await pool.query("SELECT active, status, pause_reason, paused_by_system, auto_restore_eligible FROM public.p2p_ads WHERE public_ad_id = 'AD_CAP_1'");
    assert.equal(hiddenCheck.rows[0].active, false);
    assert.equal(hiddenCheck.rows[0].pause_reason, 'active_trade_cap');
    assert.equal(hiddenCheck.rows[0].auto_restore_eligible, true);

    const notifCheck = await pool.query("SELECT metadata->>'code' AS code FROM public.notifications WHERE user_id = $1", [sellerId]);
    assert.ok(notifCheck.rows.some(r => r.code === 'ACTIVE_TRADE_LIMIT_REACHED'));

    // Mismatched terminal state (status=cancelled, escrow_status=escrow_locked) MUST NOT free capacity!
    await pool.query("UPDATE public.trades SET status = 'cancelled' WHERE id = $1", [t3]);
    await assert.rejects(
      () => pool.query("INSERT INTO public.trades (buyer_id, seller_id, crypto, fiat_currency, status, escrow_status) VALUES ($1, $2, 'LTC', 'USD', 'created', 'escrow_locked')", [buyer4, sellerId]),
      /Active trade limit reached/,
    );

    // Concurrent attempt check at limit 2 -> 2 concurrent inserts, max 1 succeeds (never 4!)
    await pool.query("UPDATE public.trades SET status = 'cancelled', escrow_status = 'cancelled' WHERE id = $1", [t3]);
    const capAfterCancel = await pool.query("SELECT active, pause_reason FROM public.p2p_ads WHERE public_ad_id IN ('AD_CAP_1', 'AD_MAN_2') ORDER BY public_ad_id");
    assert.equal(capAfterCancel.rows.find(r => r.pause_reason === 'manual_owner' || r.active === false)?.active, false, 'manual_owner ad stayed paused');
    const restoredAd = await pool.query("SELECT active, pause_reason FROM public.p2p_ads WHERE public_ad_id = 'AD_CAP_1'");
    assert.equal(restoredAd.rows[0].active, true, 'capacity-paused ad auto-restored when active trades dropped < 3');

    const concurrentInserts = await Promise.allSettled([
      pool.query("INSERT INTO public.trades (buyer_id, seller_id, crypto, fiat_currency, status, escrow_status) VALUES ($1, $2, 'USDT', 'USD', 'created', 'escrow_locked')", [buyer1, sellerId]),
      pool.query("INSERT INTO public.trades (buyer_id, seller_id, crypto, fiat_currency, status, escrow_status) VALUES ($1, $2, 'USDT', 'USD', 'created', 'escrow_locked')", [buyer4, sellerId]),
    ]);
    const okCount = concurrentInserts.filter(r => r.status === 'fulfilled').length;
    const failCount = concurrentInserts.filter(r => r.status === 'rejected').length;
    assert.equal(okCount, 1);
    assert.equal(failCount, 1);

    // Clear down active trades on sellerId before testing seller 3-strike & ad spam
    await pool.query("UPDATE public.trades SET status = 'completed', escrow_status = 'released', is_disputed = false WHERE seller_id = $1 OR buyer_id = $1", [sellerId]);

    // 2. Seller Non-Response 3-Strike & No-Fault Exclusions
    const client = await pool.connect();
    try {
      await client.query("SELECT set_config('request.jwt.claim.role', 'service_role', false)");
      await client.query("SET role service_role");

      // Check CHECK constraint prevents no-fault from counting as strike
      await assert.rejects(
        () => client.query("INSERT INTO public.p2p_responsibility_events (event_dedupe_key, subject_user_id, event_kind, fault_actor, counts_as_strike) VALUES ('bad_nofault', $1, 'platform_outage', 'platform', true)", [sellerId]),
        /p2p_no_fault_excluded_from_strikes/,
      );
      // Unmet deadline rejected
      await assert.rejects(
        () => client.query("SELECT public.record_p2p_responsibility_event('nr_early', $1, $2, 'seller_non_response', 'seller', true, now() - interval '10 minutes', now() + interval '10 minutes', '{}'::jsonb, NULL)", [sellerId, t1]),
        /Seller non-response requires/,
      );

      // Duplicate dedupe key does NOT double count
      const d1 = await client.query("SELECT public.record_p2p_responsibility_event('nr_1', $1, $2, 'seller_non_response', 'seller', true, now() - interval '20 minutes', now() - interval '5 minutes', '{}'::jsonb, NULL) AS res", [sellerId, t1]);
      assert.equal(d1.rows[0].res.idempotent_replay, false);
      const d1Dup = await client.query("SELECT public.record_p2p_responsibility_event('nr_1', $1, $2, 'seller_non_response', 'seller', true, now() - interval '20 minutes', now() - interval '5 minutes', '{}'::jsonb, NULL) AS res", [sellerId, t1]);
      assert.equal(d1Dup.rows[0].res.idempotent_replay, true);

      await client.query("SELECT public.record_p2p_responsibility_event('nr_2', $1, $2, 'seller_non_response', 'seller', true, now() - interval '20 minutes', now() - interval '5 minutes', '{}'::jsonb, NULL)", [sellerId, t1]);
      // 3rd strike triggers 6h cooldown + pauses ads!
      const d3 = await client.query("SELECT public.record_p2p_responsibility_event('nr_3', $1, $2, 'seller_non_response', 'seller', true, now() - interval '20 minutes', now() - interval '5 minutes', '{}'::jsonb, NULL) AS res", [sellerId, t1]);
      assert.ok(d3.rows[0].res.restriction_id);
      assert.equal(d3.rows[0].res.requires_admin_review, false);

      // Cooldown blocks new trades
      await assert.rejects(
        () => pool.query("INSERT INTO public.trades (buyer_id, seller_id, crypto, fiat_currency, status, escrow_status) VALUES ($1, $2, 'USDT', 'USD', 'created', 'escrow_locked')", [buyer4, sellerId]),
        /currently under an active P2P new-trade cooldown/,
      );

      // Expire 1st cooldown & verify clean expiry
      await client.query("UPDATE public.p2p_user_restrictions SET expires_at = now() - interval '1 minute' WHERE id = $1", [d3.rows[0].res.restriction_id]);
      const expRes = await client.query("SELECT public.expire_and_restore_eligible_p2p_restrictions($1) AS n", [sellerId]);
      assert.equal(expRes.rows[0].n, 1);
      // Cooldown ad remains NOT auto-restored (only active_trade_cap restores automatically!)
      const nrAd = await client.query("SELECT active, pause_reason FROM public.p2p_ads WHERE public_ad_id = 'AD_CAP_1'");
      assert.equal(nrAd.rows[0].active, false);
      assert.equal(nrAd.rows[0].pause_reason, 'non_response_cooldown');

      // 3. Buyer 3 at-fault cancellations in 24h -> buy_only cooldown
      await client.query("SELECT public.record_p2p_responsibility_event('bc_1', $1, $2, 'buyer_fault_cancel', 'buyer', true, NULL, NULL, '{}'::jsonb, NULL)", [buyer1, t1]);
      await client.query("SELECT public.record_p2p_responsibility_event('bc_2', $1, $2, 'buyer_fault_cancel', 'buyer', true, NULL, NULL, '{}'::jsonb, NULL)", [buyer1, t1]);
      const bc3 = await client.query("SELECT public.record_p2p_responsibility_event('bc_3', $1, $2, 'buyer_fault_cancel', 'buyer', true, NULL, NULL, '{}'::jsonb, NULL) AS res", [buyer1, t1]);
      assert.ok(bc3.rows[0].res.restriction_id);

      // 4. Reputation metrics + Payment UTR/Receipt Proof fraud claim
      const rep = await client.query("SELECT public.compute_user_p2p_30d_reputation($1) AS r", [sellerId]);
      assert.equal(rep.rows[0].r.seller_non_responses, 3);
      assert.equal(typeof rep.rows[0].r.completion_rate, 'number');

      const claim1 = await client.query("SELECT public.record_p2p_payment_proof_claim($1, $2, 'utr_hash_123', 'sha_img_123', 'Alice Smith', 'Alice Smith') AS c", [t1, buyer1]);
      assert.equal(claim1.rows[0].c.duplicate_reference_detected, false);
      assert.equal(claim1.rows[0].c.payer_name_match_status, 'matched');

      const claim2 = await client.query("SELECT public.record_p2p_payment_proof_claim($1, $2, 'utr_hash_123', 'sha_img_123', 'Random Mule Co', 'Bob Buyer') AS c", [t2, buyer2]);
      assert.equal(claim2.rows[0].c.duplicate_reference_detected, true);
      assert.equal(claim2.rows[0].c.duplicate_receipt_detected, true);
      assert.equal(claim2.rows[0].c.payer_name_match_status, 'mismatch_flagged');
      assert.equal(claim2.rows[0].c.escalate_manual_review, true);

      // 5. Appeal references must be self-owned and linked to the restriction.
      const buyerRestrictionId = bc3.rows[0].res.restriction_id;
      const sellerRestrictionId = d3.rows[0].res.restriction_id;
      const buyerEventId = (await client.query(
        "SELECT id FROM public.p2p_responsibility_events WHERE event_dedupe_key = 'bc_3' AND subject_user_id = $1",
        [buyer1],
      )).rows[0].id;
      const sellerEventId = (await client.query(
        "SELECT id FROM public.p2p_responsibility_events WHERE event_dedupe_key = 'nr_3' AND subject_user_id = $1",
        [sellerId],
      )).rows[0].id;
      const unrelatedEvent = await client.query(
        "SELECT public.record_p2p_responsibility_event('appeal_unlinked_event', $1, NULL, 'platform_outage', 'platform', false, NULL, NULL, '{}'::jsonb, NULL) AS res",
        [buyer1],
      );
      assert.equal(unrelatedEvent.rows[0].res.idempotent_replay, false);
      const unrelatedEventId = (await client.query(
        "SELECT id FROM public.p2p_responsibility_events WHERE event_dedupe_key = 'appeal_unlinked_event'",
      )).rows[0].id;

      const serviceRoleCheck = await pool.connect();
      try {
        await serviceRoleCheck.query("SELECT set_config('request.jwt.claim.role', 'service_role', false)");
        await serviceRoleCheck.query('SET ROLE service_role');
        const serviceRoleActiveCount = await serviceRoleCheck.query('SELECT public.count_user_active_trades($1) AS count', [buyer2]);
        assert.ok(Number.isInteger(serviceRoleActiveCount.rows[0].count), 'service_role can query active trade count');
        const serviceRoleCapacity = await serviceRoleCheck.query('SELECT public.get_user_p2p_trade_capacity($1) AS capacity', [buyer1]);
        assert.equal(serviceRoleCapacity.rows[0].capacity.user_id, buyer1, 'service_role can query capacity');
        assert.equal((await serviceRoleCheck.query("SELECT has_function_privilege('service_role', 'public.compute_user_p2p_30d_reputation(uuid)', 'EXECUTE') AS allowed")).rows[0].allowed, true, 'service_role retains reputation RPC execution');
        assert.equal(
          (await serviceRoleCheck.query("SELECT has_function_privilege('service_role', 'public.submit_p2p_appeal(uuid,uuid,uuid,text,jsonb)', 'EXECUTE') AS allowed")).rows[0].allowed,
          false,
          'service_role cannot invoke a self-service authenticated appeal RPC',
        );
        await assert.rejects(
          () => serviceRoleCheck.query("SELECT public.submit_p2p_appeal(NULL, NULL, NULL, 'server-role appeal attempt', '[]'::jsonb)"),
          /permission denied/i,
        );
      } finally {
        await serviceRoleCheck.query('RESET ROLE').catch(() => undefined);
        serviceRoleCheck.release();
      }

      const appealClient = await pool.connect();
      try {
        await appealClient.query("SELECT set_config('request.jwt.claim.role', 'authenticated', false)");
        await appealClient.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [buyer1]);
        await appealClient.query("SET ROLE authenticated");

        const validAppeal = await appealClient.query(
          "SELECT public.submit_p2p_appeal($1, $2, $3, $4, '[]'::jsonb) AS result",
          [buyerRestrictionId, buyerEventId, t1, 'I am appealing this P2P restriction.'],
        );
        assert.equal(validAppeal.rows[0].result.success, true);
        assert.equal(validAppeal.rows[0].result.status, 'pending');
        await assert.rejects(
          () => appealClient.query(
            "SELECT public.submit_p2p_appeal($1, $2, $3, $4, '[]'::jsonb)",
            [buyerRestrictionId, buyerEventId, t1, 'I am submitting a duplicate appeal.'],
          ),
          (err) => err.code === '23505' && String(err.constraint || '').startsWith('p2p_appeals_one_pending_per_'),
        );

        await assert.rejects(
          () => appealClient.query('SELECT public.count_user_active_trades($1)', [buyer1]),
          (err) => err.code === '42501' || err.code === '0A000',
          'authenticated browser role cannot directly execute the internal count helper',
        );
        await assert.rejects(
          () => appealClient.query('SELECT public.get_user_p2p_trade_capacity($1)', [buyer1]),
          (err) => err.code === '42501' || err.code === '0A000',
          'authenticated browser role cannot directly execute the service-only capacity RPC',
        );
        assert.equal(
          (await appealClient.query("SELECT has_function_privilege('authenticated', 'public.compute_user_p2p_30d_reputation(uuid)', 'EXECUTE') AS allowed")).rows[0].allowed,
          false,
          'authenticated browser role has no direct reputation RPC grant',
        );

        await assert.rejects(
          () => appealClient.query(
            "SELECT public.submit_p2p_appeal($1, NULL, NULL, $2, '[]'::jsonb)",
            [sellerRestrictionId, 'I am appealing another user restriction.'],
          ),
          (err) => err.code === '42501' && err.message.includes('another user restriction'),
        );
        await assert.rejects(
          () => appealClient.query(
            "SELECT public.submit_p2p_appeal(NULL, $1, NULL, $2, '[]'::jsonb)",
            [sellerEventId, 'I am appealing another user event.'],
          ),
          (err) => err.code === '42501' && err.message.includes('another user responsibility event'),
        );
        await assert.rejects(
          () => appealClient.query(
            "SELECT public.submit_p2p_appeal(NULL, NULL, $1, $2, '[]'::jsonb)",
            [t2, 'I am appealing another user trade.'],
          ),
          (err) => err.code === '42501' && err.message.includes('do not participate'),
        );
        await assert.rejects(
          () => appealClient.query(
            "SELECT public.submit_p2p_appeal($1, $2, NULL, $3, '[]'::jsonb)",
            [buyerRestrictionId, unrelatedEventId, 'I am appealing an unrelated event.'],
          ),
          (err) => err.code === '42501' && err.message.includes('not linked to the supplied restriction'),
        );
        await assert.rejects(
          () => appealClient.query(
            "SELECT public.submit_p2p_appeal(NULL, NULL, NULL, $1, '[]'::jsonb)",
            ['I am submitting an empty appeal.'],
          ),
          (err) => err.code === '22023' && err.message.includes('must reference'),
        );
        await assert.rejects(
          () => appealClient.query(
            "SELECT public.submit_p2p_appeal($1, $2, $3, $4, '{}'::jsonb)",
            [buyerRestrictionId, buyerEventId, t1, 'I am appealing with invalid evidence.'],
          ),
          (err) => err.code === '22023' && err.message.includes('must be a JSON array'),
        );
        const tooManyEvidenceRefs = JSON.stringify(Array.from({ length: 21 }, (_, index) => `evidence-${index}`));
        await assert.rejects(
          () => appealClient.query(
            "SELECT public.submit_p2p_appeal($1, $2, $3, $4, $5::jsonb)",
            [buyerRestrictionId, buyerEventId, t1, 'I am appealing with too many evidence references.', tooManyEvidenceRefs],
          ),
          (err) => err.code === '22023' && err.message.includes('exceed the allowed limit'),
        );

        await appealClient.query('RESET ROLE');
        const appealCount = await appealClient.query(
          "SELECT count(*)::int AS count FROM public.p2p_appeals WHERE user_id = $1",
          [buyer1],
        );
        assert.equal(appealCount.rows[0].count, 1, 'only the valid self-owned appeal is persisted');
      } finally {
        await appealClient.query('RESET ROLE').catch(() => undefined);
        appealClient.release();
      }
    } finally {
      client.release();
    }

    // 6. Ad Spam Limits: max 3 active ads per pair + duplicate rejection
    await pool.query("INSERT INTO public.p2p_ads (public_ad_id, user_id, ad_type, type, asset_symbol, crypto_currency, coin, fiat_symbol, fiat_currency, price, min_limit, max_limit, active, is_active, status) VALUES ('PAIR_1', $1, 'buy', 'BUY', 'USDT', 'USDT', 'USDT', 'USD', 'USD', 1.00, 10, 500, true, true, 'ACTIVE')", [buyer3]);
    await assert.rejects(
      () => pool.query("INSERT INTO public.p2p_ads (public_ad_id, user_id, ad_type, type, asset_symbol, crypto_currency, coin, fiat_symbol, fiat_currency, price, min_limit, max_limit, active, is_active, status) VALUES ('PAIR_DUP', $1, 'buy', 'BUY', 'USDT', 'USDT', 'USDT', 'USD', 'USD', 1.00, 10, 500, true, true, 'ACTIVE')", [buyer3]),
      /Duplicate active advertisement/,
    );
    await pool.query("INSERT INTO public.p2p_ads (public_ad_id, user_id, ad_type, type, asset_symbol, crypto_currency, coin, fiat_symbol, fiat_currency, price, min_limit, max_limit, active, is_active, status) VALUES ('PAIR_2', $1, 'buy', 'BUY', 'USDT', 'USDT', 'USDT', 'USD', 'USD', 1.01, 10, 500, true, true, 'ACTIVE')", [buyer3]);
    await pool.query("INSERT INTO public.p2p_ads (public_ad_id, user_id, ad_type, type, asset_symbol, crypto_currency, coin, fiat_symbol, fiat_currency, price, min_limit, max_limit, active, is_active, status) VALUES ('PAIR_3', $1, 'buy', 'BUY', 'USDT', 'USDT', 'USDT', 'USD', 'USD', 1.02, 10, 500, true, true, 'ACTIVE')", [buyer3]);
    await assert.rejects(
      () => pool.query("INSERT INTO public.p2p_ads (public_ad_id, user_id, ad_type, type, asset_symbol, crypto_currency, coin, fiat_symbol, fiat_currency, price, min_limit, max_limit, active, is_active, status) VALUES ('PAIR_4', $1, 'buy', 'BUY', 'USDT', 'USDT', 'USDT', 'USD', 'USD', 1.03, 10, 500, true, true, 'ACTIVE')", [buyer3]),
      /Maximum of 3 active BUY USDT\/USD advertisements/,
    );

    // Authenticated trade creation must still count both counterparties inside
    // the database trigger while direct cross-user RPC inspection stays denied.
    const triggerClient = await pool.connect();
    try {
      await triggerClient.query('BEGIN');
      await triggerClient.query('SET LOCAL ROLE authenticated');
      await triggerClient.query(
        "SELECT set_config('request.jwt.claim.role', 'authenticated', true), set_config('request.jwt.claim.sub', $1, true)",
        [buyer4],
      );
      assert.equal(
        (await triggerClient.query("SELECT has_function_privilege('authenticated', 'public.count_user_active_trades(uuid)', 'EXECUTE') AS allowed")).rows[0].allowed,
        false,
        'authenticated users cannot directly execute the internal active-trade count RPC',
      );
      await triggerClient.query('SAVEPOINT sp_direct_count_rpc');
      await assert.rejects(
        () => triggerClient.query('SELECT public.count_user_active_trades($1)', [buyer3]),
        (err) => err.code === '42501' && /permission denied/i.test(err.message),
      );
      await triggerClient.query('ROLLBACK TO SAVEPOINT sp_direct_count_rpc');
      await triggerClient.query('SAVEPOINT sp_direct_cross_user_reputation');
      await assert.rejects(
        () => triggerClient.query('SELECT public.compute_user_p2p_30d_reputation($1)', [buyer3]),
        (err) => err.code === '42501' && (err.message.includes('another user P2P reputation') || err.message.includes('permission denied for function compute_user_p2p_30d_reputation')),
      );
      await triggerClient.query('ROLLBACK TO SAVEPOINT sp_direct_cross_user_reputation');
      await triggerClient.query("SELECT set_config('request.jwt.claim.sub', '', true)");
      await triggerClient.query('SAVEPOINT sp_missing_subject_reputation');
      await assert.rejects(
        () => triggerClient.query('SELECT public.compute_user_p2p_30d_reputation($1)', [buyer3]),
        (err) => err.code === '42501' && (err.message.includes('another user P2P reputation') || err.message.includes('permission denied for function compute_user_p2p_30d_reputation')),
      );
      await triggerClient.query('ROLLBACK TO SAVEPOINT sp_missing_subject_reputation');
      await triggerClient.query("SELECT set_config('request.jwt.claim.sub', $1, true)", [buyer4]);
      const triggerTrade = await triggerClient.query(
        "INSERT INTO public.trades (buyer_id, seller_id, crypto, fiat_currency, status, escrow_status) VALUES ($1, $2, 'USDT', 'USD', 'created', 'escrow_locked') RETURNING id",
        [buyer4, buyer3],
      );
      assert.ok(triggerTrade.rows[0].id, 'authenticated trigger can count the other trade participant without exposing the count RPC');
      await triggerClient.query('COMMIT');
    } catch (error) {
      await triggerClient.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      triggerClient.release();
    }
  } finally {
    await pool.end().catch(() => undefined);
    if (pgProc && pgProc.exitCode === null) {
      pgProc.kill('SIGTERM');
      await new Promise(resolve => setTimeout(resolve, 600));
    }
    rmSync(clusterDir, { recursive: true, force: true });
  }
});
