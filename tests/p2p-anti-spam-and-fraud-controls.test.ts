import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import Module from 'node:module';

const origLoad = (Module as any)._load;
(Module as any)._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'server-only') return {};
  return origLoad.call(this, request, parent, isMain);
};
import {
  MAX_ACTIVE_P2P_TRADES,
  MAX_ACTIVE_ADS_PER_PAIR,
  MIN_ADVERTISER_COMPLETION_RATE_PCT,
  MIN_ADVERTISER_SAMPLE_ORDERS,
  isConsistentlyTerminalTradeRow,
  getUserActiveTradeCapacity,
  checkUserP2PTradeCreationGuard,
  checkUserP2PAdPublishGuard,
  normalizeAndHashPaymentReference,
  analyzeP2PMessageFraudSignals,
  mapP2PRpcErrorToHttp,
  recordP2PCancellationAttribution,
} from '../src/lib/p2p-safety/p2p-policy';

function makeMockAdminClient(options: {
  capacityRpc?: any;
  capacityRpcError?: any;
  trades?: any[];
  restrictions?: any[];
  ads?: any[];
  reputationRpc?: any;
  capturedRpcs?: Array<{ fn: string; args: any }>;
}) {
  const makeQuery = (rows: any[], tableName: string) => {
    const filters: Array<(r: any) => boolean> = [];
    const chain: any = {
      select() { return chain; },
      eq(col: string, val: any) {
        filters.push((r) => r?.[col] === val);
        return chain;
      },
      or() { return chain; },
      order() { return chain; },
      limit() { return chain; },
      async maybeSingle() {
        const matched = rows.filter((r) => filters.every((f) => f(r)));
        return { data: matched[0] ?? null, error: null };
      },
      then(resolve: any) {
        const matched = rows.filter((r) => filters.every((f) => f(r)));
        return Promise.resolve({ data: matched, error: null }).then(resolve);
      },
    };
    return chain;
  };

  return {
    async rpc(fn: string, args: any) {
      options.capturedRpcs?.push({ fn, args });
      if (fn === 'get_user_p2p_trade_capacity') {
        if (options.capacityRpcError) return { data: null, error: options.capacityRpcError };
        if (options.capacityRpc !== undefined) return { data: options.capacityRpc, error: null };
        return { data: null, error: { code: '42883', message: 'function does not exist' } };
      }
      if (fn === 'compute_user_p2p_30d_reputation') {
        return { data: options.reputationRpc ?? null, error: null };
      }
      if (fn === 'record_p2p_responsibility_event') {
        return { data: { recorded: true }, error: null };
      }
      return { data: null, error: null };
    },
    from(table: string) {
      if (table === 'trades') return makeQuery(options.trades ?? [], table);
      if (table === 'p2p_user_restrictions') return makeQuery(options.restrictions ?? [], table);
      if (table === 'p2p_ads') return makeQuery(options.ads ?? [], table);
      return makeQuery([], table);
    },
  };
}

