# WAYONES — Custody, HD Derivation & Key Security Audit

**Audit Date:** 2026-12-16  
**Supported Assets & Networks (6 Scope):** `BTC` (Native SegWit BIP84), `LTC` (Native SegWit BIP84), `ETH`, `USDT_ERC20` (Ethereum), `USDT_BEP20` (BSC), `USDT_TRC20` (TRON).

---

## 1. Current Custody Architecture Inventory (`src/lib/security/custody-vault.ts`, `src/lib/hd-derivation-engine.ts`)

- **Deposit Address Provisioning:** Server uses public-only account-level xpub keys (`DEPOSIT_BTC_XPUB`, `DEPOSIT_LTC_XPUB`, `DEPOSIT_ETH_XPUB`, `DEPOSIT_TRX_XPUB`) cleanly separated from private keys (`tests/wallet-xpub-runtime-readiness.test.ts` PASS). Reserve index `0` is forbidden (`index >= 1`), ownership binds strictly to `(user_id, wallet_index)` (`resolveDepositAddressOwner`), and per-asset/network address derivation matches known-index regression tests (`tests/hd-wallet-derivation-audit.test.ts` PASS).
- **Private Hot Wallet & Vault Integration:** `custody-vault.ts` loads `DEPOSIT_HD_MNEMONIC` and hot-wallet credentials from Supabase Vault via `internal.custody_vault` / Vault secrets and enforces signer-to-hot-wallet address binding (`hot_wallet_key_address_attestation` inside `wallet-cron-runner` Edge Function run `#4233` passed for `BTC/EVM/LTC/TRON`).
- **Live Production Inventory (`eaiwgfxoiwxepinvcykg`, read-only verified):**
  - `wallets = 0`, `wallet_assets = 0`, `user_deposit_addresses = 0`, `hot_wallet_config = 0`.
  - `deposit_addresses = 4` legacy rows (all belonging to nonexistent `user_id = 8925fed8-c8bf-44a3-97fa-bd806aade05a`, `derivation_index = 327`, `xpub_fingerprint = null`, `status = 'orphaned'`, `is_active = false`, `0` ledger/deposit records). Filtered in `src/lib/wallet/deposit-address-owner*.ts` (`wallet-address-owner-resolution.test.ts` PASS) and quarantined via forward-only migration `20261216101000_archive_legacy_orphaned_deposit_addresses.sql` (PG17 rehearsed).
  - Cron jobs `17` (`deposit-sweeper`), `18` (`withdrawal-worker`), `19` (`deposit-confirmation`) are all `active = false`.

---

## 2. Non-Negotiable Custody Gap Analysis

| Control Requirement | Current State in WAYONES | Status |
|---|---|---|
| **Separation of app authorization vs signing authorization** | `nonExportableSigner: false` in `src/lib/security/production-funds-readiness.ts`; added remote HSM/KMS gateway abstraction (`src/lib/custody/non-exportable-signer.ts` with SHA-256 `SigningIntentContract` + pre-signing policy checks, `custody-signer-kyt-tron-quorum.test.ts` **4/4 PASS**) | **CODE CONTRACT READY / VENDOR BLOCKER (Gate 3)** |
| **Non-exportable signer (HSM / KMS / MPC)** | External KMS/HSM/MPC gateway endpoint (`CUSTODY_SIGNER_ENDPOINT`, `CUSTODY_SIGNER_HMAC_SECRET`, `CUSTODY_SIGNER_KEY_ID`) not yet provisioned for EVM, TRON, BTC, LTC | **BLOCKER (Gate 3)** |
| **Independent pre-signing transaction intent verification** | Software verification checks exist (`verifyBitcoinLikeSignedIntent`, `verifyTronSignedWithdrawalPayload`, `verifyEvmWithdrawalEvidence`, `verifySigningIntentPolicy`) and persist signed hex prior to broadcast | **IMPLEMENTED IN SOFTWARE; NEEDS HARDWARE POLICY BOUNDARY** |
| **Multi-provider RPC quorum & finality** | `wallet_cron_runs #4233`: EVM, BSC, BTC, LTC achieve `provider_quorum`; added `probeAndVerifyTronQuorum` in `src/lib/blockchain/tron.ts` (`TRON_SECONDARY_RPC_URL` quorum check, `custody-signer-kyt-tron-quorum.test.ts` PASS) | **TRON 2ND ENDPOINT PENDING DEPLOY** |
| **On-chain KYT / sanctions screening** | Added fail-closed KYT policy/HTTP adapter (`src/lib/compliance/onchain-kyt-screening.ts`, `custody-signer-kyt-tron-quorum.test.ts` PASS); `onchainScreening` remains `false` until real vendor credentials (`KYT_*`) are configured | **BLOCKER (Gate 3 / 4 / 6 / 7)** |
| **No private keys in Git / browser / ordinary app logs** | Confirmed clean (`custody-vault.ts`, `Paxones.env` isolated); 2FA keys isolated from Supabase keys | **PASS** |

