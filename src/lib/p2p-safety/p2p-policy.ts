import crypto from 'node:crypto';

export const MAX_ACTIVE_P2P_TRADES = 3;
export const MAX_ACTIVE_ADS_PER_PAIR = 3;
export const MIN_ADVERTISER_COMPLETION_RATE_PCT = 80;
export const MIN_ADVERTISER_SAMPLE_ORDERS = 5;

const SETTLED_TERMINAL_STATES = new Set(['completed', 'released', 'resolved']);
const CANCELLED_TERMINAL_STATES = new Set(['cancelled', 'canceled', 'expired', 'refunded']);

export type P2PTradeCapacitySnapshot = {
  activeCount: number;
  maxActiveTrades: number;
  remainingSlots: number;
  capacityReached: boolean;
  activeTradeIds: string[];
};

export type P2PRestrictionNotice = {
  id: string;
  scope: string;
  reasonCode: string;
  reasonDetail: string;
  startsAt: string;
  expiresAt: string | null;
  requiresAdminReview: boolean;
};

export type P2PGuardResult =
  | { allowed: true; capacity: P2PTradeCapacitySnapshot; idempotentReplay?: boolean }
  | {
      allowed: false;
      statusCode: 403 | 409 | 503;
      code: string;
      message: string;
      capacity?: P2PTradeCapacitySnapshot;
      restriction?: P2PRestrictionNotice;
    };

export function isConsistentlyTerminalTradeRow(row: {
  status?: unknown;
  escrow_status?: unknown;
  is_disputed?: unknown;
}): boolean {
  if (row?.is_disputed === true) return false;
  const st = String(row?.status ?? '').trim().toLowerCase();
  const es = String(row?.escrow_status ?? '').trim().toLowerCase();
  if (SETTLED_TERMINAL_STATES.has(st) && SETTLED_TERMINAL_STATES.has(es)) return true;
  if (CANCELLED_TERMINAL_STATES.has(st) && CANCELLED_TERMINAL_STATES.has(es)) return true;
  return false;
}

function isMissingSchemaObjectError(error: any): boolean {
  const code = String(error?.code || '');
  return code === '42P01' || code === '42883' || code === 'PGRST202' || code === 'PGRST205';
}

export async function getUserActiveTradeCapacity(
  adminClient: any,
  userId: string,
): Promise<P2PTradeCapacitySnapshot> {
  if (!userId) {
    return {
      activeCount: MAX_ACTIVE_P2P_TRADES,
      maxActiveTrades: MAX_ACTIVE_P2P_TRADES,
      remainingSlots: 0,
      capacityReached: true,
      activeTradeIds: [],
    };
  }

  try {
    const { data, error } = await adminClient.rpc('get_user_p2p_trade_capacity', {
      p_user_id: userId,
    });
    if (!error && data && typeof data === 'object' && typeof data.active_count === 'number') {
      return {
        activeCount: data.active_count,
        maxActiveTrades: Number(data.max_active_trades || MAX_ACTIVE_P2P_TRADES),
        remainingSlots: Math.max(0, Number(data.remaining_slots ?? MAX_ACTIVE_P2P_TRADES - data.active_count)),
        capacityReached: Boolean(data.capacity_reached),
        activeTradeIds: Array.isArray(data.active_trade_ids) ? data.active_trade_ids.map(String) : [],
      };
    }
    if (error && !isMissingSchemaObjectError(error)) {
      throw error;
    }
  } catch (err) {
    if (!isMissingSchemaObjectError(err)) {
      console.error('[P2P_POLICY] Capacity RPC fallback check:', (err as any)?.code || 'ERR');
    }
  }

  // Fallback directly against canonical public.trades when new RPC is not yet installed.
  const { data: rows, error: tradesErr } = await adminClient
    .from('trades')
    .select('id, public_id, status, escrow_status, is_disputed')
    .or(`buyer_id.eq.${userId},seller_id.eq.${userId}`)
    .order('created_at', { ascending: false })
    .limit(50);

  if (tradesErr) {
    throw tradesErr;
  }

  const activeRows = (rows || []).filter((row: any) => !isConsistentlyTerminalTradeRow(row));
  const activeCount = activeRows.length;
  return {
    activeCount,
    maxActiveTrades: MAX_ACTIVE_P2P_TRADES,
    remainingSlots: Math.max(0, MAX_ACTIVE_P2P_TRADES - activeCount),
    capacityReached: activeCount >= MAX_ACTIVE_P2P_TRADES,
    activeTradeIds: activeRows.map((row: any) => String(row.public_id || row.id)),
  };
}

