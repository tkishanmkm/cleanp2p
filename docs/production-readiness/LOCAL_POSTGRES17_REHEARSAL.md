# WAYONES — Local PostgreSQL 17 Full Financial, Security & Load Rehearsal Report (Phase 12 & 16)

**PostgreSQL Engine:** Local PostgreSQL `17.12` binaries (`C:\Program Files\PostgreSQL\17\bin`) on disposable isolated `initdb` clusters
**Notice:** Local PG 17 rehearsals verify PostgreSQL SQL semantics, triggers, RLS, locks, and concurrency invariants accurately, but are **not** a substitute for hosted Supabase PostgREST/Auth/pg_cron/pg_net integration or production restore testing.

---

## 1. Suite Coverage (`16 / 16` Disposable PG 17 Suites Executed Without Skips)

1. `tests/rehearsal-20261216-infra-migrations.pg17.mjs` — `asset_networks` seed, 4-row orphan address quarantine & anti-reactivation trigger, `consume_distributed_rate_limit` bucket enforcement & service-role fencing.
2. `tests/rehearsal-20261216-migrations.pg17.mjs` — `trade_messages`/`trade_chat_messages` participant & active-trade triggers, `set_user_block_atomic` profile sync, private feedback/ledger read RLS.
3. `tests/rehearsal-custodial-lifecycle.pg17.mjs` — From-zero synthetic HD provisioning, 6-asset deposit/reorg ledger, orphan quarantine, and 8-role `expire_p2p_trade` matrix.
4. `tests/rehearsal-escrow-dispute-adversarial.pg17.mjs` — Simultaneous escrow release/cancel races and `expire_p2p_trade` boundary enforcement.
5. `tests/rehearsal-financial-concurrency.pg17.mjs` — Concurrent `execute_internal_transfer` balance invariants & fee snapshot immutability.
6. `tests/rehearsal-kyc-fingerprint-minimisation.pg17.mjs` — Atomic `kyc_identity_fingerprints` upsert, raw document field clearing, duplicate block, out-of-order delayed webhook protection.
7. `tests/rehearsal-p2p-safety-controls.pg17.mjs` — 3-active-trade cap, capacity ad auto-hide/restore, 3-strike seller cooldown, buyer cancels, 30d reputation, ad spam & UTR/payment-reference reuse fraud.
8. `tests/rehearsal-p2p-production-release-interlocks.pg17.mjs` — Private release gate blocking direct trade inserts and active ad publication until release toggle.
9. `tests/rehearsal-publicaml-kyt-credit-gate.pg17.mjs` — PublicAML audit correlation, UTXO multi-sender credit trigger, unscreened/mismatched blocking, LTC disabled verification.
10. `tests/rehearsal-internal-rls.pg17.mjs` — Internal worker/rate-limit/KYT table RLS enforcement.
11. `tests/rehearsal-legacy-postgres-only-secdef-search-path.pg17.mjs` — Empty `search_path` enforcement on legacy `postgres`-owned `SECURITY DEFINER` helpers.
12. `tests/rehearsal-private-service-table-deny-policy.pg17.mjs` — Deny-all policies on private/internal service tables.
13. `tests/rehearsal-trade-admin-identity-account-hold.pg17.mjs` — Canonical admin verification & account-hold enforcement in trade initiation.
14. `tests/rehearsal-withdrawal-admin-review-forward-hardening.pg17.mjs` — Withdrawal approval/rejection paired identity & balance guards.
15. `tests/rehearsal-migration-reconciliation.pg17.mjs` **(NEW)** — Production-baseline prior schema (`20261217080216` state), mid-migration fault rollback (`asset_networks` confirmed rolled back cleanly), sequential execution of all 12 pending Dec 2026 migrations, postcondition RLS/grant/data verification.
16. `tests/rehearsal-load-recovery-adversarial.pg17.mjs` **(NEW)** — Controlled multi-worker load, contention, deadlock avoidance via canonical lock ordering, serialization retry, and worker lease-expiry recovery.