test('P2P capacity SECURITY DEFINER RPCs reject missing subjects and cross-user reads while preserving trigger-only participant evaluation', () => {
  const countRpcMigration = fs.readFileSync(
    path.join(process.cwd(), 'supabase/migrations/20261220070217_fail_closed_active_trade_count_rpc.sql'),
    'utf8',
  );
  const capacityRpcMigration = fs.readFileSync(
    path.join(process.cwd(), 'supabase/migrations/20261219191000_fail_closed_p2p_capacity_rpc.sql'),
    'utf8',
  );
  const helperAclMigration = fs.readFileSync(
    path.join(process.cwd(), 'supabase/migrations/20261220232000_restrict_p2p_helper_rpc_acl.sql'),
    'utf8',
  );

  assert.ok(countRpcMigration.includes("IF v_role = 'authenticated'"));
  assert.ok(countRpcMigration.includes('v_caller IS NULL'));
  assert.ok(countRpcMigration.includes('v_caller IS DISTINCT FROM p_user_id'));
  assert.ok(countRpcMigration.includes('pg_catalog.pg_trigger_depth() = 0'));
  assert.ok(countRpcMigration.includes("v_role NOT IN ('service_role', 'postgres')"));
  assert.ok(countRpcMigration.includes('FROM PUBLIC, anon, authenticated'));
  assert.ok(countRpcMigration.includes('TO service_role'));
  assert.equal(/TO authenticated, service_role/.test(countRpcMigration), false);

  assert.ok(capacityRpcMigration.includes('v_auth_uid IS NULL OR v_target IS DISTINCT FROM v_auth_uid'));
  assert.ok(capacityRpcMigration.includes("v_role NOT IN ('service_role', 'postgres')"));
  assert.ok(capacityRpcMigration.includes('REVOKE ALL ON FUNCTION public.get_user_p2p_trade_capacity(uuid) FROM PUBLIC, anon'));
  assert.ok(capacityRpcMigration.includes('FROM PUBLIC, anon, authenticated'));
  assert.ok(capacityRpcMigration.includes('GRANT EXECUTE ON FUNCTION public.get_user_p2p_trade_capacity(uuid) TO service_role'));
  assert.ok(capacityRpcMigration.includes('REVOKE ALL ON FUNCTION public.compute_user_p2p_30d_reputation(uuid) FROM PUBLIC, anon, authenticated'));
  assert.ok(capacityRpcMigration.includes('GRANT EXECUTE ON FUNCTION public.compute_user_p2p_30d_reputation(uuid) TO service_role'));
  assert.equal(/GRANT EXECUTE ON FUNCTION public.get_user_p2p_trade_capacity\(uuid\) TO authenticated/.test(capacityRpcMigration), false);

  assert.ok(capacityRpcMigration.includes('public.compute_user_p2p_30d_reputation(uuid)'));
  assert.ok(capacityRpcMigration.includes('pg_catalog.pg_trigger_depth() = 0'));
  assert.ok(capacityRpcMigration.includes('WAYONES_P2P_REPUTATION_CALLER_BOUNDARY_V1'));
  assert.ok(capacityRpcMigration.includes('P2P_REPUTATION_CALLER_BOUNDARY_PREFLIGHT_FAILED'));
  assert.ok(capacityRpcMigration.includes('P2P_CAPACITY_RPC_POSTFLIGHT_OWNER_PATH_OR_ACL_FAILED'));
  assert.ok(capacityRpcMigration.includes('P2P_REPUTATION_RPC_POSTFLIGHT_CALLER_BOUNDARY_MISSING'));
  assert.ok(capacityRpcMigration.includes('P2P_REPUTATION_TRIGGER_CALLER_POSTFLIGHT_FAILED'));
  assert.ok(capacityRpcMigration.includes('v_legacy_declare_anchor'));
  assert.ok(capacityRpcMigration.includes('v_production_declare_anchor'));
  assert.ok(capacityRpcMigration.includes('v_legacy_identity_anchor'));
  assert.ok(capacityRpcMigration.includes('v_production_identity_anchor'));
  assert.ok(capacityRpcMigration.includes('v_production_identity_patch'));
  assert.ok(capacityRpcMigration.includes('v_production_identity_count <> 1 OR v_legacy_identity_count <> 1'));
  assert.ok(capacityRpcMigration.includes('declaration/identity anchor counts legacy declaration %, production declaration %, legacy identity %, production identity %'));
  assert.ok(capacityRpcMigration.includes("pg_catalog.strpos(v_rep_definition, E'\\n  IF v_role NOT IN (''service_role'', ''postgres'')') > 0"));
  assert.ok(helperAclMigration.includes('P2P trigger-side helper call graph differs'));
  assert.ok(helperAclMigration.includes('Earlier isolated hardening migrations may already have removed the'));
  assert.ok(helperAclMigration.includes('REVOKE EXECUTE ON FUNCTION public.count_user_active_trades(uuid) FROM authenticated'));
  assert.ok(helperAclMigration.includes('P2P helper % least-privilege ACL postcondition failed.'));
});

