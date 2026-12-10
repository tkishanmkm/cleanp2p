# CleanP2P / WAYONES — Secure Supabase Vault Custody Runtime Integration Report

- **Date**: 2026-12-10
- **Repository**: `tkishanmkm/cleanp2p` (`C:\Users\theki\cleanp2p-step133-current-main-20261209`)
- **Target Production Project**: `eaiwgfxoiwxepinvcykg` (Vault accessor migration applied; permissions verified; no secret values retrieved and no financial switches modified)
- **Financial Safety Posture**: Deposits, withdrawals, sweeps, signing, broadcasting, and financial cron dispatch remain **DISABLED / DEFAULT-OFF**.

---

## 1. Files Created and Modified in This Task

### Database Migration & Rehearsal
- [20261210171249_wallet_custody_vault_secret_access.sql](file:///C:/Users/theki/cleanp2p-step133-current-main-20261209/supabase/migrations/20261210171249_wallet_custody_vault_secret_access.sql): Creates `public.get_wallet_custody_vault_secret(TEXT)` (`postgres`-owned, `SECURITY DEFINER`, `SET search_path = ''`), restricted exclusively to `service_role` (`REVOKE ALL ... FROM PUBLIC, anon, authenticated; GRANT EXECUTE ... TO service_role`), enforcing an explicit 10-secret allowlist and duplicate-row rejection.
- [rehearse-custody-vault-migration.mjs](file:///C:/Users/theki/cleanp2p-step133-current-main-20261209/scripts/rehearse-custody-vault-migration.mjs): Local disposable PostgreSQL 17 SQL rehearsal testing missing-vault negative preflight, `postgres`/`SECURITY DEFINER`/empty-`search_path`/ACL metadata, authorized `service_role` reads, allowlist rejection, `anon`/`authenticated` `42501` denial, and duplicate-entry rejection.
- [package.json](file:///C:/Users/theki/cleanp2p-step133-current-main-20261209/package.json): Added `test:custody-vault-pg-rehearsal`.

### Server-Only Vault Runtime & Call-Chain Integration
- [custody-vault.ts](file:///C:/Users/theki/cleanp2p-step133-current-main-20261209/src/lib/security/custody-vault.ts): Server-only (`import 'server-only'`) Vault accessor implementing `CUSTODY_VAULT_SECRET_NAMES`, pre-RPC allowlist validation, non-caching per-operation secret loading, strict `NODE_ENV === 'production'` fail-closed behavior (zero env fallback in production), canonical dev/offline test-env fallback only when Supabase service config is absent in non-production, independent EVM/TRON/BTC/LTC mainnet address-to-key cryptographic verification, BIP-39 mnemonic normalization/validation, and TRON API key CR/LF validation (falling back on `PGRST202` solely for `wayones_tron_api_key` to already-deployed `get_wallet_tron_provider_api_key`).
- [mnemonic-validation.ts](file:///C:/Users/theki/cleanp2p-step133-current-main-20261209/src/lib/crypto/mnemonic-validation.ts): Refactored `requireDepositMnemonic()` to `async` backed by `getDepositHdMnemonic()`.
- [hd-derivation-engine.ts](file:///C:/Users/theki/cleanp2p-step133-current-main-20261209/src/lib/hd-derivation-engine.ts): Removed module-level `cachedMasterHDKey` retention, refactored `deriveAllAddresses()` to `async` backed by `getMasterHDKey()`, wiped derived master key material after child derivation, and kept `PUBLIC_XPUB_DERIVATION_ENABLED=true` isolated from private mnemonic access.
- [hdWallet.ts](file:///C:/Users/theki/cleanp2p-step133-current-main-20261209/src/lib/crypto/hdWallet.ts): Refactored `deriveUserWallets()` to `async` with `server-only`, xpub-mode guard, child index validation, `getDepositHdMnemonic()`, and BIP-39 seed zeroing.
- [providers.ts](file:///C:/Users/theki/cleanp2p-step133-current-main-20261209/src/lib/blockchain/providers.ts): Added `getEvmHotWalletProviderAndAddress()` (read-only address resolution without loading any private key) and refactored `getEvmHotWalletSigner()` to `async` backed by `getEvmHotWalletCredentials()`.
- [tron.ts](file:///C:/Users/theki/cleanp2p-step133-current-main-20261209/src/lib/blockchain/tron.ts): Removed static import-time `TRON_CONFIG.apiKey` env read; added `getConfiguredTronApiKey()` and `getConfiguredTronHotWalletAddress()`; refactored `getTronWeb()` to `async` using `getTronProviderApiKey()` (`wayones_tron_api_key`) and loading `getTronHotWalletCredentials()` only when `withSigner === true`; updated `prepareSignedTrc20Transfer`, `broadcastSignedTrc20Transfer`, and `getTronTransactionConfirmations`.
- [utxo-withdrawal.ts](file:///C:/Users/theki/cleanp2p-step133-current-main-20261209/src/lib/blockchain/utxo-withdrawal.ts): Refactored `getHotWallet`, `prepareUtxoWithdrawalPlan`, `signUtxoWithdrawalPlan`, and `getUtxoWithdrawalHotWalletAddress` to `async` backed by `getUtxoHotWalletAddress()` / `getUtxoHotWalletCredentials()`, ensuring planning and recovery address checks never load private WIFs.
- [withdrawalWorker.ts](file:///C:/Users/theki/cleanp2p-step133-current-main-20261209/src/jobs/withdrawalWorker.ts): Integrated async Vault signers/addresses and `getConfiguredTronApiKey()`; confirmation polling, broadcast recovery, and durable payload checks now load public hot-wallet addresses only (zero private keys loaded outside signing).
- [sweeperWorker.ts](file:///C:/Users/theki/cleanp2p-step133-current-main-20261209/src/jobs/sweeperWorker.ts): Removed top-level env custody constants and obsolete `HOT_WALLET_BTC_ADDRESS` / `HOT_WALLET_LTC_ADDRESS` fallbacks; integrated `getDepositHdMnemonic()`, `getEvmHotWalletAddress()`, `getEvmHotWalletCredentials()`, `getTronHotWalletAddress()`, `getTronHotWalletCredentials()`, `getUtxoHotWalletAddress()`, and `getTronProviderApiKey()` across EVM, TRON, BTC, and LTC sweep/gas-funding/finality flows.
- [depositIngestion.ts](file:///C:/Users/theki/cleanp2p-step133-current-main-20261209/src/jobs/depositIngestion.ts), [confirmationsWorker.ts](file:///C:/Users/theki/cleanp2p-step133-current-main-20261209/src/jobs/confirmationsWorker.ts), [depositIntegrityWorker.ts](file:///C:/Users/theki/cleanp2p-step133-current-main-20261209/src/jobs/depositIntegrityWorker.ts): Switched TRON scans, confirmations, and solidity quorum probes to `getConfiguredTronApiKey()` / `await getTronWeb(false)` with zero private key or mnemonic access.
- [withdrawal-fee-quote.ts](file:///C:/Users/theki/cleanp2p-step133-current-main-20261209/src/lib/withdrawal-fee-quote.ts), [reconciliation.ts](file:///C:/Users/theki/cleanp2p-step133-current-main-20261209/src/lib/security/reconciliation.ts), [reconciliationWorker.ts](file:///C:/Users/theki/cleanp2p-step133-current-main-20261209/src/jobs/reconciliationWorker.ts), [hotWalletMonitor.ts](file:///C:/Users/theki/cleanp2p-step133-current-main-20261209/src/jobs/hotWalletMonitor.ts), [route.ts](file:///C:/Users/theki/cleanp2p-step133-current-main-20261209/src/app/api/admin/metrics/route.ts): Updated fee quotes, reserve reconciliation, gas monitoring, and admin metrics to async Vault helpers without loading private keys during read-only monitoring.

### Tests
- [custody-vault-integration.test.ts](file:///C:/Users/theki/cleanp2p-step133-current-main-20261209/tests/custody-vault-integration.test.ts): Added unit, negative-security, allowlist, key-address matching, secret non-leakage, production fail-closed, xpub isolation, and worker unavailable-credential tests.
- [hot-wallet-address-binding.test.ts](file:///C:/Users/theki/cleanp2p-step133-current-main-20261209/tests/hot-wallet-address-binding.test.ts), [wallet-provisioning-security.test.ts](file:///C:/Users/theki/cleanp2p-step133-current-main-20261209/tests/wallet-provisioning-security.test.ts), [deposit-chain-integrity-worker.test.ts](file:///C:/Users/theki/cleanp2p-step133-current-main-20261209/tests/deposit-chain-integrity-worker.test.ts), [tron-integrity-provider.test.ts](file:///C:/Users/theki/cleanp2p-step133-current-main-20261209/tests/tron-integrity-provider.test.ts), [utxo-withdrawal-dispatch-contract.test.mjs](file:///C:/Users/theki/cleanp2p-step133-current-main-20261209/tests/utxo-withdrawal-dispatch-contract.test.mjs): Updated async assertions and source-contract assertions to match Vault-backed calls and public-address-only planning.

---

## 2. Verification Results (Run After Final Edit)

| Check / Command | Exit Code | Result Summary |
|---|---:|---|
| `npm run typecheck` | `0` | Clean (`0` TypeScript errors) |
| `npm run lint` | `0` | Clean (`0` ESLint errors; existing warnings only) |
| `npm run build:worker` | `0` | `dist/worker.js` bundled cleanly |
| `npm run build` | `0` | Full Next.js 87-route + Middleware production build succeeded |
| Focused custody, Vault, signer, derivation, integrity, UTXO, worker TS suite (11 files) | `0` | `53/53 PASS` (`0` fail) |
| `tests/withdrawal-fee-contract.test.ts` & `tests/wallet-xpub-runtime-readiness.test.ts` | `0` | `PASS` & `4/4 PASS` |
| Focused `.mjs` suite (`utxo-withdrawal-dispatch-contract`, `withdrawal-fee-quote-contract`, `wallet-custody-readiness-blockers`, `supabase-wallet-mainnet-provider-quorum`) | `0` | `22/22 PASS` |
| `npm run test:deposit-confirmation-safety` | `0` | `22/22 PASS` |
| `npm run test:all` (including `test:i18n` 62/62) | `0` | All included suites PASS |
| `node scripts/check-migration-versions.mjs` | `0` | `628/628` valid unique prefixes PASS |
| `npm run test:custody-vault-pg-rehearsal` | `0` | Local PG 17 rehearsal passed negative preflight, ACLs, allowlist, duplicate guard |
| `git diff --check` | `0` | No trailing whitespace/conflict markers |

---

## 3. Migration Requirements, Security Limitations, & Production Blockers

### Migration Requirements
- Applied to production `eaiwgfxoiwxepinvcykg` on 2026-12-10. Supabase migration history recorded version `20261210171249` (`wallet_custody_vault_secret_access`). Post-apply checks confirmed the function exists, is owned by `postgres`, has an empty `search_path`, and is executable only by `service_role`; no secret values were retrieved.
- Before this migration was applied, the runtime retained a `PGRST202` fallback to the existing `public.get_wallet_tron_provider_api_key()` RPC for TRON only. The new allowlisted Vault accessor is now installed and its non-empty TRON secret retrieval was verified without exposing the value; all nine custody signing/address secrets remain absent and fail-closed.

### Security Limitations & Remaining Production Blockers
1. **Nine Custody Secrets Absent in Production Vault**: Read-only `vault.secrets` inspection on `eaiwgfxoiwxepinvcykg` shows `wayones_tron_api_key` and provider URLs present, while all 9 custody signing/address secrets (`wayones_deposit_hd_mnemonic`, `wayones_*_hot_wallet_private_key`, `wayones_*_hot_wallet_address`) remain absent until provisioned via owner key ceremony.
2. **Public Xpub Ceremony & Custody Inventory**: `PUBLIC_XPUB_DERIVATION_ENABLED=true`, verified account-level public xpubs matching derived deposit records, active hot-wallet config/gas/UTXO funding, and mainnet signer ceremonies remain owner-gated prerequisites.
3. **Database & Worker Gates Intentionally Disabled**: Live deposits/confirmations/withdrawals/sweeps and financial cron schedules remain disabled until owner sign-off and disposable live-DB integration verification.
4. **JavaScript Memory Lifecycle**: Because JavaScript strings (`mnemonic`, `privateKey`, `wif`) are immutable until garbage-collected, `custody-vault.ts` avoids caching signing secrets across runs and zeros binary `Buffer`/`Uint8Array` seeds/keys immediately in `finally` blocks, but runtime isolation on dedicated single-purpose worker processes remains essential.
