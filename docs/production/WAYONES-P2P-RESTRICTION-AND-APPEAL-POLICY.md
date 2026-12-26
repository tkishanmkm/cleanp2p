# WAYONES — P2P Restrictions, Cooldowns & Appeal Governance Policy

**Effective Design Baseline:** 2026-12-17  
**Enforcement Scope:** Account-wide `public.trades`, `public.ads`, `public.p2p_ads`, `p2p_user_restrictions`, `p2p_appeals`, and `p2p_enforcement_audit_logs`.

---

## 1. Transparent Cooldown & Restriction Tiers

| Trigger | Scope | Duration | Effect on Existing Active Trades & Escrow | Appeal Eligibility |
|---|---|---|---|---|
| **Three Active P2P Trades Reached** | New trade creation + new/active ads (`active_trade_cap`) | Until active trades `< 3` via valid terminal settlement (`completed`/`released` or `cancelled`/`refunded`/`expired`) | Existing trades and escrowed funds stay intact; ads auto-restore **only** if paused specifically for `active_trade_cap` and no cooldown/manual/admin lock exists | N/A (automatic on settlement) |
| **Seller Non-Response (3 strikes in 7d)** | `all_p2p` (no new ads or incoming orders) | **6 hours** (1st); **12 hours** (2nd in 30d); **24h + manual admin review** (3rd+ in 30d) | Existing active trades remain completable and appealable; escrow balances remain protected | Full moderator appeal via `/api/p2p/appeals` |
| **Buyer At-Fault Cancellations (3 in 24h)** | `buy_only` (new buy orders paused) | **24 hours** | Existing sell/buy orders continue unaffected | Full moderator appeal via `/api/p2p/appeals` |
| **Consecutive Unpaid Buyer Timeouts (3+)** | `buy_only` + risk review | **24 hours + admin review** | Existing orders unaffected | Full moderator appeal via `/api/p2p/appeals` |
| **30-Day Completion Rate `< 80%` (`>= 5` valid orders)** | New ad publishing disabled | Until 30d rolling completion recovers `>= 80%` or misattributed strike reversed | Ongoing trades unaffected | Misattributed cancels removable by admin appeal reversal |
| **Per-Pair / Duplicate Ad Spam** | Rejects excess/identical active ads | Immediate (`409`) | Existing active ads stay live | N/A |

---

## 2. Safeguards Against Abuse & Misattribution

1. **No-Fault Protection:** Platform outages, database/API failures, bank or UPI network outages, seller no-shows, KYC mismatches, and unresolved disputes are explicitly tagged `is_no_fault` / `no_fault_cancel` and rejected by DB constraint if marked as a strike.
2. **Offline Open Attempts Isolation:** `record_ad_offline_open_attempt(text,text)` pauses idle ads at 3 pre-order open attempts without attributing a 3-strike cooldown penalty.
3. **Expiry & Auto-Restoration Boundaries:** `expire_and_restore_eligible_p2p_restrictions()` lifts expired timed restrictions and restores **only** ads paused for `non_response_cooldown` or `active_trade_cap`—never touching `owner_paused`, `admin_paused`, or `risk_restricted` ads.
4. **Penalty-Free Appeals:** Filing an appeal is never counted as a strike or misconduct; `raw_appeal_count` and `upheld_complaint_count` are stored independently.
5. **Production Rollout Gate:** Applying the forward-only `2026121709*` migrations and deploying to Render `wayones` remains gated on Supabase backup/restore capability, `prevent_transfers`/`prevent_new_trades` protection during rollout, and the broader custody/KYT/Didit commercial release prerequisites (`WAYONES P2P COMMERCIAL READINESS: NOT READY`).