test('P2P appeals permit only one pending appeal per restriction, event, or trade', () => {
  const duplicateAppealMigration = fs.readFileSync(
    path.join(process.cwd(), 'supabase/migrations/20261219192000_prevent_duplicate_pending_p2p_appeals.sql'),
    'utf8',
  );
  assert.ok(duplicateAppealMigration.includes('p2p_appeals_one_pending_per_restriction_idx'));
  assert.ok(duplicateAppealMigration.includes('p2p_appeals_one_pending_per_event_idx'));
  assert.ok(duplicateAppealMigration.includes('p2p_appeals_one_pending_per_trade_idx'));
  assert.ok(duplicateAppealMigration.includes("status = 'pending'"));
  assert.ok(duplicateAppealMigration.includes('HAVING count(*) > 1'));
});

test('P2P policy constants enforce 3 active trades, 3 ads per pair, and 80% 30-day floor', () => {
  assert.equal(MAX_ACTIVE_P2P_TRADES, 3);
  assert.equal(MAX_ACTIVE_ADS_PER_PAIR, 3);
  assert.equal(MIN_ADVERTISER_COMPLETION_RATE_PCT, 80);
  assert.equal(MIN_ADVERTISER_SAMPLE_ORDERS, 5);
});

test('isConsistentlyTerminalTradeRow requires matching terminal status + escrow_status + no open dispute', () => {
  assert.equal(isConsistentlyTerminalTradeRow({ status: 'completed', escrow_status: 'released', is_disputed: false }), true);
  assert.equal(isConsistentlyTerminalTradeRow({ status: 'cancelled', escrow_status: 'refunded', is_disputed: false }), true);
  assert.equal(isConsistentlyTerminalTradeRow({ status: 'expired', escrow_status: 'cancelled', is_disputed: false }), true);

  // Disputed or half-settled mismatch MUST stay active (fail-closed)
  assert.equal(isConsistentlyTerminalTradeRow({ status: 'completed', escrow_status: 'locked', is_disputed: false }), false);
  assert.equal(isConsistentlyTerminalTradeRow({ status: 'completed', escrow_status: 'released', is_disputed: true }), false);
  assert.equal(isConsistentlyTerminalTradeRow({ status: 'paid', escrow_status: 'paid', is_disputed: false }), false);
  assert.equal(isConsistentlyTerminalTradeRow({ status: 'disputed', escrow_status: 'disputed', is_disputed: true }), false);
  assert.equal(isConsistentlyTerminalTradeRow({ status: 'pending', escrow_status: 'locked', is_disputed: false }), false);
});

test('getUserActiveTradeCapacity falls back safely across buyer/seller non-terminal rows when RPC is missing', async () => {
  const client = makeMockAdminClient({
    trades: [
      { id: 't1', public_id: 'P2P-1', status: 'pending', escrow_status: 'locked', is_disputed: false },
      { id: 't2', public_id: 'P2P-2', status: 'paid', escrow_status: 'paid', is_disputed: false },
      { id: 't3', public_id: 'P2P-3', status: 'completed', escrow_status: 'locked', is_disputed: false }, // inconsistent!
      { id: 't4', public_id: 'P2P-4', status: 'completed', escrow_status: 'released', is_disputed: false },
    ],
  });

  const cap = await getUserActiveTradeCapacity(client, 'user-a');
  assert.equal(cap.activeCount, 3);
  assert.equal(cap.remainingSlots, 0);
  assert.equal(cap.capacityReached, true);
  assert.deepEqual(cap.activeTradeIds, ['P2P-1', 'P2P-2', 'P2P-3']);
});

