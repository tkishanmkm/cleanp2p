# WAYONES — P2P Anti-Spam & Distributed Rate Limit Audit

**Audit Date:** 2026-12-17  
**Repository:** `tkishanmkm/cleanp2p` (`wayones/production-hardening-20261215`)  
**Scope:** Advertisement creation/toggling/editing spam, trade-initiation bursts, P2P action route aliases, and trade chat fraud/spam controls.

---

## 1. Control Inventory

| Domain | Enforcement Layer | Policy & Threshold | Source / Migration Reference |
|---|---|---|---|
| **Active-Trade Cap** | Postgres `BEFORE INSERT` trigger + server API guard | Max **3** simultaneously active P2P trades per account across buyer/seller roles, coins, fiats, and all non-terminal/disputed/inconsistent states (`ACTIVE_TRADE_LIMIT_REACHED`, HTTP `409`) | [20261217090000_p2p_three_active_trade_cap_and_capacity_ads.sql](file:///c:/Users/theki/wayones-release-audit-20261215/supabase/migrations/20261217090000_p2p_three_active_trade_cap_and_capacity_ads.sql), [p2p-policy.ts](file:///c:/Users/theki/wayones-release-audit-20261215/src/lib/p2p-safety/p2p-policy.ts) |
| **Per-Pair Ad Limit** | Postgres `BEFORE INSERT/UPDATE` trigger + `checkUserP2PAdPublishGuard` | Max **3** active ads per `(user_id, direction, asset, fiat)` pair (`USER_PAIR_AD_LIMIT_REACHED`, HTTP `409`) | [20261217092000_p2p_ad_spam_guard_and_fraud_evidence_registry.sql](file:///c:/Users/theki/wayones-release-audit-20261215/supabase/migrations/20261217092000_p2p_ad_spam_guard_and_fraud_evidence_registry.sql) |
| **Total Active Ads Cap** | Postgres `p2p_policy_config.max_total_active_ads` + trigger | Configurable platform cap (default **10** active ads per account) | [20261217091000_p2p_reliability_strikes_cancellations_reputation_appeals.sql](file:///c:/Users/theki/wayones-release-audit-20261215/supabase/migrations/20261217091000_p2p_reliability_strikes_cancellations_reputation_appeals.sql), [20261217092000_p2p_ad_spam_guard_and_fraud_evidence_registry.sql](file:///c:/Users/theki/wayones-release-audit-20261215/supabase/migrations/20261217092000_p2p_ad_spam_guard_and_fraud_evidence_registry.sql) |
| **Duplicate Ad Detection** | Trigger + API pre-check | Blocks duplicate active ads matching identical `(direction, asset, fiat, price, min_limit, max_limit)` (`DUPLICATE_ADVERTISEMENT_DETECTED`, HTTP `409`) | [20261217092000_p2p_ad_spam_guard_and_fraud_evidence_registry.sql](file:///c:/Users/theki/wayones-release-audit-20261215/supabase/migrations/20261217092000_p2p_ad_spam_guard_and_fraud_evidence_registry.sql), [p2p-policy.ts](file:///c:/Users/theki/wayones-release-audit-20261215/src/lib/p2p-safety/p2p-policy.ts) |
| **30-Day Completion Floor** | `compute_user_p2p_30d_reputation(uuid)` + trigger + API | Blocks new ad publishing if `valid_orders >= 5` and 30d completion `< 80%` (`ADVERTISER_COMPLETION_FLOOR_UNMET`, HTTP `403`); preserves ongoing trades | [20261217091000_p2p_reliability_strikes_cancellations_reputation_appeals.sql](file:///c:/Users/theki/wayones-release-audit-20261215/supabase/migrations/20261217091000_p2p_reliability_strikes_cancellations_reputation_appeals.sql) |
| **Idempotent Trade Retry** | Unique `idempotency_key` short-circuit in `checkUserP2PTradeCreationGuard` | Exempts genuine retries of an already-persisted order owned by `userId` from hitting capacity/burst rejections | [p2p-policy.ts](file:///c:/Users/theki/wayones-release-audit-20261215/src/lib/p2p-safety/p2p-policy.ts) |

---

## 2. Distributed Rate Limiting Wiring Across All P2P Routes & Aliases

All P2P order, advertisement, appeal, payment-proof, chat-read, and alias routes invoke `enforceApiRateLimit` backed by PostgreSQL (`20261216102000_distributed_api_rate_limiting.sql` + `src/lib/security/distributed-rate-limit.ts`), returning HTTP `429` + `Retry-After` and failing closed when critical distributed rate-limit state is required:

1. **Trade Creation Entry Points:**
   - [orders/create/route.ts](file:///c:/Users/theki/wayones-release-audit-20261215/src/app/api/p2p/orders/create/route.ts) (`p2p:orders_create`, `checkUserP2PTradeCreationGuard`, `mapP2PRpcErrorToHttp`)
   - [trades/initiate/route.ts](file:///c:/Users/theki/wayones-release-audit-20261215/src/app/api/trades/initiate/route.ts) (`p2p:trades_initiate`, `checkUserP2PTradeCreationGuard`, `mapP2PRpcErrorToHttp`)
   - [trades/create/route.ts](file:///c:/Users/theki/wayones-release-audit-20261215/src/app/api/trades/create/route.ts) (`p2p:trades_create`, `checkUserP2PTradeCreationGuard`, `mapP2PRpcErrorToHttp`)
   - [trades/route.ts](file:///c:/Users/theki/wayones-release-audit-20261215/src/app/api/trades/route.ts) (`p2p:trades_post`, `checkUserP2PTradeCreationGuard`, `mapP2PRpcErrorToHttp`)
   - [ad/actions.ts](file:///c:/Users/theki/wayones-release-audit-20261215/src/app/ad/actions.ts) (`createTradeOrderWithEscrow`, server-side session auth, `checkUserP2PTradeCreationGuard`)
2. **Advertisement Create, Edit & Toggle Handlers:**
   - [ads/create/route.ts](file:///c:/Users/theki/wayones-release-audit-20261215/src/app/api/ads/create/route.ts)
   - [p2p/ads/route.ts](file:///c:/Users/theki/wayones-release-audit-20261215/src/app/api/p2p/ads/route.ts)
   - [ads/[adId]/toggle/route.ts](file:///c:/Users/theki/wayones-release-audit-20261215/src/app/api/ads/%5BadId%5D/toggle/route.ts)
   - [ads/[adId]/route.ts](file:///c:/Users/theki/wayones-release-audit-20261215/src/app/api/ads/%5BadId%5D/route.ts)
   - [p2p/ads/[id]/route.ts](file:///c:/Users/theki/wayones-release-audit-20261215/src/app/api/p2p/ads/%5Bid%5D/route.ts)
3. **P2P State-Transition Aliases & Ancillary Endpoints:**
   - `src/app/api/p2p/trade/{cancel,pay,release}/route.ts`
   - `src/app/api/p2p/trades/[tradeId]/{cancel,pay,release,dispute}/route.ts`
   - `src/app/api/trades/[tradeId]/actions/route.ts`
   - `src/app/api/trades/[tradeId]/messages/route.ts`
   - `src/app/api/trades/[tradeId]/payment-proof/route.ts`
   - `src/app/api/p2p/appeals/route.ts`
   - `src/app/api/p2p/safety-status/route.ts`
   - `src/app/api/admin/p2p/risk/route.ts`

---

## 3. Preserved Legacy Protections & Unresolved Deployment Gate

- **Historical Preservation:** `supabase/migrations/20261020100000_enforce_user_active_trade_limit.sql` remains untouched for historical checksum/regression alignment (`tests/active-trade-limit-migration.test.ts` PASS); its `>= 20` rule is overridden forward-only in `20261217090000`.
- **Offline Advertiser Protection:** `ad_offline_open_attempts` and `record_ad_offline_open_attempt(text,text)` remain separate and intact, never counted toward the verified 3-strike order non-response cooldown.
- **Deployment / DB Status:** `2026121709*` migrations are verified on local disposable PG17 (`tests/rehearsal-p2p-safety-controls.pg17.mjs`), NOT yet applied to production `eaiwgfxoiwxepinvcykg` (awaiting backup/restore off `tier_free`) and NOT yet deployed to Render `wayones`.
