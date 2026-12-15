# WAYONES production-hardening validation report
**Date:** 15 December 2026

**Repository:** tkishanmkm/cleanp2p (WAYONES)

**Branch:** wayones/production-hardening-20261215

**Base commit:** 20c4b43e492966fe9187801df0b8801793fed1bf

## Executive result

The isolated release branch passes the available automated source, contract, browser-mock, build, and local SQL-rehearsal checks. Five narrowly scoped forward-only security migrations have also been applied to production and catalog-postflight verified. WAYONES is **not certified for live customer transactions**: real database-backed end-to-end tests against a schema-matched disposable Supabase project remain unrun. The five migrations did not alter financial controls, balances, ledger rows, wallet keys, cron jobs, or deployment.

## Verified test results

| Check | Result | Scope / qualification |
|---|---:|---|
| JavaScript regression inventory | **844 passed, 0 failed, 16 skipped** | 860 reported cases; Bun-only files were run separately |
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
| Migration version check | **628 unique versions** | No duplicate migration versions |
| git diff --check | **Passed** | No whitespace errors |

The Playwright suite covers public/auth routes, unauthenticated API gates, mocked authenticated route rendering, responsive layout, transfer-fee display, ad controls, trade filters, localization and accessibility. It is a browser/UI check against a local mock service, not a transaction simulation.

## Additional withdrawal review hardening

A read-only production inspection found a gap between the current source intent and the deployed withdrawal-review functions:

- The deployed approve_withdrawal(uuid,uuid) did not compare both mirror destination fields to the canonical payout destination and did not validate the full deducted total.
- The deployed reject_withdrawal_pending_approval(uuid,uuid,text) validated the total but did not compare both mirror destination fields to the canonical destination.

The following **forward-only production migration was applied**:

supabase/migrations/20261215073413_harden_withdrawal_admin_review_paired_identity_totals.sql

It checks the exact function signatures, schema columns, owner, SECURITY DEFINER, empty search_path, and service-only execute grants before it attempts to patch either function. It compares the canonical payout destination with both legacy destination mirrors, checks user/asset/network/principal identity, compares network_fee and total_deducted against the canonical on-chain record, checks metadata totals where present, and rejects pre-existing broadcast transaction identifiers on the review path. It inserts the same guard before approval and rejection replay/mutation logic.

The migration passed an isolated PostgreSQL 17 rehearsal using synthetic tables and users:
- valid approval and rejection records passed;
- a valid case where legacy fee differed from reserved network_fee still passed using the authoritative network_fee;
- destination mismatch, inconsistent metadata total and existing transaction hash were rejected with WITHDRAWAL_ADMIN_PAIR_MISMATCH;
- both function guards installed while owner, SECURITY DEFINER, empty search_path and ACLs were retained.

The local synthetic-schema rehearsal and live production preflight/postflight both passed. Production recorded the migration as `20261215073413`; staging was not modified.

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

All source work is confined to the isolated release branch and this worktree. Five narrow security migrations were applied to production: `20261215064453_enable_rls_on_internal_worker_tables`, `20261215070417_explicit_deny_policies_for_private_service_tables`, `20261215071752_harden_legacy_postgres_only_secdef_search_paths`, `20261215073413_harden_withdrawal_admin_review_paired_identity_totals`, and `20261215080607_harden_trade_admin_identity_and_account_hold`. No hosted settings, balances, ledger rows, wallet records, secrets, cron schedules or signing keys were changed; no Didit session or paid check was created; no wallet signing/broadcast was attempted; and no GitHub push or Render deployment was performed.

## Release decision

- **Source/build validation:** passed.
- **Automated test inventory:** passed with the stated exclusions.
- **Local withdrawal SQL rehearsal:** passed.
- **Production transactional end-to-end certification:** not complete.
- **Live-funds release:** blocked.**

The correct next release gate is a dedicated disposable Supabase project replayed to the exact migration/schema version, followed by real two-account transactional tests, concurrency/idempotency checks, chain testnet E2E, key custody and recovery evidence, and a separate reviewed production migration rollout.


## Follow-on database release evidence