export async function getActiveP2PRestrictions(
  adminClient: any,
  userId: string,
): Promise<P2PRestrictionNotice[]> {
  const nowIso = new Date().toISOString();
  const { data, error } = await adminClient
    .from('p2p_user_restrictions')
    .select('id, scope, reason_code, reason_detail, starts_at, expires_at, requires_admin_review, status')
    .eq('user_id', userId)
    .eq('status', 'active')
    .or(`expires_at.is.null,expires_at.gt.${nowIso}`)
    .order('created_at', { ascending: false })
    .limit(10);

  if (error) {
    if (isMissingSchemaObjectError(error)) return [];
    throw error;
  }

  return (data || []).map((row: any) => ({
    id: String(row.id),
    scope: String(row.scope),
    reasonCode: String(row.reason_code),
    reasonDetail: String(row.reason_detail),
    startsAt: String(row.starts_at),
    expiresAt: row.expires_at ? String(row.expires_at) : null,
    requiresAdminReview: Boolean(row.requires_admin_review),
  }));
}

export async function checkUserP2PTradeCreationGuard(
  adminClient: any,
  userId: string,
  roleInTrade: 'buyer' | 'seller',
  idempotencyKey?: string,
): Promise<P2PGuardResult> {
  // 1. Exempt genuine idempotent replay of an already persisted trade before cap/cooldown checks.
  const cleanKey = typeof idempotencyKey === 'string' ? idempotencyKey.trim() : '';
  if (cleanKey) {
    const { data: existing } = await adminClient
      .from('trades')
      .select('id, buyer_id, seller_id')
      .eq('idempotency_key', cleanKey)
      .maybeSingle();
    if (existing && (existing.buyer_id === userId || existing.seller_id === userId)) {
      const cap = await getUserActiveTradeCapacity(adminClient, userId).catch(() => ({
        activeCount: 0,
        maxActiveTrades: MAX_ACTIVE_P2P_TRADES,
        remainingSlots: MAX_ACTIVE_P2P_TRADES,
        capacityReached: false,
        activeTradeIds: [],
      }));
      return { allowed: true, capacity: cap, idempotentReplay: true };
    }
  }

  // 2. Existing account restriction checks (banned / suspended / restricted / emergency frozen).
  const { checkNewTradeEligibility } = await import('@/lib/account-action-guard');
  const accountElig = await checkNewTradeEligibility(userId);
  if (!accountElig.allowed) {
    return {
      allowed: false,
      statusCode: accountElig.statusCode,
      code: accountElig.code,
      message: accountElig.message,
    };
  }

  // 3. Active P2P cooldowns / role-scoped restrictions.
  const targetScope = roleInTrade === 'buyer' ? 'buy_only' : 'sell_only';
  try {
    const restrictions = await getActiveP2PRestrictions(adminClient, userId);
    const hit = restrictions.find((r) => r.scope === 'all_p2p' || r.scope === targetScope);
    if (hit) {
      const expiryNote = hit.expiresAt ? ` Cooldown expires at ${hit.expiresAt}.` : ' Manual review is required.';
      return {
        allowed: false,
        statusCode: 403,
        code: hit.reasonCode || 'P2P_RESTRICTION_ACTIVE',
        message: `${hit.reasonDetail}${expiryNote} Existing active trades remain accessible.`,
        restriction: hit,
      };
    }
  } catch {
    return {
      allowed: false,
      statusCode: 503,
      code: 'P2P_RESTRICTION_CHECK_UNAVAILABLE',
      message: 'Unable to verify your P2P trading eligibility right now. Please retry.',
    };
  }

  // 4. Three-active-trade cap across both roles, all coins, and all fiat pairs.
  let capacity: P2PTradeCapacitySnapshot;
  try {
    capacity = await getUserActiveTradeCapacity(adminClient, userId);
  } catch {
    return {
      allowed: false,
      statusCode: 503,
      code: 'TRADE_CAPACITY_CHECK_UNAVAILABLE',
      message: 'Unable to verify your active trade count right now. Please retry.',
    };
  }

  if (capacity.activeCount >= capacity.maxActiveTrades) {
    return {
      allowed: false,
      statusCode: 409,
      code: 'ACTIVE_TRADE_LIMIT_REACHED',
      message: `Active trade limit reached (${capacity.activeCount}/${capacity.maxActiveTrades} active trades). One of your existing trades must reach a valid terminal state (completed, released, cancelled, expired, or refunded) before opening a new trade.`,
      capacity,
    };
  }

  return { allowed: true, capacity };
}

