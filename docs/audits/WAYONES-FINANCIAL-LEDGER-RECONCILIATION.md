# WAYONES — Financial Ledger & Double-Entry Reconciliation Audit

**Date:** 2026-12-16  
**Scope:** Append-only financial ledger integrity, atomic balance movement, concurrent transfer/escrow race safety, reorg compensation, and RBAC hardening on `expire_p2p_trade`.

---

## 1. Ledger & Balance Invariants Enforced

1. **Authoritative Source of Truth:** `public.wallet_assets` (paired atomically with `public.ledger_entries`) holds customer settled, locked, reserved, ad-reserved, escrow, and pending-withdrawal accounting. Frontend UI inputs and unconfirmed chain queries can never mutate balances.
2. **Non-Negativity & Conservation Laws:**
   - Every ledger mutation executes inside a single PostgreSQL transaction using `FOR UPDATE` row locking and enforces `CHECK (balance >= 0)`, `CHECK (in_escrow >= 0)`, and `CHECK (in_withdrawal >= 0)`.
   - **Internal Transfers (`execute_internal_transfer`):** Debits sender `(amount + fee)` and credits recipient `amount` + platform fee leg `fee` atomically under unique `idempotency_key` replay protection (`rehearsal-financial-concurrency.pg17.mjs` PASS: zero double spend across simultaneous requests).
   - **P2P Escrow Settlement & Expiry (`initiate_trade_with_escrow`, `release_trade_escrow`, `cancel_p2p_trade`, `expire_p2p_trade`):** State transitions (`ESCROWED` -> `RELEASED` vs `CANCELLED`/`EXPIRED`) are mutually exclusive via atomic `UPDATE ... WHERE status = ...`; simultaneous release vs cancel race leaves total system conservation exact (`rehearsal-escrow-dispute-adversarial.pg17.mjs` PASS).
   - **Deposit Finality & Reorg Reversal:** Confirmed deposits create unique `reference_id` credits; duplicate delivery returns `ALREADY_CREDITED` idempotently; reorg after provisional credit inserts a compensating `DEPOSIT_REORG_REVERSAL` negative entry rather than mutating historical ledger rows (`rehearsal-custodial-lifecycle.pg17.mjs` PASS).

---

## 2. Hardening of `public.expire_p2p_trade(uuid)` (`20261216103000`)

- **Live Production Defect Confirmed:** Inspection of `eaiwgfxoiwxepinvcykg` confirmed live `expire_p2p_trade(uuid)` checked `auth.users.raw_app_meta_data->>'role' = 'admin'` while `release_trade_escrow` and `cancel_p2p_trade` already blocked stale metadata claims.
- **Forward-Only Fix (`20261216103000_harden_expire_p2p_trade_admin_identity.sql`):** Replaces metadata checks with `public.is_active_admin_identity(auth.uid())` while preserving `service_role` background expiry workers, keeping `search_path = ''`, and rejecting anonymous, ordinary customer, suspended customer, fake `app_metadata` admin, and unauthorized support calls (`8-role` RBAC test matrix in `rehearsal-custodial-lifecycle.pg17.mjs` PASS).

---

## 3. Open Database & Integration Items

- `20261216090000`–`20261216103000` remain locally rehearsed in PG 17 only (held from production until `paxonesflows` has verified backup/restore off `tier_free`).
- `admin_resolve_trade_dispute_atomic` (`20261108043000`) & `PAXONES_ATOMIC_DISPUTE_SETTLEMENT_ENABLED` remain disabled/fail-closed pending production DDL approval.
- `bun run test:financial-integration` remains explicitly `SKIP`ped until a schema-faithful disposable remote Supabase/PostgREST target exists (`cleanp2p-staging` `tazvjyrdondcrdrkggqe` has only 9 migrations).
