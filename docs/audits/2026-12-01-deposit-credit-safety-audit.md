# Deposit credit safety audit â€” 2026-12-01

## Scope

Local source and contract audit of deposit registration, confirmation, and crediting. No production Supabase project, wallet, key, worker control, chain operation, or deployment was accessed or changed.

## Finding and repair

`tests/deposit-lifecycle-safety.test.ts` still expected a raw fatal-error log. The confirmations worker now deliberately logs `safeErrorLabel(err)` to avoid disclosing provider request details or responses while retaining its failure counter. The test was updated to require the sanitized log and `failedCount` increment. No wallet, worker, or SQL implementation changed.

## Verified controls

- Ingress registers only zero-confirmation candidates.
- Confirmation evidence is independently fetched before crediting.
- Deposit claims use bounded, expiring database leases.
- Credit uses the canonical atomic RPC and a transaction-output identity.
- Overlapping ingestion runs are coalesced.
- Ingress and webhook inputs validate transaction and token identity.

## Checks

- `tests/deposit-lifecycle-safety.test.ts`: PASS 11/11
- `tests/deposit-ingestion-no-direct-credit.test.ts`: PASS 2/2
- `tests/deposit-ingestion-single-flight.test.mjs`: PASS 2/2
- `tests/deposit-ingress-confirmation-trust.test.ts`: PASS 6/6
- `tests/deposit-webhook-identity-validation.test.ts`: PASS 4/4

Total: PASS 25/25.

These are local source/contract tests. A disposable schema-matched database remains necessary for runtime verification of the database RPCs and leases. Production readiness is not approved.

## Withdrawal follow-up

The withdrawal validation test had retained obsolete expectations that BTC/BTC and LTC/LTC were disabled. The current validator, configuration, and gated UTXO payout contracts support both pairs at eight decimal places. The test now asserts that supported behavior; unsupported asset/network pairs remain rejected.

Focused local verification:

- `tests/withdrawal-validation.test.ts`: PASS 8/8
- `tests/withdrawal-reservation-atomicity-contract.test.mjs`: PASS 6/6
- `tests/withdrawal-idempotency-contract.test.mjs`: PASS 6/6
- `tests/withdrawal-idempotency-lifecycle-audit.test.mjs`: PASS 6/6
- `tests/fail-closed-withdrawal-refund.test.ts`: PASS

Total: PASS 26 focused withdrawal checks. Runtime concurrency and database-function permission verification remain blocked on a disposable schema-matched PostgreSQL environment.

## Local quality-check follow-up

- `next lint`: PASS with pre-existing warnings; no lint error blocked the checkout.
- Playwright smoke tests: BLOCKED before navigation because this execution environment lacks Playwright's pinned Chromium binary. Two bounded install attempts did not complete or add a local executable.
- Production build: compilation reached success, then the environment ended the process before completion and did not leave a `BUILD_ID`. This is not recorded as a passing build.

No configuration, security control, or financial path was weakened to work around these environment limitations.

## Readiness continuation

### Playwright and build

- The repository-local Playwright Chromium bundle is usable when `PLAYWRIGHT_BROWSERS_PATH=0` is set.
- The default runner's port-3000 failure was caused by the restricted execution environment denying local port binding. The suite passed when the app was started on loopback port 3100 with placeholder Supabase settings and Playwright was pointed at that server.
- Browser smoke and accessibility: PASS 3/3.
- Production build: PASS, exit code 0. It compiled, type-checked, generated 34 static pages, and completed trace collection.

### Isolated database validation

- BLOCKED: this workstation has no Supabase CLI, Docker, PostgreSQL server/client, or initialized schema-matched disposable Supabase project.
- The financial integration guard correctly refused to run without `PAXONES_TEST_SUPABASE_URL`, `PAXONES_TEST_SUPABASE_SERVICE_ROLE_KEY`, and `PAXONES_TEST_DB_ALLOW_MUTATIONS=1`; production credentials were not used.
- Required before mutation tests: a disposable Supabase/PostgreSQL instance loaded with this migration history, a test-only service-role key, and the explicit mutation flag. Only then may concurrent withdrawal, RPC/RLS, ledger, refund, escrow, and recovery tests run.