export async function checkUserP2PAdPublishGuard(
  adminClient: any,
  userId: string,
  ad: {
    direction: string;
    asset: string;
    fiat: string;
    price: number;
    minLimit: number;
    maxLimit: number;
    excludeAdId?: string | null;
  },
): Promise<{
  allowed: boolean;
  statusCode?: 403 | 409 | 503;
  code?: string;
  message?: string;
  capacity?: P2PTradeCapacitySnapshot;
  restriction?: P2PRestrictionNotice;
}> {
  let capacity: P2PTradeCapacitySnapshot;
  try {
    capacity = await getUserActiveTradeCapacity(adminClient, userId);
  } catch {
    return {
      allowed: false,
      statusCode: 503,
      code: 'TRADE_CAPACITY_CHECK_UNAVAILABLE',
      message: 'Unable to verify active trade capacity.',
    };
  }

  if (capacity.activeCount >= capacity.maxActiveTrades) {
    return {
      allowed: false,
      statusCode: 409,
      code: 'ACTIVE_TRADE_LIMIT_REACHED',
      message: `You currently have ${capacity.activeCount} of ${capacity.maxActiveTrades} active trades. Complete or settle an existing trade before publishing or activating advertisements.`,
      capacity,
    };
  }

  try {
    const restrictions = await getActiveP2PRestrictions(adminClient, userId);
    const hit = restrictions.find((r) => ['all_p2p', 'ads_only', 'sell_only'].includes(r.scope));
    if (hit) {
      return {
        allowed: false,
        statusCode: 403,
        code: 'P2P_ADVERTISER_RESTRICTED',
        message: hit.reasonDetail,
        restriction: hit,
      };
    }
  } catch {
    return {
      allowed: false,
      statusCode: 503,
      code: 'P2P_RESTRICTION_CHECK_UNAVAILABLE',
      message: 'Unable to verify advertiser eligibility right now.',
    };
  }

  // Check 30-day 80% completion rate floor (when reputation RPC exists)
  try {
    const { data: rep, error: repErr } = await adminClient.rpc('compute_user_p2p_30d_reputation', {
      p_user_id: userId,
    });
    if (!repErr && rep && rep.meets_advertiser_floor === false) {
      return {
        allowed: false,
        statusCode: 403,
        code: 'ADVERTISER_COMPLETION_FLOOR_UNMET',
        message: `New advertisements require at least an ${MIN_ADVERTISER_COMPLETION_RATE_PCT}% 30-day completion rate after ${MIN_ADVERTISER_SAMPLE_ORDERS} valid orders (current: ${rep.completion_rate}%). Submit an appeal or review via Support if a cancellation was misattributed.`,
      };
    }
  } catch {
    // Non-fatal fallback if reputation RPC is pending migration
  }

  // Enforce per-pair max (3 active ads per direction/asset/fiat) + duplicate price/limit detection
  const dirUpper = String(ad.direction || 'BUY').trim().toUpperCase();
  const assetUpper = String(ad.asset || 'USDT').trim().toUpperCase();
  const fiatUpper = String(ad.fiat || 'USD').trim().toUpperCase();

  const { data: ownedAds, error: adsErr } = await adminClient
    .from('p2p_ads')
    .select('id, public_ad_id, ad_type, type, asset_symbol, crypto_currency, coin, fiat_symbol, fiat_currency, price, min_limit, max_limit, active, is_active, status, is_deleted')
    .eq('user_id', userId)
    .limit(50);

  if (adsErr) {
    return {
      allowed: false,
      statusCode: 503,
      code: 'AD_LIMIT_CHECK_UNAVAILABLE',
      message: 'Unable to verify advertisement limits right now.',
    };
  }

  const activeOwned = (ownedAds || []).filter((row: any) => {
    if (ad.excludeAdId && (row.id === ad.excludeAdId || row.public_ad_id === ad.excludeAdId)) return false;
    if (row.is_deleted === true) return false;
    const status = String(row.status || '').trim().toUpperCase();
    if (status === 'DELETED') return false;
    return row.active === true || row.is_active === true || status === 'ACTIVE' || status === 'PUBLISHED';
  });

  const matchingPair = activeOwned.filter((row: any) => {
    const rDir = String(row.ad_type || row.type || 'BUY').trim().toUpperCase();
    const rAsset = String(row.asset_symbol || row.crypto_currency || row.coin || 'USDT').trim().toUpperCase();
    const rFiat = String(row.fiat_symbol || row.fiat_currency || 'USD').trim().toUpperCase();
    return rDir === dirUpper && rAsset === assetUpper && rFiat === fiatUpper;
  });

  if (matchingPair.length >= MAX_ACTIVE_ADS_PER_PAIR) {
    return {
      allowed: false,
      statusCode: 409,
      code: 'USER_PAIR_AD_LIMIT_REACHED',
      message: `You can have at most ${MAX_ACTIVE_ADS_PER_PAIR} active ${dirUpper} ${assetUpper}/${fiatUpper} advertisements simultaneously.`,
      capacity,
    };
  }

  const duplicate = matchingPair.find((row: any) =>
    Number(row.price) === Number(ad.price) &&
    Number(row.min_limit) === Number(ad.minLimit) &&
    Number(row.max_limit) === Number(ad.maxLimit),
  );
  if (duplicate) {
    return {
      allowed: false,
      statusCode: 409,
      code: 'DUPLICATE_ADVERTISEMENT_DETECTED',
      message: 'You already have an active advertisement with identical asset/fiat pair, price, and limits.',
      capacity,
    };
  }

  return { allowed: true, capacity };
}

