# WAYONES production-hardening validation report
**Date:** 15 December 2026

**Repository:** tkishanmkm/cleanp2p (WAYONES)

**Branch:** wayones/production-hardening-20261215

**Base commit:** 20c4b43e492966fe9187801df0b8801793fed1bf

## Executive result

The isolated release branch now passes the available automated source, contract, browser-mock, build, and local SQL-rehearsal checks. It is **not certified for live customer transactions**. Real database-backed end-to-end tests remain unrun because no schema-matched disposable Supabase test project is configured. Production financial controls, balances, jobs, Vault values, and deployment were not changed.

## Verified test results

| Check | Result | Scope / qualification |
|---|---:|---|
| JavaScript regression inventory | **827 passed, 0 failed** | 843 reported cases; Bun-only files were run separately |
| TypeScript regression inventory | **478 passed, 0 failed** | 147 suites; three DB-mutating suites excluded; one Deno-only JSR test could not run in this Node environment |
| Bun-only tests | **6/6 passed** | Wallet sequence privileges and supported ad payment methods |
| Playwright browser tests | **15/15 passed** | Local app, mocked Supabase; does not mutate or exercise production balances |
| TypeScript compiler | **Passed** | tsc --noEmit |
| Didit configuration / decision contracts | **22/22 passed** | Didit-only KYC path |
| Didit webhook contracts | **15/15 passed** | HMAC, replay, feature-status, owner/session checks |
| Deposit confirmation safety | **22/22 passed** | Worker approval, HMAC, lease and dispatch contracts |
| Wallet migration candidates | **10/10 passed** | Static forward-migration and rehearsal contracts |
| Blockchain worker | **5/5 passed** | Worker lease, signed-payload and approval gates |
| Chain evidence | **38/38 passed** | EVM, TRON and UTXO deposit/withdrawal evidence tests |
| Worker build | **Passed** | dist/worker.js approximately 470.7 KB |
| Optimized Next.js build | **Passed** | All 33 static pages generated; lint emitted project-wide warnings but no errors |
| Migration version check | **625 unique versions** | No duplicate migration versions |
| git diff --check | **Passed** | No whitespace errors |

The Playwright suite covers public/auth routes, unauthenticated API gates, mocked authenticated route rendering, responsive layout, transfer-fee display, ad controls, trade filters, localization and accessibility. It is a browser/UI check against a local mock service, not a transaction simulation.

## Additional withdrawal review hardening

A read-only production inspection found a gap between the current source intent and the deployed withdrawal-review functions:

- The deployed approve_withdrawal(uuid,uuid) did not compare both mirror destination fields to the canonical payout destination and did not validate the full deducted total.
- The deployed reject_withdrawal_pending_approval(uuid,uuid,text) validated the total but did not compare both mirror destination fields to the canonical destination.

A new **forward-only candidate** was added:

supabase/migrations/20261215040823_harden_withdrawal_admin_review_paired_identity_totals.sql

It checks the exact function signatures, schema columns, owner, SECURITY DEFINER, empty search_path, and service-only execute grants before it attempts to patch either function. It compares the canonical payout destination with both legacy destination mirrors, checks user/asset/network/principal identity, compares network_fee and total_deducted against the canonical on-chain record, checks metadata totals where present, and rejects pre-existing broadcast transaction identifiers on the review path. It inserts the same guard before approval and rejection replay/mutation logic.

The candidate passed an isolated PostgreSQL 17 rehearsal using synthetic tables and users:
- valid approval and rejection records passed;
- a valid case where legacy fee differed from reserved network_fee still passed using the authoritative network_fee;
- destination mismatch, inconsistent metadata total and existing transaction hash were rejected with WITHDRAWAL_ADMIN_PAIR_MISMATCH;
- both function guards installed while owner, SECURITY DEFINER, empty search_path and ACLs were retained.

**This was a local synthetic-schema rehearsal, not a replay against the complete hosted production schema. The migration has not been applied to production or staging.**

