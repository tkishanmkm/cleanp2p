# WAYONES production flow, UI and screening audit

Audit date: 2026-12-15
Repository: `tkishanmkm/cleanp2p`
Release branch: `wayones/production-hardening-20261215`
Audited commit before this documentation update: `d6486edcdf3a8179a459636df7647967be4bf1c9`

## Executive disposition

The reviewed source tree builds and the local UI, chain-validation, worker-contract, escrow, ad and trade test suites pass. No confirmed source-code defect was isolated in the tested cases during this pass. This is a software release candidate, **not an approval to accept or move customer funds**. The production custody readiness check remains blocked. On-chain wallet/transaction sanctions-risk screening is not implemented in the active runtime, the Didit KYC+AML workflow remains unpublished and unconfigured, and database-backed financial end-to-end tests have not been run against a schema-matched disposable database.

No production service environment variables or secret values were read or changed. No customer wallet, balance, deposit, withdrawal, sweep, broadcast or trade transaction was created. No worker or financial Cron job was invoked. No production financial release switch was enabled, no PR merge/deployment occurred, and no live-funds test was attempted.

## Validation results

| Area | Result | Scope / boundary |
|---|---:|---|
| Playwright UI E2E | 15 passed, 0 failed | Local browser suite with mocked Supabase/API responses; public pages, login/signup, protected customer views, wallet, ads/trades, settings, access controls, accessibility and responsive breakpoints. Not live DB or settlement E2E. |
| Focused financial `.mjs` regression | 509 passed, 0 failed, 16 skipped | 135 selected files covering deposit lifecycle, sweep, gas, broadcast, withdrawal/refund, UTXO/TRON/EVM verification, escrow and marketplace/trade contracts. Unit/source contracts, not live database execution. |
| Bun TypeScript regression | 291 passed, 0 failed | 102 targeted suites; one DB-guarded suite and two special-runner suites excluded and separately handled. Temporary local `server-only` test marker was removed after the run. |
| HD wallet derivation | 3 passed, 0 failed | Node/tsx runner; positive child indexes, unique chain addresses and reserved-index rejection. |
| Dedicated EVM/TRON signer binding | 2 passed, 0 failed | Bun runner; dedicated key/address match, mismatches, prohibited legacy fallback and TRON testnet RPC rejection. |
| Vault key/address attestation helper | 3 passed, 0 failed | Isolated Deno harness; generated EVM, TRON, BTC and LTC positive bindings, a Litecoin mismatch, missing-secret fail-closed behavior and result redaction. Not a live Vault or HSM ceremony. |
| TypeScript typecheck | PASS | `bun run typecheck`. |
| Worker bundle | PASS | `bun run build:worker`, 470.7 KB. |
| Production application build | PASS | `bun run build`, all 33 pages generated. Existing non-blocking ESLint warnings remain (object-injection heuristic warnings, unsafe-regex heuristics, hook dependency warnings and image optimization warnings). |
| Dependency audit | PASS for production dependencies | `npm audit --omit=dev --audit-level=high` previously returned zero production dependency vulnerabilities. Five moderate findings remain in a development-only ESLint dependency chain; forced remediation would be a breaking lint-toolchain upgrade and was not applied. |

The complete `bun run test:all` remains blocked by the repository's test database guard. It requires a separate disposable schema-matched database, dedicated non-production service-role credentials and explicit `PAXONES_TEST_DB_ALLOW_MUTATIONS=1`; the helper rejects production. The available staging database has only five migrations and is not schema-equivalent, so it was not used. No guard was bypassed.

## Live read-only HTTP smoke

The production service `https://wayones.onrender.com` returned:

- `/`, `/login`, `/signup`, `/terms`, `/privacy`, `/policy`: HTTP 200.
- `/api/health`, `/api/ready`: HTTP 200.
- `GET /api/workers/confirmations`: HTTP 405, as this handler is POST-only.
- `GET /api/workers/withdrawal-worker`: HTTP 401, as worker authentication is required.

Only safe GET requests were made. This does not test authenticated financial mutations, HMAC worker dispatch, chain-provider connectivity, customer deposits or payouts.

## Flow-by-flow findings

### Deposits and confirmations

The audited code path registers scanner observations as pending and does not trust scanner-supplied confirmation counts as credit authority. Credit is gated by independent chain receipt/output evidence, network-specific finality thresholds, transaction-output identity, an expiring owner lease and the fenced atomic credit contract. Ownership reconciliation rejects cross-owner address conflicts. BTC/LTC output indexes and TRON event indexes are validated rather than guessed. Relevant unit/source-contract suites passed.

Production readiness is still blocked: there are no canonical provisioned wallets or wallet assets, no active owned deposit-address records and the deposit-confirmation Cron dispatch is inactive. Four old address records are orphaned/inactive and must not be reactivated. Do not create placeholder records or directly credit balances to make readiness appear green.

### Identity AML, sanctions and blockchain screening

The Didit decision contract requires successful identity verification, liveness, face match, AML and IP-analysis results bound to the expected session, user, application, workflow and environment. The candidate Didit KYC+AML v1 workflow is still a draft and the existing published workflow lacks liveness and AML. The candidate configuration has unresolved coverage/feature gaps and manual Travel Rule/self-hosted-wallet checks. The provider balance is zero and application URLs/webhook signing setup are not complete.

