# WAYONES — Advertiser Reliability, Strikes, Cancellation & Cooldown Audit

**Audit Date:** 2026-12-17  
**Migrations:** `20261217090000`, `20261217091000`, `20261217092000` (PG17 rehearsed locally)  
**Runtime Services:** [p2p-policy.ts](file:///c:/Users/theki/wayones-release-audit-20261215/src/lib/p2p-safety/p2p-policy.ts), [safety-status/route.ts](file:///c:/Users/theki/wayones-release-audit-20261215/src/app/api/p2p/safety-status/route.ts), [appeals/route.ts](file:///c:/Users/theki/wayones-release-audit-20261215/src/app/api/p2p/appeals/route.ts), [admin/p2p/risk/route.ts](file:///c:/Users/theki/wayones-release-audit-20261215/src/app/api/admin/p2p/risk/route.ts)

---

## 1. Strict Separation of the Three Distinct Reliability Signals

| Signal | Triggering Condition | Counting Mechanism | Penalty / Effect | Excluded Events |
|---|---|---|---|---|
| **A. Offline Advertiser Pre-Order Attempt** | Buyer fails/times out attempting to open an ad where owner appears offline | Preserved `ad_offline_open_attempts` + `record_ad_offline_open_attempt(text,text)` (per-buyer idempotent) | Pauses that ad at `3` qualifying offline attempts | **NEVER** counts toward 3-strike order non-response cooldowns or P2P bans |
| **B. Active-Trade Capacity Cap** | Account holds `>= 3` non-terminal trades across buy/sell/coins/fiats | Deterministic `public.trades` trigger `enforce_user_active_trade_limit` (`ACTIVE_TRADE_LIMIT_REACHED`) | Blocks 4th trade; auto-hides public ads with `pause_reason='active_trade_cap'` and restores **only** those when active trades `< 3` and healthy | **NEVER** auto-restores `owner_paused`, `admin_paused`, `risk_restricted`, or `non_response_cooldown` ads; **NEVER** releases locked escrow |
| **C. Verified Seller Non-Response Three-Strike Rule** | Existing order (`p_trade_id`), pending seller action, notification delivered, response deadline passed, `p_counts_as_strike=true` | `record_p2p_responsibility_event()` checks `COALESCE(p_notification_delivered_at <= now AND p_response_deadline_at <= now)` + CHECK `p2p_no_fault_excluded_from_strikes` | **3 strikes in 7 days:** pauses ads (`non_response_cooldown`) + **6h** cooldown; **2nd in 30d:** **12h**; **3rd+ in 30d:** **24h + `requires_admin_review=true`** | Excludes buyer no-show, buyer cancels, platform/DB/bank outage, KYC mismatch, unresolved disputes, and timely responses |

---

## 2. Buyer Cancellation & Unpaid Timeout Abuse Controls

- **3 at-fault buyer cancels within rolling 24 hours (`buyer_fault_cancel`):** applies a `24h` **`buy_only`** restriction (`BUYER_AT_FAULT_CANCELLATION_ABUSE`), leaving any active trades and sell-side responsibilities accessible for completion/dispute.
- **Consecutive unpaid timeouts (`buyer_unpaid_timeout`):** at **3 consecutive** timeouts (excluding resolved/no-fault gaps), escalates to a `24h` `buy_only` cooldown + `requires_admin_review = true`.
- **No-fault exclusions enforced in code & DB:** [recordP2PCancellationAttribution](file:///c:/Users/theki/wayones-release-audit-20261215/src/lib/p2p-safety/p2p-policy.ts) classifies `platform outage`, `database failure`, `bank outage`, `payment-provider outage`, `kyc mismatch`, and `seller no-show` as `no_fault_cancel` (`p_counts_as_strike = false`), and Postgres constraint `p2p_no_fault_excluded_from_strikes` forbids any `no_fault_*` / `platform_fault` / `bank_outage` event from having `counts_as_strike = true`.

---

## 3. 30-Day Advertiser Reputation & Penalty-Free Appeals

- `compute_user_p2p_30d_reputation(uuid)` aggregates `completed_orders`, `valid_orders` (excluding no-fault & platform-fault cancels), `completion_rate`, `at_fault_cancellation_rate`, `seller_non_response_rate`, `raw_appeal_count`, `upheld_complaint_count`, and average payment/release times.
- **Initial Launch Floor:** `completion_rate >= 80.00%` required to publish new ads **only after** `valid_orders >= 5` so a new advertiser's first single cancellation does not unjustly lock them out.
- **Appeals:** `submit_p2p_appeal` (`POST /api/p2p/appeals`) allows authenticated participants to appeal any responsibility event or restriction without penalty; `upheld_reversed` decisions lift the restriction cleanly in `/api/admin/p2p/risk`.
- **Full-Admin Separation:** `POST /api/admin/p2p/risk` enforces `verifyServerAdmin` (blocking `supportAdmin` and `supportReadOnly`), `is_active_admin_identity`, mandatory 10–2000 char `reason`, and before/after diffs in append-only `p2p_enforcement_audit_logs` + `admin_audit_logs`.