*(Windows UAC fix applied across all PG 17 rehearsal scripts so `S-1-5-32-544` deny-only tokens execute all tests instead of skipping.)*

---

## 2. Measured Load, Concurrency & Recovery Benchmark Telemetry

- **Environment:** 8-core local workstation (`hardwareCpus = 8`), `pg.Pool({ max: 15 })`, local PG `17.12` (`max_connections = 64`), zero network RTT.
- **Measured Scenarios (`rehearsal-load-recovery-adversarial.pg17.mjs`):**

| Scenario | Concurrency / Volume | Elapsed (ms) | p50 (ms) | p95 (ms) | Invariants Verified |
|---|---|---:|---:|---:|---|
| Concurrent wallet debits & double-entry ledger transfers | 80 concurrent workers competing on `$100` balance (`$10` step) | `164.0` | `3.70` | `16.44` | Strictly 10 succeeded, 70 rejected; zero negative balance; ledger net `SUM(delta) = 0` |
| Distributed PostgreSQL rate-limit (`consume_distributed_rate_limit`) | 200 concurrent calls (limit `50`) | `258.1` | `9.02` | `67.87` | Strictly `50` allowed, `150` denied; zero race bypasses |
| Escrow release vs expiry race | 40 parallel workers across 10 locked trades | `17.5` | `3.56` | `14.31` | Strictly 10 settlements (`0` double releases, `0` remaining locked balance) |
| Ordered-lock `SERIALIZABLE` transfers with jittered retry (`40001`/`40P01`) | 16 bidirectional concurrent tx | `183.2` | — | — | `48` retries completed cleanly (`0` lost updates; notice un-ordered deadlocks initially triggered PostgreSQL `1000ms` `deadlock_timeout` exhaustion until canonical `ORDER BY user_id` locking was added) |
| Worker crash mid-flight -> lease fence -> recovery | Sequential claim + expiry injection | `< 50` | — | — | `worker-B` blocked while `worker-A` lease active; `worker-B` recovers exact persisted `signed_tx_hex` & `tx_hash` once lease expires |

**Bottleneck Observed:** Unordered bidirectional balance updates deadlock under `SERIALIZABLE` (`deadlock_timeout = 1s`); canonical lock ordering (`ORDER BY user_id FOR UPDATE`) + bounded randomized retry backoff eliminates deadlocks and drops total batch runtime by >500x.

---

## 3. Stage 2 PG 17.12 GCRA Rate-Limit Rehearsal Addendum (2026-12-18)

17. `tests/rehearsal-gcra-rate-limit.pg17.mjs` **(NEW Stage 2)** — Rehearses `20261216102000` + `20261218100000` on disposable PG `17.12`:
    - Verifies exact burst cap (`5/5` allowed, `6th` denied with `retry_after_seconds` `1..5`s and without poisoning `tat`).
    - Proves 40-parallel-transaction race safety on budget `10` (strictly `10` allowed, `30` denied, `0` over-grants).
    - Proves mathematical token replenishment after the GCRA emission interval elapses (`1150ms` wait -> recovery allowed).
    - Verifies 50-row bounded `SKIP LOCKED` opportunistic cleanup + explicit `purge_expired_api_rate_limit_buckets(500)` clearing remaining `25` stale rows.
    - Verifies `authenticated` role execution rejection (`42501` permission denied) across separate rolled-back transactions.

---

## 4. Stage 3 PG 17.12 Advisor Policy Consolidation Rehearsal (2026-12-18)

18. `tests/rehearsal-advisors-policy-consolidation.pg17.mjs` **(NEW Stage 3)** — Bootstraps all 14 overlapping policy groups matching live `eaiwgfxoiwxepinvcykg`, confirms `>=14` role/command overlaps before migration, applies `20261218110000_consolidate_permissive_select_policies.sql` **twice** (verifying full idempotency), verifies **`0` remaining permissive overlap groups**, and tests `anon`, `authenticated user A`, and `admin` row isolation (`4.52s`, PASS).