test('checkUserP2PTradeCreationGuard exempts genuine idempotent replay even when user is at capacity', async () => {
  const client = makeMockAdminClient({
    trades: [
      { id: 't1', buyer_id: 'user-a', seller_id: 'user-b', idempotency_key: 'idem-replay-1', status: 'pending', escrow_status: 'locked', is_disputed: false },
    ],
    capacityRpc: { active_count: 3, max_active_trades: 3, remaining_slots: 0, capacity_reached: true, active_trade_ids: ['t1', 't2', 't3'] },
  });

  const res = await checkUserP2PTradeCreationGuard(client, 'user-a', 'buyer', 'idem-replay-1');
  assert.equal(res.allowed, true);
  if (res.allowed) {
    assert.equal(res.idempotentReplay, true);
  }
});

test('checkUserP2PAdPublishGuard enforces 3-trade cap, active cooldown, 80% 30-day floor, 3-per-pair limit, and duplicate price+limit block', async () => {
  const userId = 'adv-1';

  // At 3 active trades -> 409 ACTIVE_TRADE_LIMIT_REACHED
  const capped = await checkUserP2PAdPublishGuard(
    makeMockAdminClient({
      capacityRpc: { active_count: 3, max_active_trades: 3, remaining_slots: 0, capacity_reached: true, active_trade_ids: ['1', '2', '3'] },
    }),
    userId,
    { direction: 'SELL', asset: 'USDT', fiat: 'INR', price: 89.5, minLimit: 1000, maxLimit: 50000 },
  );
  assert.equal(capped.allowed, false);
  assert.equal(capped.code, 'ACTIVE_TRADE_LIMIT_REACHED');
  assert.equal(capped.statusCode, 409);

  // Active cooldown -> 403 P2P_ADVERTISER_RESTRICTED
  const restricted = await checkUserP2PAdPublishGuard(
    makeMockAdminClient({
      capacityRpc: { active_count: 1, max_active_trades: 3, remaining_slots: 2, capacity_reached: false, active_trade_ids: ['1'] },
      restrictions: [{
        id: 'r1',
        user_id: userId,
        scope: 'all_p2p',
        reason_code: 'SELLER_NON_RESPONSE_3_STRIKES',
        reason_detail: '6h cooldown after 3 strikes',
        starts_at: new Date().toISOString(),
        expires_at: null,
        requires_admin_review: false,
        status: 'active',
      }],
    }),
    userId,
    { direction: 'SELL', asset: 'USDT', fiat: 'INR', price: 89.5, minLimit: 1000, maxLimit: 50000 },
  );
  assert.equal(restricted.allowed, false);
  assert.equal(restricted.code, 'P2P_ADVERTISER_RESTRICTED');

  // Below 80% 30-day completion floor -> 403 ADVERTISER_COMPLETION_FLOOR_UNMET
  const lowCompletion = await checkUserP2PAdPublishGuard(
    makeMockAdminClient({
      capacityRpc: { active_count: 0, max_active_trades: 3, remaining_slots: 3, capacity_reached: false, active_trade_ids: [] },
      reputationRpc: { completion_rate: 72.5, meets_advertiser_floor: false, valid_orders: 8 },
    }),
    userId,
    { direction: 'SELL', asset: 'USDT', fiat: 'INR', price: 89.5, minLimit: 1000, maxLimit: 50000 },
  );
  assert.equal(lowCompletion.allowed, false);
  assert.equal(lowCompletion.code, 'ADVERTISER_COMPLETION_FLOOR_UNMET');

  // Duplicate identical pair+price+limits -> 409 DUPLICATE_ADVERTISEMENT_DETECTED
  const duplicateAd = await checkUserP2PAdPublishGuard(
    makeMockAdminClient({
      capacityRpc: { active_count: 0, max_active_trades: 3, remaining_slots: 3, capacity_reached: false, active_trade_ids: [] },
      reputationRpc: { completion_rate: 96, meets_advertiser_floor: true, valid_orders: 10 },
      ads: [{
        id: 'ad-existing-1',
        user_id: userId,
        ad_type: 'SELL',
        asset_symbol: 'USDT',
        fiat_symbol: 'INR',
        price: 89.5,
        min_limit: 1000,
        max_limit: 50000,
        active: true,
        status: 'ACTIVE',
      }],
    }),
    userId,
    { direction: 'SELL', asset: 'USDT', fiat: 'INR', price: 89.5, minLimit: 1000, maxLimit: 50000 },
  );
  assert.equal(duplicateAd.allowed, false);
  assert.equal(duplicateAd.code, 'DUPLICATE_ADVERTISEMENT_DETECTED');

  // 4th ad for same pair -> 409 USER_PAIR_AD_LIMIT_REACHED
  const pairLimit = await checkUserP2PAdPublishGuard(
    makeMockAdminClient({
      capacityRpc: { active_count: 0, max_active_trades: 3, remaining_slots: 3, capacity_reached: false, active_trade_ids: [] },
      reputationRpc: { completion_rate: 96, meets_advertiser_floor: true, valid_orders: 10 },
      ads: [1, 2, 3].map((i) => ({
        id: `ad-${i}`,
        user_id: userId,
        ad_type: 'SELL',
        asset_symbol: 'USDT',
        fiat_symbol: 'INR',
        price: 89 + i,
        min_limit: 1000,
        max_limit: 50000,
        active: true,
        status: 'ACTIVE',
      })),
    }),
    userId,
    { direction: 'SELL', asset: 'USDT', fiat: 'INR', price: 95, minLimit: 1000, maxLimit: 50000 },
  );
  assert.equal(pairLimit.allowed, false);
  assert.equal(pairLimit.code, 'USER_PAIR_AD_LIMIT_REACHED');
});

