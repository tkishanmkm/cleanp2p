# WAYONES — Three-Active-Trade Cap & Concurrency PG17 Rehearsal Report

**Rehearsal Date:** 2026-12-17  
**Harness:** [tests/rehearsal-p2p-safety-controls.pg17.mjs](file:///c:/Users/theki/wayones-release-audit-20261215/tests/rehearsal-p2p-safety-controls.pg17.mjs)  
**Target Environment:** Ephemeral isolated local PostgreSQL 17 cluster (`127.0.0.1`, port `55932 + pid%400`, destroyed cleanly on exit; production `eaiwgfxoiwxepinvcykg` untouched).

---

## 1. Rehearsed DDL Stack

1. `supabase/migrations/20261217090000_p2p_three_active_trade_cap_and_capacity_ads.sql`
2. `supabase/migrations/20261217091000_p2p_reliability_strikes_cancellations_reputation_appeals.sql`
3. `supabase/migrations/20261217092000_p2p_ad_spam_guard_and_fraud_evidence_registry.sql`

---

## 2. Adversarial Scenarios Verified in Real PG17 Execution

| Scenario Tested | Expected Security Invariant | Observed PG17 Outcome |
|---|---|---|
| **Cross-role / multi-asset 3-trade cap** | 2 buy trades (`BTC/USD`, `ETH/INR`) + 1 sell trade (`USDT/INR`) -> total `3`; attempting a 4th insert (`LTC/EUR`) MUST fail with `ACTIVE_TRADE_LIMIT_REACHED` | **PASS** — 4th insert rejected (`SQLSTATE P0001` containing `ACTIVE_TRADE_LIMIT_REACHED`) |
| **Concurrent race (5 parallel workers at `2/3` capacity)** | Deterministic `public.profiles` UUID lock ordering serializes competing transactions so max `1` succeeds (`3/3`) and `4` fail cleanly | **PASS** — `succeeded=1`, `failed=4`, post-race active count strictly `= 3` |
| **Inconsistent `status`/`escrow_status` fail-closed check** | Setting `status='completed'` while leaving `escrow_status='locked'` MUST NOT free capacity | **PASS** — `p2p_is_trade_consistently_terminal` returned `false`; active count stayed `3` |
| **Capacity-based ad auto-hide & selective auto-restore** | At `3/3`, public active ads (`capAd1`) auto-pause with `pause_reason='active_trade_cap'`; manual `owner_paused` & `admin_paused` ads keep their distinct reasons; settling 1 trade to `completed/released` auto-restores ONLY `capAd1` while leaving `owner_paused` & `admin_paused` paused | **PASS** — verified exact row-by-row `active` & `pause_reason` states before and after settlement |
| **3-strike seller non-response rolling 7d cooldown + no-fault exclusion** | 2 strikes -> `0` cooldown; `no_fault_cancel` / `bank_outage` attempted with `counts_as_strike=true` blocked by CHECK; 3rd strike triggers **6h** `all_p2p` cooldown & pauses ads; repeat 30d event escalates **12h**, 3rd escalates **24h + admin review** | **PASS** — exact `6h`, `12h`, `24h` + `requires_admin_review=true` verified |
| **Buyer 3 at-fault cancellations in 24h** | 3 `buyer_fault_cancel` events trigger **24h `buy_only`** restriction (`BUYER_AT_FAULT_CANCELLATION_ABUSE`) | **PASS** |
| **30d reputation floor & minimum sample protection** | `< 5` valid orders never triggers 80% lock; `6` valid orders with `< 80%` blocks new ad publish with `ADVERTISER_COMPLETION_FLOOR_UNMET` | **PASS** — enforced both on RPC & `p2p_ads` trigger |
| **Ad spam limits** | Pair limit (`3` active ads same pair -> 4th fails `USER_PAIR_AD_LIMIT_REACHED`) & duplicate price/limits fail (`DUPLICATE_ADVERTISEMENT_DETECTED`) | **PASS** |
| **UTR / receipt SHA-256 reuse & third-party payer mismatch** | Duplicate UTR hash or receipt hash across orders flags `duplicate_reference_detected=true` & `escalate_money_mule=true`; payer name mismatch triggers `escalate_money_mule=true` | **PASS** |
| **RLS / privilege separation** | Non-participant / `anon` blocked from reading another user's `p2p_user_restrictions` and `p2p_responsibility_events` | **PASS** (`0` rows leaked under `anon` & outsider `authenticated` JWT claims) |