### Initial migration-history finding (superseded by the final source recovery below)

- FAIL: `tests/trade-escrow-ledger-reconciliation-contract.test.mjs` references five missing migration files, including `20261129150000_add_trade_escrow_ledger_reconciliation.sql`.
- No repository migration defines `public.reconcile_trade_escrow_ledger(uuid)`. The expected read-only escrow-ledger reconciliation RPC is therefore absent from this checkout's migration history. The test was left failing rather than rewritten to conceal the missing accounting control.
- Related local checks: ledger reconciliation fail-closed PASS 1/1; withdrawal reconciliation candidates PASS 2/2; double-count reconciliation PASS 2/2; TypeScript typecheck PASS; lint PASS with existing warnings.

Custodial-wallet production readiness remains unapproved.


## Escrow reconciliation source recovery â€” 2026-12-01

A read-only inspection of Supabase project `paxonesflow` corrected the earlier finding:

- The live database contains `public.reconcile_trade_escrow_ledger(uuid)`.
- Supabase migration history records version `20261129100016`, name `add_trade_escrow_ledger_reconciliation`.
- The live function is owned by `postgres`, is `SECURITY DEFINER`, has an empty `search_path`, and its ACL grants execution to `service_role` and `postgres` only. `PUBLIC`, `anon`, and `authenticated` do not have execute access.
- The function is read-only and checks trade identity/amount, unique escrow lock evidence, paired release evidence, cancellation/expiry refund evidence, open-dispute evidence, and mutually exclusive terminal states.

The local checkout was missing the source file despite the migration being applied remotely. Restored a local migration source file at:

`supabase/migrations/20261129100016_add_trade_escrow_ledger_reconciliation.sql`

Its function body was reconstructed from the live read-only `pg_get_functiondef` result and its owner/ACL from `pg_proc`. This is a source-restoration change only; it was NOT applied to production. The contract test's reconciliation migration reference was corrected from the incorrect version `20261129150000` to the actual applied version `20261129100016`.

### Historical source files absent (not a blocker for the updated contract test)

The historical SQL source files for versions `20261129094805`, `20261129094926`, `20261129095136`, `20261129095143`, `20261129095438`, `20261129095510`, and `20261129095604` are absent from this checkout. The focused contract test no longer depends on those absent files; it validates the escrow ledger audit patch blocks in the applied Step 50 migration. No replacement historical migration bodies were fabricated.

The production function's existence and ACL are verified read-only, but no destructive integration, concurrency, or ledger mutation tests were run. A disposable schema-matched database is still required. Custodial wallet production readiness remains unapproved.



### Reconciliation scope limitation

The restored `reconcile_trade_escrow_ledger(uuid)` checks the canonical trade row against the expected escrow lock/release/refund ledger identities and dispute/terminal state. It does not independently aggregate all trades against each user's live `wallet_assets.in_escrow` balance, nor does it prove on-chain custody solvency. It must be treated as a per-trade ledger-evidence check, not a complete custodial reserve or wallet-balance reconciliation. Those aggregate controls still require isolated runtime tests and independent reconciliation evidence.


### Final source-contract correction

- Restored the applied migration source for version `20261129100016` from the live read-only function definition and verified the live owner/ACL separately. This is a repository source recovery, not a production DDL operation.
- The escrow contract test now checks the actual Step 50 migration sections that patch the canonical initiate, release, cancel and expiry functions with their ledger idempotency keys. It no longer depends on historical SQL files that are absent from this checkout.
- Escrow reconciliation contract: PASS 4/4 after this correction.
- The missing historical migration source files remain absent from the checkout, but no longer cause this contract test to fail. The applied migration history and live routine were confirmed from Supabase.
- This does not resolve the separate blocked disposable-database concurrency/permissions/accounting tests. No real funds or production wallet rows were mutated.
