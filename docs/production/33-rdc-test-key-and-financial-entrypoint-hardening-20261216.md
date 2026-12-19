# WAYONES RDC test-key verification and financial-entrypoint hardening — 16 December 2026

Repository: tkishanmkm/cleanp2p
Release branch: wayones/production-hardening-20261215

## Test-only cryptographic verification on the Windows workstation

A new, random BIP39 test mnemonic with 256 bits of entropy (24 words) was generated in process memory only. No production mnemonic was read or reused. No test mnemonic or private-key material was written to disk, printed to console, uploaded, or placed in Supabase/Render.

For child indices 1, 7, 316, and 317, the harness:
- Derived BTC, LTC, EVM (ETH/ERC20/BEP20), and TRON (TRC20) deposit addresses.
- Compared all 24 derived addresses to independently generated account-xpub-only results.
- Checked four distinct account xpub fingerprints.
- Performed 16 child-key signing and public-key/signature recovery checks for EVM, TRON, BTC, and LTC.
- Wiped the temporary seed/root nodes and private-key buffers where supported by the libraries.

Result: 24 address derivations passed, 24 independent xpub matches passed, 16 signing/recovery checks passed. Zero network broadcasts; zero test funds sent; zero key material persisted. This is a local cryptographic/derivation test, not a live chain testnet transaction or production key ceremony.

The separate Deno hot-wallet-key-attestation suite ran on the workstation with isolated Deno package resolution and minimal filesystem/environment permissions: 3/3 passed. It tests EVM/TRON/BTC/LTC key-to-address binding, mismatched key rejection, and missing-secret fail-closed behavior without returning the actual secrets.

## Additional local regression results

The following suites ran locally against isolated fixtures, source contracts or mocked APIs; none read production balances or perform real customer-fund transactions:
- Auth hardening source guards: passed.
- Didit application/configuration/decision tests: 22 passed.
- Didit signed webhook/security/persistence tests: 15 passed; provider/database integration limitations remain and were not represented as a live end-to-end pass.
- Deposit confirmation/Cron safety: 22 passed.
- Deposit ingress, pending registration, chain-integrity and finality tests: 17 passed.
- Withdrawal worker approval, atomic reservation contracts, broadcast recovery and dispatch safety: 19 passed.
- Hot-wallet chain configuration/custody-only contracts: 16 passed.
- HD derivation, hot-wallet signer binding, withdrawal validation and idempotency TypeScript suites: 23 passed.
- P2P expiry/legacy financial entrypoint contracts: 6 passed.
- Shared worker-config tests: 9 passed.

Some TypeScript tests import Next.js server-only, which is not installed as an npm package in this project. Those tests were run with a temporary no-op server-only test shim under node_modules; the shim was removed after the run and no tracked dependency or package lock was changed. The Deno test was run with Deno's independent npm resolution because this workstation's node_modules tree resolves a different noble-hashes package export; no repo dependency was modified to mask that issue.

## Legacy financial-entrypoint hardening

The follow-up audit identified several old entrypoints which did not share the newer daemon's source-controlled release gate:

1. The legacy cron/expire-trades route directly called the P2P expiry RPC after worker authentication. It now requires the approved p2pExpiry feature before creating a privileged client or invoking the RPC.
2. The p2pExpiryWorker now independently checks the same feature before obtaining its privileged Supabase client. Escrow-return/expiry work is treated as a funds-moving operation.
3. worker-config now requires both explicit P2P expiry/settlement flags and the production funds-release capability, so production environment flags cannot override the source-controlled signer/screening hold.
4. The direct workers/deposit-sweep route now returns 423 unless the shared deposit-sweeper feature flag passes, before importing or invoking the sweeper.
5. The cron/withdrawals/dispatch and workers/withdrawals routes now return 423 when the shared withdrawal release flag is closed. The canonical worker independently checks this before queue claims.
6. The deprecated jobs/scheduler.ts is now a deliberate no-op: it registers no timers and imports no financial workers. src/worker.ts remains the only supported daemon.