test('normalizeAndHashPaymentReference canonicalizes punctuation & casing into identical SHA-256 UTR hashes', () => {
  const h1 = normalizeAndHashPaymentReference('UTR-4198-9901-ABCD');
  const h2 = normalizeAndHashPaymentReference(' utr 4198 9901 abcd ');
  const h3 = normalizeAndHashPaymentReference('UTR41989901ABCD2');
  assert.equal(h1, h2);
  assert.notEqual(h1, h3);
  assert.equal(h1.length, 64);
});

test('analyzeP2PMessageFraudSignals detects off-platform, UPI PIN/QR, remote-access, impersonation, and mutual-cancel pressure', () => {
  assert.ok(analyzeP2PMessageFraudSignals('Ping me on Telegram t.me/fake').includes('OFF_PLATFORM_REDIRECT'));
  assert.ok(analyzeP2PMessageFraudSignals('Enter your UPI PIN to receive payment or approve the collect request').includes('UPI_PIN_OR_QR_TRAP'));
  assert.ok(analyzeP2PMessageFraudSignals('Install AnyDesk so I can help verify').includes('REMOTE_ACCESS_SCAM'));
  assert.ok(analyzeP2PMessageFraudSignals('Official WAYONES escrow bot requires your OTP').includes('SUPPORT_OR_ESCROW_IMPERSONATION'));
  assert.ok(analyzeP2PMessageFraudSignals('Click mutual cancel so I can release right after').includes('CANCEL_AFTER_PAYMENT_PRESSURE'));
  assert.deepEqual(analyzeP2PMessageFraudSignals('Hi, sending IMPS transfer from my verified bank account now.'), []);
});

test('analyzeP2PMessageFraudSignals bounds untrusted input and safely handles non-string values', () => {
  assert.deepEqual(analyzeP2PMessageFraudSignals('x'.repeat(100_000) + ' Telegram'), []);
  assert.deepEqual(analyzeP2PMessageFraudSignals('x'.repeat(100_000)), []);
  assert.deepEqual(analyzeP2PMessageFraudSignals(null as unknown as string), []);
  assert.deepEqual(analyzeP2PMessageFraudSignals({ toString: () => 'Telegram' } as unknown as string), []);
  assert.ok(analyzeP2PMessageFraudSignals('Contact me at t.me/example').includes('OFF_PLATFORM_REDIRECT'));
});