- Exact source-vs-production comparison of the 628 local migration files against 338 production records: `docs/production/24-production-migration-ledger-reconciliation-20261215.md`.
- Read-only production inspection and strengthened local preflight/postflight for internal worker-table RLS: `docs/production/25-internal-worker-table-rls-production-review-20261215.md`.
- The three RLS/search-path hardenings, withdrawal review guard and P2P active-admin/hold guard have been applied and verified. The schema-matched full financial E2E rehearsal gate remains open.


## Follow-on completion — internal worker-table RLS — 2026-12-15

- Production migration `20261215064453_enable_rls_on_internal_worker_tables` was applied after a fresh catalog preflight and a disposable PostgreSQL 17 rehearsal.
- Postflight verified all five internal worker tables have RLS enabled and exactly one expected restrictive deny-all policy; direct service_role/anon/authenticated/PUBLIC DML remains absent.
- The five worker routines retained postgres ownership, SECURITY DEFINER, empty search_path, service_role EXECUTE and no anon/authenticated/PUBLIC EXECUTE.
- PostgreSQL 17 rehearsal: 1/1 PASS under a temporary NETWORK SERVICE task. The task, ProgramData artifacts and recursive NETWORK SERVICE worktree ACL grant were removed. Full Node suite 831 pass/0 fail/16 skipped; Bun 6/6; migration filename check 625/625 unique.
- Production migration history now records 338 versions through 20261215080607. The 290 source-only historical/interleaved versions remain unreconciled. Five narrow production security migrations were applied; no historical SQL migration was bulk-replayed.
- Wallet provisioning, independent custody, live transaction E2E, Didit operator setup, confirmation dispatch and customer-funds release remain blocked. The global kill switch and withdrawal/UTXO controls remain closed.


## Superseding database and security addendum — 15 December 2026

The original change-boundary wording above predates the follow-on database work and is superseded for the five narrowly scoped migrations listed here. The following production migrations were applied after read-only preflight, isolated PostgreSQL 17 rehearsal and postflight:

- `20261215064453_enable_rls_on_internal_worker_tables` — 5/5 internal worker tables protected.
- `20261215070417_explicit_deny_policies_for_private_service_tables` — 24/24 private service tables now have restrictive deny-all policies; existing grants were not changed.
- `20261215071752_harden_legacy_postgres_only_secdef_search_paths` — 8/8 legacy postgres-only SECURITY DEFINER functions pinned to `pg_catalog`; function bodies and ACLs unchanged.

All five disposable PostgreSQL 17 rehearsals passed 1/1: internal worker RLS, 24 private-table policies, eight legacy function search paths, withdrawal admin review and P2P active-admin/hold guards. Static migration contracts and the full Node/Bun/build checks are recorded in the final progress addendum.

Fresh production ledger: 338 recorded migrations through `20261215080607`; 628 source SQL files; 338 exact production version/name matches; 290 source-only historical/interleaved candidates. No historical migration was bulk-replayed. Supabase advisor now shows 3 categories: one insufficient MFA options warning, leaked-password protection disabled, and ten intentional authenticated SECURITY DEFINER RPCs documented in `docs/production/26-production-security-advisor-triage-20261215.md`.

The broader launch decision remains blocked by wallet provisioning, independent key custody, real financial E2E, Didit operator setup and deposit-confirmation dispatch. Global kill switch, withdrawals and UTXO withdrawals remain disabled. No push or Render deployment was performed.


## Fourth production database hardening — withdrawal administrator paired records — 2026-12-15

Applied `20261215073413_harden_withdrawal_admin_review_paired_identity_totals` after exact signature/column/ACL preflight and disposable PostgreSQL 17 rehearsal (1/1). The approval and rejection RPCs now reject inconsistent payout destination mirrors, user/asset/network/principal identities, authoritative reserved fees, total deductions and pre-existing transaction IDs before replay or mutation. All 23 referenced columns matched exact live types. Postflight confirmed both service-only SECURITY DEFINER functions retain owner, empty search_path and ACLs.

A fresh read-only check confirmed withdrawals remain disabled, the global kill switch remains active and UTXO withdrawals remain disabled. No live payout or refund was exercised. Details: `docs/production/27-withdrawal-admin-review-paired-identity-hardening-20261215.md`.

Current source/production migration reconciliation: 628 local SQL files, 338 applied production versions, 338 exact matches, 290 source-only historical/interleaved migrations for manual disposition.

## Final validation refresh — 15 December 2026