Regression coverage: p2p-expiry-and-legacy-financial-entrypoint-gates.test.mjs checks authorization/gate/database order and confirms the retired scheduler has no timers. worker-config regression proves P2P expiry remains disabled in production even with both previous operational flags set.

## Render production configuration

The existing Render service controls were saved as explicit fail-closed values using the Render configuration API with no deploy triggered:

- ENABLE_WITHDRAWALS=false
- ENABLE_UTXO_WITHDRAWALS=false
- RUN_STANDALONE_WORKER=false
- PUBLIC_XPUB_DERIVATION_ENABLED=false
- WAYONES_ENABLE_DEPOSIT_ADDRESS_PROVISIONING=false
- WAYONES_DISABLE_DIDIT_KYC=true
- Deposit ingestion, confirmations, credit approval, sweeper, sweep broadcast, withdrawal, withdrawal broadcast/settlement, P2P expiry, P2P settlement approval, and hot-wallet monitor enable flags set to false.

The key-name-only environment inventory was re-read after the update. The service still points to main and its last live deployment remains commit 445458fd1e053df2b6eb1213ad93d636576ac539. The new environment values take effect on the next deployment; no deployment was triggered by this update.

No secret values were read. Existing xpubs, wallet private-key variable names and the deposit mnemonic variable were not read, changed, rotated or copied. Render-managed environment variables are not a non-exportable key custody system.

## Remaining external launch blockers

- A non-exportable remote signer or qualified custody/HSM/KMS/MPC service with EVM/TRON/BTC/LTC and HD sweep lifecycle integration. AWS CLI/credentials were not present on the workstation; no AWS account, key, KMS or HSM resource was created.
- A supported on-chain sanctions/address/transaction-exposure screening provider with a live account, API integration, failure/timeout handling, and enforced decisions before deposits are credited or withdrawals broadcast.
- Didit live onboarding remains dependent on registered app URLs, legally approved scope/regions, workflow publication, account funding, signed webhook configuration and production delivery proof. KYC remains disabled.
- Production still lacks public.asset_networks; wallet/address readiness and exact network minimums/fee parameters remain unverified.
- Production database-backed concurrency/replay/settlement tests require a schema-matched disposable database and isolated chain-testnet fixtures. Production has no Supabase development branches, and the local workstation has no Supabase CLI, Docker or psql; no billable database branch was created.
- Supabase leaked-password protection is a Pro+ Auth feature; the project is still on Free. Additional MFA factors must be configured in Auth with a supported factor/provider; no paid upgrade or SMS provider was configured.
- Commercial custodial operation still requires paid hosting/database capacity, backups/PITR, monitoring, on-call/incident and key recovery/rotation operations.

## Release disposition

This work hardens the code and closes legacy bypass paths. It does not establish production signer custody, on-chain screening, live Didit verification, a complete production wallet registry/network config, schema-faithful financial settlement tests, or paid commercial operations. Keep all customer-fund movement disabled. This branch must remain a draft release PR and must not be merged or deployed as a funds-enabled production release until those independent requirements are met.


## Final release-branch verification after the last entrypoint pass

- Consolidated bun run test:production-hardening: **42/42 passed** (19 custody/worker TypeScript checks, 11 AML/confirmation contracts, 3 shared funds-release contracts, and 9 financial-entrypoint source contracts).
- Latest bun run typecheck: passed.
- Latest bun run build:worker: passed (472.5 KB).
- Latest bun run build: passed; Next.js generated all 33 static pages. Existing advisory lint warnings remain; they are not build failures.
- Latest Playwright E2E after the legacy route/scheduler hardening: 15/15 passed in 3.3 minutes on a local mocked app/Supabase test server. The local server logs expected fail-closed warnings for missing privileged Supabase test configuration and unreachable platform-control state; these were not live production calls or settlement tests.
- Localization/layout validation: 62/62 passed.

The final route audit additionally gated the one-item withdrawal-worker route, the combined blockchain-sync route, and both internal/cron deposit-ingestion entrypoints. The combined blockchain-sync endpoint requires both explicit deposit-ingestion and withdrawal capabilities before invoking either. Internal chain-ingest remains pending-registration-only and never credits balances; its route now respects the explicit ingestion feature flag.