test('recordP2PCancellationAttribution separates at-fault buyer cancels from no-fault outages/seller no-show', async () => {
  const calls: Array<{ fn: string; args: any }> = [];
  const client = makeMockAdminClient({ capturedRpcs: calls });

  await recordP2PCancellationAttribution(client, {
    tradeId: 'trade-1',
    buyerId: 'buyer-1',
    sellerId: 'seller-1',
    callerId: 'buyer-1',
    reason: 'Found a cheaper offer elsewhere',
  });
  await recordP2PCancellationAttribution(client, {
    tradeId: 'trade-2',
    buyerId: 'buyer-1',
    sellerId: 'seller-1',
    callerId: 'buyer-1',
    reason: 'Bank outage caused IMPS failure',
  });

  assert.equal(calls.length, 2);
  assert.equal(calls[0].args.p_event_kind, 'buyer_fault_cancel');
  assert.equal(calls[0].args.p_counts_as_strike, true);
  assert.equal(calls[0].args.p_fault_actor, 'buyer');
  assert.equal(calls[1].args.p_event_kind, 'no_fault_cancel');
  assert.equal(calls[1].args.p_counts_as_strike, false);
  assert.equal(calls[1].args.p_fault_actor, 'none');
});

test('mapP2PRpcErrorToHttp maps DB error codes cleanly without leaking raw stack traces', () => {
  const cap = mapP2PRpcErrorToHttp({ message: 'ACTIVE_TRADE_LIMIT_REACHED: user has 3 active trades' });
  assert.equal(cap.status, 409);
  assert.equal(cap.code, 'ACTIVE_TRADE_LIMIT_REACHED');

  const cooldown = mapP2PRpcErrorToHttp({ message: 'P2P_RESTRICTION_ACTIVE: 6h cooldown' });
  assert.equal(cooldown.status, 403);
  assert.equal(cooldown.code, 'P2P_RESTRICTION_ACTIVE');
});

test('all P2P order, ad, action alias, proof, appeal, and admin risk routes enforce rate limiting & safe guards', () => {
  const root = process.cwd();
  const routeChecks = [
    'src/app/api/p2p/orders/create/route.ts',
    'src/app/api/trades/initiate/route.ts',
    'src/app/api/trades/create/route.ts',
    'src/app/api/trades/route.ts',
    'src/app/api/ads/create/route.ts',
    'src/app/api/p2p/ads/route.ts',
    'src/app/api/ads/[adId]/toggle/route.ts',
    'src/app/api/ads/[adId]/route.ts',
    'src/app/api/p2p/ads/[id]/route.ts',
    'src/app/api/p2p/trade/cancel/route.ts',
    'src/app/api/p2p/trade/pay/route.ts',
    'src/app/api/p2p/trade/release/route.ts',
    'src/app/api/p2p/trades/[tradeId]/cancel/route.ts',
    'src/app/api/p2p/trades/[tradeId]/pay/route.ts',
    'src/app/api/p2p/trades/[tradeId]/release/route.ts',
    'src/app/api/p2p/trades/[tradeId]/dispute/route.ts',
    'src/app/api/trades/[tradeId]/messages/route.ts',
    'src/app/api/trades/[tradeId]/payment-proof/route.ts',
    'src/app/api/p2p/appeals/route.ts',
    'src/app/api/admin/p2p/risk/route.ts',
  ];

  for (const rel of routeChecks) {
    const src = fs.readFileSync(path.join(root, rel), 'utf8');
    assert.ok(src.includes('enforceApiRateLimit'), `${rel} must call enforceApiRateLimit`);
  }

  for (const tradeCreateRoute of [
    'src/app/api/p2p/orders/create/route.ts',
    'src/app/api/trades/initiate/route.ts',
    'src/app/api/trades/create/route.ts',
    'src/app/api/trades/route.ts',
    'src/app/ad/actions.ts',
  ]) {
    const src = fs.readFileSync(path.join(root, tradeCreateRoute), 'utf8');
    assert.ok(src.includes('checkUserP2PTradeCreationGuard'), `${tradeCreateRoute} must enforce checkUserP2PTradeCreationGuard`);
    assert.equal(/>=\s*20|MAX_ACTIVE_TRADES\s*=\s*20/.test(src), false, `${tradeCreateRoute} must not use legacy 20-trade cap`);
  }

  const riskRoute = fs.readFileSync(path.join(root, 'src/app/api/admin/p2p/risk/route.ts'), 'utf8');
  assert.ok(riskRoute.includes('verifyServerAdmin'), 'Admin P2P risk API must use verifyServerAdmin (enforces 2FA session cookie & DB admin state)');
  assert.ok(riskRoute.includes('FULL_ADMIN_REQUIRED'), 'Admin P2P risk POST must explicitly block support admins');
  assert.ok(riskRoute.includes('is_active_admin_identity'), 'Admin P2P risk POST must verify active admin identity in DB');
  assert.ok(riskRoute.includes('p2p_enforcement_audit_logs'), 'Admin P2P risk POST must write immutable enforcement audit logs');
});