**A separate on-chain wallet and transaction risk/sanctions screening provider is not integrated in the active runtime.** No active TRM Labs, Chainalysis, Elliptic or equivalent address/transaction screening adapter and enforced pre-credit/pre-withdrawal decision path was found in the reviewed runtime. Person-level AML from an identity provider is not a substitute for screening source and destination addresses, transaction exposure and post-transaction risk. This is a code/integration release blocker, not an environment-variable-only task. A selected provider, authenticated adapter, fail-closed policy, audit evidence and enforcement before deposit credit and withdrawal approval/broadcast are required before funds are enabled.

The new Didit webhook destination remains deliberately disabled pending the owner-only signing secret configuration and signed delivery validation. `WAYONES_DISABLE_DIDIT_KYC=true` must remain until the legal/jurisdiction scope, application URLs, correct region-scoped workflow, balance, webhook and end-to-end callback are resolved.

### Sweep, gas and broadcast

Source contracts cover sweep-finality/approval gates, gas funding idempotency and nonce handling, measured gas expense accounting, durable signed transaction bytes, row-scoped worker leases and recovery from ambiguous broadcast outcomes. The withdrawal/broadcast regression verifies serialized intent, exact transaction identity and persisted receipt proofs. These tests passed as local contract/unit tests; no production sweep, signer call, fee quote or network broadcast was triggered.

Production sweeper/withdrawal jobs remain gated by separate enable and approval controls. Secret/key-name presence does not establish signer correctness, available funds, chain connectivity or key non-exportability.

### Withdrawals, refunds and UTXO

The reviewed contracts require explicit feature and approval gates, eligible active accounts, Tier-2 KYC, network/amount precision, destination binding, a destination/amount-bound fee quote, row-scoped worker leases, durable signed bytes and exact receipt/settlement evidence. Refund logic binds to reserved liability and persisted failed-receipt or pre-broadcast evidence; ambiguous broadcasts preserve reservations rather than guessing. BTC/LTC signed transaction validation checks raw transaction bytes, exact inputs/outputs/change, fee and Merkle/header proof. EVM and TRON receipt verifiers enforce exact chain, sender/recipient, token contract, amount, event index and block identity. Relevant tests passed.

Production withdrawals remain disabled by the existing platform controls and global kill switch. The BTC/LTC UTXO withdrawal interlock is also disabled. No payout or refund was performed.

### Locks, escrow, trades and ads

The local contracts and browser suite cover participant identity and account-state constraints, active ad limits, stored fiat min/max boundaries, payment method allowlists, market-reference validation, atomic trade creation, buyer/seller payment boundaries, seller release, cancellation/expiry separation, fee posting and admin/support-admin dispute boundaries. Ad edits/status/delete paths validate input, pair canonical database transitions and avoid optimistically hiding a failed mutation. UI routes rendered in the mocked browser test.

These results are not a substitute for concurrency/replay, lock-release, dispute/ledger atomicity and RLS tests against the full production schema in a disposable database. No real trade, lock or escrow release was created.

## Production blockers and required release evidence

1. Complete custody architecture and key ceremony: independently verify xpub fingerprints/derivation paths/address vectors; bind each hot wallet's key to its expected address; use an HSM/KMS/MPC boundary with non-exportability, dual control, recovery, rotation/revocation and audit evidence. Vault secret names alone are insufficient. Provision canonical wallets and addresses only through the audited workflow after validation.
2. Implement and enforce on-chain address/transaction sanctions-risk screening for deposit credit and withdrawals, with a chosen provider, failure policy and retained decision evidence.
3. Complete the Didit application onboarding, actual jurisdiction scope, region-appropriate KYC+AML workflow, provider funding, webhook secret configuration and signed delivery test. Keep KYC disabled until then.
4. Run all DB-mutating finance suites against a separate schema-matched disposable Supabase database with dedicated test credentials, plus isolated EVM/TRON/BTC/LTC testnet fixtures. Do not use production or the current incomplete staging project.
5. Verify live chain provider health, independent provider consistency, fee quote freshness, nonce recovery, worker HMAC/replay behavior and measured fee/gas accounting in the isolated environment.
6. Reconcile the outstanding source-only historical migrations manually; never replay the 290 source-only migration versions in bulk.
7. Obtain a fresh service-only `get_wallet_custody_runtime_readiness()` result of `ready`, review the complete controlled launch checklist, and get independent release approval before any financial feature flags or Cron schedules are activated.

## Production controls retained

At the audited production snapshot, `platform_settings.withdrawals_enabled=false`, `global_kill_switch_active=true`, `utxo_withdrawals_enabled=false` and `system_settings.prevent_withdrawals=true`; the separate emergency-mode field is false. The deposit-confirmation schedule remains inactive. Sweeper and withdrawal schedules, where configured, still require their independent enable and approval gates. Do not turn on any deposit-credit, sweep-broadcast, withdrawal-broadcast or settlement approval flags to suppress readiness warnings.

## Release conclusion

The source build and tested UI/contract paths are green on the isolated release branch. No new source defect was confirmed by the checks in this audit. However, **WAYONES is not yet cleared for commercial customer-funds launch** because on-chain risk screening is missing, custody and live wallet readiness are incomplete, Didit onboarding is unfinished, and schema-matched database/chain financial E2E evidence is outstanding. Keep the release PR draft and unmerged; Render auto-deploys from `main`. The owner-side environment configuration is the final step only after the non-configuration blockers and independent test evidence above are completed.