export function normalizeAndHashPaymentReference(reference: string): string {
  const normalized = reference.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  return crypto.createHash('sha256').update(normalized).digest('hex');
}

export {
  analyzeP2PMessageFraudSignals,
  type P2PScamSignal,
} from '@/lib/p2p-safety/chat-fraud-signals';

export function mapP2PRpcErrorToHttp(rpcError: any): {
  status: number;
  code: string;
  message: string;
} {
  const detail = String(rpcError?.details || '');
  const msg = String(rpcError?.message || '');
  const combined = `${detail} ${msg}`;

  if (combined.includes('ACTIVE_TRADE_LIMIT_REACHED') || /Active trade limit reached/i.test(msg)) {
    return {
      status: 409,
      code: 'ACTIVE_TRADE_LIMIT_REACHED',
      message: 'Active trade limit reached (3/3). Complete, release, cancel, or settle an existing trade before starting another.',
    };
  }
  if (combined.includes('P2P_RESTRICTION_ACTIVE') || /cooldown/i.test(msg)) {
    return {
      status: 403,
      code: 'P2P_RESTRICTION_ACTIVE',
      message: 'New P2P order creation is temporarily paused during an active cooldown. Existing trades can continue.',
    };
  }
  if (combined.includes('USER_PAIR_AD_LIMIT_REACHED')) {
    return {
      status: 409,
      code: 'USER_PAIR_AD_LIMIT_REACHED',
      message: `Maximum of ${MAX_ACTIVE_ADS_PER_PAIR} active advertisements for this direction and asset/fiat pair reached.`,
    };
  }
  if (combined.includes('DUPLICATE_ADVERTISEMENT_DETECTED')) {
    return {
      status: 409,
      code: 'DUPLICATE_ADVERTISEMENT_DETECTED',
      message: 'Duplicate active advertisement with identical pair, price, and limits is not permitted.',
    };
  }
  if (combined.includes('ADVERTISER_COMPLETION_FLOOR_UNMET')) {
    return {
      status: 403,
      code: 'ADVERTISER_COMPLETION_FLOOR_UNMET',
      message: `Advertiser 30-day completion rate must remain at or above ${MIN_ADVERTISER_COMPLETION_RATE_PCT}% after ${MIN_ADVERTISER_SAMPLE_ORDERS} valid orders.`,
    };
  }
  if (combined.includes('SELF_TRADE_PROHIBITED')) {
    return {
      status: 400,
      code: 'SELF_TRADE_PROHIBITED',
      message: 'You cannot trade with your own advertisement.',
    };
  }
  return {
    status: String(rpcError?.code || '') === '42501' ? 403 : 400,
    code: String(rpcError?.code || '') === 'P0001' ? 'ESCROW_ERROR' : 'RPC_ERROR',
    message: 'Unable to initiate this trade. Please review the trade details and try again.',
  };
}