test('appeal submission API delegates persistence to the authenticated ownership-checking RPC', () => {
  const route = fs.readFileSync(path.join(process.cwd(), 'src/app/api/p2p/appeals/route.ts'), 'utf8');
  const post = route.slice(route.indexOf('export async function POST'));
  assert.ok(post.includes("supabase.rpc('submit_p2p_appeal'"));
  assert.ok(post.includes('p_restriction_id: restrictionId'));
  assert.ok(post.includes('p_event_id: eventId'));
  assert.ok(post.includes('p_trade_id: tradeId'));
  assert.ok(post.includes('p_evidence_refs: evidenceRefs'));
  assert.ok(post.includes('APPEAL_REFERENCE_REQUIRED'));
  assert.ok(post.includes('INVALID_APPEAL_REFERENCE'));
  assert.doesNotMatch(post, /getSupabaseAdminClient/);
  assert.doesNotMatch(post, /\.from\(['"]p2p_appeals['"]\)\s*\.insert/);
  assert.doesNotMatch(post, /\.from\(['"]p2p_user_restrictions['"]\)/);
});

test('P2P capacity and reputation SECURITY DEFINER RPCs are backend-only while triggers retain owner execution', () => {
  const countRpcMigration = fs.readFileSync(path.join(process.cwd(), 'supabase/migrations/20261220070217_fail_closed_active_trade_count_rpc.sql'), 'utf8');
  const capacityRpcMigration = fs.readFileSync(path.join(process.cwd(), 'supabase/migrations/20261219191000_fail_closed_p2p_capacity_rpc.sql'), 'utf8');
  assert.match(countRpcMigration, /REVOKE ALL ON FUNCTION public\.count_user_active_trades\(uuid\) FROM PUBLIC, anon, authenticated/);
  assert.match(countRpcMigration, /GRANT EXECUTE ON FUNCTION public\.count_user_active_trades\(uuid\) TO service_role/);
  assert.match(capacityRpcMigration, /REVOKE ALL ON FUNCTION public\.get_user_p2p_trade_capacity\(uuid\) FROM PUBLIC, anon, authenticated/);
  assert.match(capacityRpcMigration, /GRANT EXECUTE ON FUNCTION public\.get_user_p2p_trade_capacity\(uuid\) TO service_role/);
  assert.match(capacityRpcMigration, /REVOKE ALL ON FUNCTION public\.compute_user_p2p_30d_reputation\(uuid\) FROM PUBLIC, anon, authenticated/);
  assert.match(capacityRpcMigration, /GRANT EXECUTE ON FUNCTION public\.compute_user_p2p_30d_reputation\(uuid\) TO service_role/);
});


test('P2P appeal RPC validates ownership and cross-links for every supplied reference', () => {
  const appealMigration = fs.readFileSync(
    path.join(process.cwd(), 'supabase/migrations/20261220054417_harden_p2p_appeal_reference_ownership.sql'),
    'utf8',
  );

  assert.ok(appealMigration.includes('P2P_APPEAL_REFERENCE_PREFLIGHT_FUNCTION_MISSING'));
  assert.ok(appealMigration.includes("pg_get_userbyid(p.proowner) = 'postgres'"));
  assert.ok(appealMigration.includes("ARRAY['search_path=\"\"']"));
  assert.ok(appealMigration.includes("('p2p_user_restrictions','evidence_event_ids','_uuid')"));
  assert.ok(appealMigration.includes('P2P_APPEAL_REFERENCE_PREFLIGHT_SCHEMA_MISMATCH'));
  assert.ok(appealMigration.includes('P2P_APPEAL_REFERENCE_PREFLIGHT_UNREVIEWED_FUNCTION_DEFINITION'));
  assert.ok(appealMigration.includes('WAYONES_P2P_APPEAL_REFERENCE_OWNERSHIP_V1'));
  assert.ok(appealMigration.includes('P2P_APPEAL_REFERENCE_POSTFLIGHT_OWNERSHIP_CHECKS_MISSING'));
  assert.ok(appealMigration.includes("SET search_path = ''"));
  assert.ok(appealMigration.includes("v_role IS DISTINCT FROM 'authenticated' OR v_uid IS NULL"));
  assert.ok(appealMigration.includes('FROM public.p2p_user_restrictions AS r'));
  assert.ok(appealMigration.includes('r.evidence_event_ids'));
  assert.ok(appealMigration.includes('FOR KEY SHARE'));
  assert.ok(appealMigration.includes('FROM public.p2p_responsibility_events AS e'));
  assert.ok(appealMigration.includes('e.subject_user_id'));
  assert.ok(appealMigration.includes('FROM public.trades AS t'));
  assert.ok(appealMigration.includes('v_trade_buyer_id IS DISTINCT FROM v_uid::text'));
  assert.ok(appealMigration.includes('v_trade_seller_id IS DISTINCT FROM v_uid::text'));
  assert.ok(appealMigration.includes('p_event_id = ANY(COALESCE(v_restriction_event_ids'));
  assert.ok(appealMigration.includes('v_event_trade_id IS DISTINCT FROM p_trade_id'));
  assert.ok(appealMigration.includes('v_trade_linked_to_restriction'));
  assert.ok(appealMigration.includes('pg_catalog.jsonb_typeof(v_evidence_refs) IS DISTINCT FROM \'array\''));
  assert.ok(appealMigration.includes('pg_catalog.jsonb_array_length(v_evidence_refs) > 20'));
  assert.ok(appealMigration.includes('pg_catalog.pg_column_size(v_evidence_refs) > 32768'));
  assert.ok(appealMigration.includes('REVOKE ALL ON FUNCTION public.submit_p2p_appeal(uuid, uuid, uuid, text, jsonb) FROM PUBLIC, anon'));
  assert.ok(appealMigration.includes('REVOKE ALL ON FUNCTION public.submit_p2p_appeal(uuid, uuid, uuid, text, jsonb) FROM PUBLIC, anon, service_role'));
  assert.ok(appealMigration.includes('GRANT EXECUTE ON FUNCTION public.submit_p2p_appeal(uuid, uuid, uuid, text, jsonb) TO authenticated'));
  assert.ok(appealMigration.includes("NOT pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE')"));
});
