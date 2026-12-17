# WAYONES — Financial Invariant & Double-Entry Ledger Audit

**Audit Date:** 2026-12-16  
**Critical Financial Boundaries:** Internal Transfers (`execute_internal_transfer`), P2P Escrow Lifecycle (`initiate_trade_with_escrow`, `release_trade_escrow`, `cancel_p2p_trade`, `expire_p2p_trade`), Deposit Crediting (`process_deposit_atomic_with_lease`), Withdrawals (`withdrawalService.ts`), Reconciliation (`walletLedgerReconciliation.ts`).

---

## 1. Core Financial Invariants Audited

1. **Zero Negative Balances:** `wallet_assets.balance >= 0` and `wallet_assets.in_escrow >= 0` enforced via RPC guards and balance constraints before any debit or escrow lock.
2. **Double-Entry Paired Conservation:**
   - **Internal Transfer:** Sender debit `-(recipient_amount + fee_amount)` + Recipient credit `+recipient_amount` + Platform fee `fee_amount` strictly conserves net balance (`sum(balance) + sum(fees) == constant`).
   - **P2P Escrow Lock & Settlement:** Seller `balance` decreases by `(crypto_amount + escrow_fee)` while `in_escrow` increases atomically; on release, `in_escrow` decreases and Buyer `balance` increases; on cancel/expire, `in_escrow` returns atomically to Seller `balance`.
3. **Deterministic Lock Ordering (Deadlock Freedom):** Both `execute_internal_transfer` (`validate_internal_transfer_participants`) and escrow lock/release acquire advisory transaction locks (`pg_advisory_xact_lock`) and lock `profiles` rows in ascending UUID order (`p_a < p_b ... FOR UPDATE`) before touching `wallet_assets`.
4. **Strict Idempotency & Parameter-Tamper Rejection:** Transfers compute a SHA-256 `request_fingerprint` over `(sender_id, recipient_id, asset, amount)` and fail closed with `IDEMPOTENCY_KEY_REUSE_CONFLICT` if a caller replays an idempotency key with altered parameters.
5. **Escrow Dispute Separation:** Participant release routes reject disputed trades (`TRADE_DISPUTE_REQUIRES_ADMIN_RESOLUTION`) and admin-claimed callers, forcing dispute settlement exclusively through verified non-support admin APIs (`verifyServerAdmin`).
6. **Live Production Cleanliness:** `eaiwgfxoiwxepinvcykg` currently holds `wallets = 0`, `wallet_assets = 0`, `trades = 0`, `onchain_deposits = 0`, `onchain_withdrawals = 0`, `ledger_entries = 0` (zero customer financial state).

---

## 2. Database-Backed PG17 Concurrency & Invariant Proof

Executed in `tests/rehearsal-financial-concurrency.pg17.mjs` against real local PostgreSQL 17 using `execute_internal_transfer` (`20261006020000` + `20261123161900` fee model + `20261107170000` fee snapshot + `20261129093044` participant eligibility + `20261129093335` error codes):

| Scenario Executed Under Concurrent PG Connections | Observed Result |
|---|---|
| **Double-spend race:** Alice (`100.00 USDT`) fires two concurrent `80.00 USDT` (`81.20` debit) transfers via `Promise.all` | **PASS:** Exactly 1 succeeded, 1 failed (`Insufficient USDT balance`); 0 negative balances |
| **5-way idempotent replay race:** 5 parallel calls with identical key `idem-replay-1` | **PASS:** All 5 returned the single canonical `transfer_id` with zero double-debit |
| **Idempotency key conflict:** Reuse `idem-replay-1` with amount `11` instead of `10` | **PASS:** Rejected with `IDEMPOTENCY_KEY_REUSE_CONFLICT` |
| **Bilateral deadlock stress:** Parallel `Alice -> Bob` and `Bob -> Alice` transactions | **PASS:** Both succeeded cleanly without SQL deadlock |
| **Restriction gates:** Tier-1 KYC sender, self-transfer, disabled asset `DOGE` | **PASS:** Rejected with `KYC_REQUIRED`, `SELF_TRANSFER_BLOCKED`, `UNSUPPORTED_TRANSFER_ASSET` |
| **Global conservation law:** `SUM(wallet_assets.balance) + SUM(transfers.fee_amount)` across all rows | **PASS:** Exact equality to initial seed balance (`250.00000000`) |

---

## 3. P2P State-Transition Matrix

| From Status | Allowed Action | Actor Allowed | DB / Server Invariant |
|---|---|---|---|
| `created` / `escrow_locked` | `MARK_PAID` | Buyer only | Checks active status, escrow locked, valid payment method |
| `created` / `escrow_locked` / `paid` | `CANCEL_TRADE` | Participant (`paid` cancel restricted per rules) or verified system/admin expiry when unpaid | Returns `crypto_amount + escrow_fee` from `in_escrow` to `balance` atomically; blocks on open dispute |
| `paid` / `buyer_marked_paid` / `payment_sent` | `RELEASE_ESCROW` | Seller only (+ 2FA check), NEVER support/admin claim, NEVER if disputed | Debits `in_escrow`, credits Buyer `balance`, emits ledger entries |
| `created` / `escrow_locked` (unpaid & past timeout) | `EXPIRE_TRADE` | Participant or verified server admin (`verifyServerAdmin`, fixed in this audit from `app_metadata.role`) | Atomic refund of locked escrow; blocked if paid/disputed/terminal |
| `paid` / active trade | `RAISE_DISPUTE` | Buyer or Seller | Sets `is_disputed=true`, opens single `disputes` case idempotently |
| `disputed` | `ADMIN_RESOLVE` | Verified full admin (2FA, non-support) | Releases to buyer or refunds seller atomically with audit record |

---

## 4. Open Financial Verification Limitations

- Remote schema-faithful PostgREST/Supabase HTTP integration suites (`test:financial-integration` — `p2p-trade-flow.test.ts`, `security-verification.test.ts`, `canonical-deposit-cutover.test.ts`) remain skipped without a disposable schema-equivalent Supabase/PostgREST endpoint.
- All financial paths remain gated by `PRODUCTION_FUNDS_CAPABILITIES` until non-exportable custody and KYT screening are operational.