export async function recordP2PCancellationAttribution(
  adminClient: any,
  params: {
    tradeId: string;
    buyerId?: string | null;
    sellerId?: string | null;
    callerId: string;
    reason?: string | null;
  },
): Promise<{ recorded: boolean; eventType?: string; isNoFault?: boolean }> {
  if (!adminClient || typeof adminClient.rpc !== 'function') {
    return { recorded: false };
  }
  const normalizedReason = String(params.reason || '').toLowerCase();
  const isNoFaultReason =
    /(platform\s*outage|database\s*failure|bank\s*outage|payment[- ]provider\s*outage|kyc\s*mismatch|seller\s*no[- ]?show|seller[- ]fault|no[- ]?fault)/.test(
      normalizedReason,
    );
  const callerIsBuyer = Boolean(params.buyerId && params.callerId === params.buyerId);
  const callerIsSeller = Boolean(params.sellerId && params.callerId === params.sellerId);
  if (!callerIsBuyer && !callerIsSeller) {
    return { recorded: false };
  }

  const eventKind = isNoFaultReason
    ? 'no_fault_cancel'
    : callerIsBuyer
      ? 'buyer_fault_cancel'
      : 'no_fault_cancel';
  const countsAsStrike = !isNoFaultReason && callerIsBuyer;
  const nowIso = new Date().toISOString();

  try {
    const { error } = await adminClient.rpc('record_p2p_responsibility_event', {
      p_event_dedupe_key: `trade:cancel:${params.tradeId}:${params.callerId}`,
      p_subject_user_id: params.callerId,
      p_trade_id: params.tradeId,
      p_event_kind: eventKind,
      p_fault_actor: isNoFaultReason ? 'none' : callerIsBuyer ? 'buyer' : 'none',
      p_counts_as_strike: countsAsStrike,
      p_notification_delivered_at: nowIso,
      p_response_deadline_at: nowIso,
      p_evidence: {
        source: 'api_cancel_handler',
        reason: String(params.reason || '').slice(0, 300),
      },
      p_verified_by_actor: null,
    });
    if (error) {
      const code = String(error.code || '');
      if (code === '42883' || code === 'PGRST202' || code === '42P01') {
        return { recorded: false };
      }
      console.warn('[p2p-policy] record_p2p_responsibility_event warning', { code });
      return { recorded: false };
    }
    return { recorded: true, eventType: eventKind, isNoFault: !countsAsStrike };
  } catch {
    return { recorded: false };
  }
}
