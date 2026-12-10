# WAYONES fingerprint-bound wallet provisioning correction

Date: 2026-12-11
Scope: local-only implementation and verification; no production migration or wallet provisioning executed.

## Changes prepared

- Added standard 4-byte BIP-32 account-node fingerprint derivation for EVM, BTC, TRON, and LTC account-level public keys.
- The provisioning engine now supplies the four fingerprints to the fingerprint-aware `provision_user_wallets_atomic` RPC.
- Added independent default-off control `WAYONES_ENABLE_DEPOSIT_ADDRESS_PROVISIONING`. The shared provisioning engine checks it before acquiring a database client; the deposit-address, signup-provisioning, and internal/queue provisioning routes return HTTP 423 while disabled, before database or queue work.
- Added a forward migration that derives a new 10-argument RPC definition from the reviewed live six-argument definition, persists the chain-specific fingerprints in `deposit_addresses`, validates fingerprint identity on idempotent retries, and creates only zero-balance `wallet_assets` rows with conflict-do-nothing semantics.
- The old six-argument RPC is revoked from `service_role`; only the fingerprint-aware overload is intended for application calls.
- Updated custody readiness so `wallet_assets` and chain wallet rows are authoritative. `user_wallets` remains diagnostic compatibility metadata, not a readiness blocker.

## Live-schema patch rehearsal

Read-only retrieval of the current production RPC definition was used to verify every exact patch anchor after CRLF normalization:

- RPC signature anchor: 1
- Address-validation anchor: 1
- Canonical deposit-address SELECT lists: 4
- Fingerprint identity comparisons: 1 each for BTC, ETH, USDT/TRON, LTC
- Deposit-address INSERT column lists: 4
- Deposit-address INSERT value anchors: 1 each for BTC, ETH, USDT/TRON, LTC
- Wallet-asset insertion anchor: 1
- Existing readiness blocker condition: 1

No SQL was applied to production. The four legacy orphaned address rows were not changed or reused.

## Verification

- Focused regression tests: 13/13 passed.
- TypeScript typecheck: passed.
- Next.js production build: passed; all 33 static pages generated.
- Build emitted existing repository-wide ESLint warnings; no build or type errors.
- `git diff --check`: passed.

## Not performed

- No Supabase migration application.
- No wallet, wallet-asset, or deposit-address rows inserted or activated.
- No hot-wallet configuration rows created.
- No worker enablement, cron dispatch, signing, sweep, withdrawal, or broadcast.
- No commit, push, Render deployment, or Antigravity task.

The provisioning flag must remain absent/false until the separate production provisioning approval and database migration review are complete.

## Disposable PostgreSQL migration rehearsal

- Created a fresh PostgreSQL 17.12 cluster under the Windows temporary directory, bound only to `127.0.0.1:55439`; did not connect to or alter the pre-existing PostgreSQL service.
- Seeded the rehearsal database with the exact reviewed production six-argument RPC snapshot, minimal role fixtures (`anon`, `authenticated`, `service_role`), and a minimal readiness-function fixture containing the reviewed condition anchor.
- Executed the complete candidate migration with `ON_ERROR_STOP=1`: transaction committed successfully.
- Catalog assertions passed: new overload has 10 arguments, owner `postgres`, SECURITY DEFINER, empty search path, service_role EXECUTE granted, anon/authenticated denied; legacy overload service_role EXECUTE denied and postgres retained.
- Readiness fixture condition changed to require wallet rows and `wallet_assets`, without requiring `user_wallets`.
- A call with a malformed account fingerprint was rejected by the new fingerprint-format guard before any table access.
- Rehearsal cluster was stopped cleanly and its temporary directory removed.

Limit: this validates migration execution, catalog/ACL behavior, readiness-anchor rewrite, and early fingerprint rejection against a disposable fixture. It does not validate a successful end-to-end wallet provisioning transaction against a complete production schema, nor does it prove production migration application. Production and staging remain untouched.

- Final focused regression rerun: migration contract 4/4 passed; provisioning gate 4/4 passed via Node/tsx; xpub derivation 5/5 passed. Bun's direct runner does not honor the test's Node module shim and reported a server-only resolution error, so the gate suite was rerun under its intended Node/tsx runtime and passed.
- git diff --check passed (Git emitted only existing LF-to-CRLF working-copy notices).