- JavaScript regression inventory: **844 passed, 0 failed, 16 skipped** across 860 cases (212 `.test.mjs` files; 2 Bun-only files tested separately).
- Bun-only regression suite: **6/6 passed**.
- Focused database migration, ledger, withdrawal-review and trade-authorization contracts: **29/29 passed**.
- TypeScript compiler: **passed**.
- Worker production bundle: **passed**, 470.7 KB.
- Next.js optimized production build: **passed**, all 33/33 static pages generated. Existing project-wide ESLint warnings remain; no build errors.
- Migration filename preflight: **628/628 valid and unique**.
- `git diff --check`: **passed**.
- Five live forward-only production security migrations applied and postflight checked, latest `20261215080607`. No historical/interleaved migration batch replayed.

These results do not constitute financial end-to-end or custodial certification. The launch blockers in the executive summary remain in force.

## Fifth production security hardening — P2P active-admin and account-hold gates — 2026-12-15

Applied `20261215080607_harden_trade_admin_identity_and_account_hold` after exact function/helper fingerprint, ownership, security-setting and ACL preflight. The forward patch replaces the legacy maintenance-mode admin flag shortcut with `is_active_admin_identity` and adds explicit `is_on_hold` plus active `profiles.status` checks for both trade participants. Disposable PG17 rehearsal: 1/1; static contracts: 3/3. Production postflight verified the guard markers and unchanged RPC grants/owner/search path. See `docs/production/28-trade-admin-identity-account-hold-hardening-20261215.md`. The remaining nine authenticated SECURITY DEFINER RPCs were also reviewed from live production definitions and exact ACLs; findings and new contracts are in `docs/production/29-authenticated-rpc-review-remaining-nine-20261215.md`.

Fresh migration reconciliation: **628** local SQL files, **338** production records, **338** exact version/name matches and **290** source-only historical/interleaved candidates. No historical SQL batch was replayed.

## Final validation refresh after fifth production migration — 15 December 2026

- JavaScript regression inventory: **844 passed, 0 failed, 16 skipped** across 860 cases (211 Node `.test.mjs` files).
- Bun-only regression suite: **6/6 passed**.
- Focused security migration, ledger and authorization contracts: **29/29 passed**.
- TypeScript compiler: **passed**.
- Worker production bundle: **passed**, 470.7 KB.
- Optimized Next.js production build: **passed**, 33/33 static pages generated. Existing project-wide ESLint warnings remain; no build errors.
- Migration filename check: **628/628 valid and unique**.
- `git diff --check`: **passed**.
- Latest production migration: `20261215080607_harden_trade_admin_identity_and_account_hold`; production ledger 338 records, all 338 source version/name pairs match; 290 source-only migrations remain manually gated.
- The fifth migration fixes P2P maintenance admin identity and caller/counterparty hold/status checks. Exact-source disposable PostgreSQL 17 rehearsal 1/1 and static contracts 3/3; production postflight preserves function owner, SECURITY DEFINER, empty search_path and grants.

Commercial funds certification remains blocked by independent custody, provisioning, Didit operator setup and full schema-matched transactional/testnet evidence. No push or deployment was performed.
## Final review completion — remaining authenticated RPCs — 15 December 2026

- Nine remaining authenticated SECURITY DEFINER RPCs were captured directly from the live production catalog and reviewed for caller binding, participant/session ownership, account holds/status, active-admin identity, owner/search_path and exact role ACLs.
- No further authorization defect or privilege change was justified. None is executable by anon/PUBLIC; authenticated EXECUTE is intentional and source-bound. Four of the nine also retain service_role EXECUTE for trusted internal flows.
- New regression file: `tests/authenticated-security-definer-remaining-rpc-authorization.test.mjs`; **5/5 passed**.
- Expanded full Node suite: **844 passed, 0 failed, 16 skipped** across 860 cases (212 `.test.mjs` files). Bun 6/6. Focused security/migration contracts 29/29. Migration version check 628 unique. `git diff --check` passed.
- Evidence: `docs/production/nine-authenticated-rpc-live-snapshot-20261215.json` and `docs/production/29-authenticated-rpc-review-remaining-nine-20261215.md`.

The remaining generic Supabase advisor warning persists because authenticated EXECUTE is intentionally required for those user-facing RPCs; do not remove the permissions merely to hide the warning.