---

## 3. Required Custody Architecture Before Mainnet Funds Enablement

1. **Replace Vault Exportable Private Keys with Non-Exportable Signers:**
   - EVM (`ETH`, `USDT_ERC20`, `USDT_BEP20`) & TRON (`USDT_TRC20`): AWS KMS / GCP Cloud KMS ECC `secp256k1` signing keys or dedicated MPC/HSM signer where raw private key bytes never enter Next.js / Edge Worker RAM.
   - `BTC` / `LTC` UTXO: Threshold MPC / hardware signer validating PSBT outputs (destination allowlist, change address derived at verified internal script, max fee cap) before signing.
2. **Independent Tx Policy Engine:** Verify destination address, token contract (`ERC20`/`BEP20`/`TRC20`), chain ID, nonce/UTXO inputs, amount `<= max_single_withdrawal_usd`, and dual/2FA approval record inside the isolated signing boundary (mitigating Bybit/WazirX blind-signing risk).
3. **Emergency Freeze vs Compromise Recovery:**
   - Freeze triggers (`global_kill_switch_active`, `withdrawals_enabled=false`, `utxo_withdrawals_enabled=false`) halt dispatch immediately without moving keys.
   - Establish documented key rotation & sweep-to-new-quorum procedures prior to funding any hot wallet.
4. **Legacy 4 Orphan Addresses Policy:** Archive metadata in an immutable `legacy_quarantined_addresses` ledger and configure watch-only late-deposit sweep/refund triage rather than deleting rows.
5. **TRON Multi-Provider Quorum:** Add an independent secondary TRON FullNode/Solidity provider so TRON does not rely on a single TronGrid endpoint.


---

## 4. Phase III Chain-Specific Signing & KMS Compatibility Additions
- Added canonical secp256k1 low-S / `LITECOIN_MAINNET_PARAMS` / policy bounds (`DUAL_ADMIN_APPROVAL_REQUIRED` above `$2,000`, `approve` calldata block) and signed-envelope re-parse in `src/lib/custody/non-exportable-signer.ts`.
- Added TRON protobuf `raw_data_hex` SHA-256 65-byte `r||s||v` signing & recovery (`src/lib/blockchain/tron-protobuf-signer.ts`), BTC/LTC BIP174 PSBT & EVM EIP-1559 rehearsal harness (`src/lib/blockchain/chain-signing-rehearsal.ts`), `sweeperWorker.ts` PSBT input/signature checks, and genesis-block quorum probing in `src/lib/blockchain/tron.ts`.
- Detailed provider compatibility & zero-secret ceremony plans: [WAYONES-CUSTODY-SIGNER-PROVIDER-COMPATIBILITY.md](file:///c:/Users/theki/wayones-release-audit-20261215/docs/audits/WAYONES-CUSTODY-SIGNER-PROVIDER-COMPATIBILITY.md), [WAYONES-CUSTODY-KEY-CEREMONY.md](file:///c:/Users/theki/wayones-release-audit-20261215/docs/production/WAYONES-CUSTODY-KEY-CEREMONY.md).