## Other source changes in this pass

- Participant escrow release now refuses disputed trades before settlement on the canonical and legacy release routes. It checks dispute rows, fails closed if dispute state cannot be read, requires the buyer-paid state, and preserves seller ownership and TOTP checks.
- Participant release cannot be turned into an admin path using either user_metadata.role or app_metadata.role.
- The platform-wallet TypeScript record type now matches the actual SQL columns and role values.
- The mark-paid migration preflight now checks the full-admin predicate used by its function.
- The financial-helper ACL preflight now checks the current four known callers explicitly, including their SECURITY DEFINER, ownership, empty-path and role-execute boundaries.
- Historical test contracts were updated where code had intentionally moved to canonical server-mediated routes, service-role lease wrappers, exact-case Didit mappings or fail-closed legacy endpoints. Guards were not relaxed to satisfy old assertions.

## What remains unverified / blocked

**No real financial transaction cycle has been executed.** In particular, the following have not been proven end-to-end against an isolated schema-matched live-like database:

- real Supabase signup/login/OAuth session lifecycle and RLS behavior;
- deposit ingestion through pending registration, confirmations and atomic ledger credit;
- withdrawal request, reservation, administrator approval/rejection, network broadcast, confirmation and refund;
- EVM/TRON/UTXO sweeps, gas funding, nonce coordination and finality recovery;
- two-user wallet transfer, fee posting and ledger reconciliation;
- escrow lock/release/cancel/expiry and dispute settlement;
- persistent ad CRUD, real-time two-user trade chat, notifications and media access.

The three integration suites that mutate financial test data require PAXONES_TEST_SUPABASE_URL, PAXONES_TEST_SUPABASE_SERVICE_ROLE_KEY, and PAXONES_TEST_DB_ALLOW_MUTATIONS=1. Those were not configured, so the tests were not run. Production credentials were not used as a substitute. One hot-wallet key-attestation test imports a Deno-only jsr: dependency and could not be executed under the Node test runner.

The current production readiness blockers still include:
- no provisioned production wallet fixtures, no active owned user deposit-address rows, and no production hot-wallet configuration;
- global withdrawal enablement remains false, the global kill switch remains active, and UTXO withdrawals remain disabled;
- deposit confirmation dispatch remains inactive;
- hot-wallet key custody is not independently isolated by HSM/KMS/MPC; setting private keys in application environment variables alone does not resolve custody controls;
- the configured Didit application/workflow still requires operator setup and publication, an app-scoped API key, allowed domain and webhook destination verification. Didit initiation remains disabled by default.
- the existing staging project was not used for mutating tests because its inspected table grants/RLS posture is not suitable for financial test data.

## Change and deployment boundary

All work is confined to the isolated release branch and this worktree. No hosted SQL migration was applied, no hosted settings or data were changed, no secret values were read or changed, no Didit session or paid check was created, no wallet signing/broadcast was attempted, and no GitHub push or Render deployment was performed.

## Release decision

- **Source/build validation:** passed.
- **Automated test inventory:** passed with the stated exclusions.
- **Local withdrawal SQL rehearsal:** passed.
- **Production transactional end-to-end certification:** not complete.
- **Live-funds release:** blocked.**

The correct next release gate is a dedicated disposable Supabase project replayed to the exact migration/schema version, followed by real two-account transactional tests, concurrency/idempotency checks, chain testnet E2E, key custody and recovery evidence, and a separate reviewed production migration rollout.


## Follow-on database release evidence

- Exact read-only comparison of the 625 local migration files against 333 production records: `docs/production/24-production-migration-ledger-reconciliation-20261215.md`.
- Read-only production inspection and strengthened local preflight/postflight for internal worker-table RLS: `docs/production/25-internal-worker-table-rls-production-review-20261215.md`.
- Neither migration was applied. The schema-matched database rehearsal gate remains open.
