# WAYONES — Custodial Wallet, Signer, & Legacy Key Readiness (Phase 3 & 6)

**Status:** **CODE-READY / EXTERNALLY BLOCKED ON NON-EXPORTABLE SIGNER PROVISIONING**

---

## 1. Non-Exportable Signer Boundary Integration

- **Core Contract:** `src/lib/custody/non-exportable-signer.ts`
  - Canonical digest `computeCanonicalSigningIntentDigest` (`wayones-signing-intent-v2`) binding `operationId`, `operationType` (`WITHDRAWAL | SWEEP | GAS_FUNDING | RESOURCE_DELEGATION | RESOURCE_UNDELEGATION`), `asset`, `networkCode`, `chainId`, `tokenContract`, addresses, base-unit amounts, `maxFeeBaseUnits`, `nonceOrUtxoDigest`, `approvalDigest`, `expiresAtIso`, and `policyContext` (`kytDecision`, `kytScreeningId`, dual-admin 2FA approvals above threshold, EVM `calldataHex`, UTXO inputs/outputs, TRON protobuf `raw_data_hex`, sweep `derivationIndex`/`derivationPath`).
  - Anti-blind-signing validation (`verifySigningIntentPolicy`) rejects native ERC20 calldata, unapproved selectors (only `transfer(address,uint256)` allowed on USDT contracts), non-canonical contracts/chain IDs, expired intents, and missing KYT approvals.
  - Signed envelope reconstruction (`verifyReconstructedSignedEnvelope`) verifies EIP-155 + BIP-62 low-S secp256k1 scalars on EVM, PSBT input/output/change/fee + witness low-S on BTC/LTC, and SHA-256 protobuf + low-S `r||s||v` signer recovery on TRON.
  - `RemoteKmsSignerAdapter` authenticates outbound gateway requests via HMAC-SHA256 over `timestamp.requestId.intentDigest.bodyJson` with HTTPS enforcement (`CUSTODY_SIGNER_ENDPOINT`, `CUSTODY_SIGNER_HMAC_SECRET`, `CUSTODY_SIGNER_KEY_ID`) and `X-Wayones-Signer-Request-Id` replay headers.

- **Worker Entrypoint Integration Verified:**
  - `src/jobs/withdrawalWorker.ts` (`processWithdrawalQueue` / `processWithdrawalQueueWithSigner`): covers **TRC20**, **BTC**, **LTC**, **ERC20/BEP20 native ETH & USDT** withdrawals.
  - `src/jobs/sweeperWorker.ts`: covers **EVM gas funding** (`fundGasForAddress`), **TRON gas funding** (`fundTronGasForAddress`), **TRON energy delegation/undelegation** (`delegateEnergyFromPool`, `undelegateEnergyToPool`), **TRC20 sweep** (`sweepTronDepositAddress`), **BTC sweep** (`sweepBtcDepositAddress`), **LTC sweep** (`sweepLtcDepositAddress`), **EVM native/USDT sweep** (`sweepUserDepositAddress`), `reconcileAmbiguousSweep`, and `runAutomatedSweeperJob`.
  - Automated proof in `tests/worker-non-exportable-signer-boundary.test.ts` confirms EVERY entrypoint fails closed (`CUSTODY_SIGNER_NOT_PROVISIONED` or `WITHDRAWAL_WORKER_NOT_APPROVED`) in `NODE_ENV=production` without querying Supabase Vault private keys/mnemonics, and signs EVM/BTC intents via an injected `NonExportableSignerProvider` with zero private-key Vault reads while rejecting tampered envelopes.

---

## 2. Legacy Private-Key & Mnemonic Variable Inventory (Names Only)

Inspected across `src/` (zero secret values read or logged):

| Env Var / Vault Name | Current Usage & Production Posture | Migration / Decommission Plan |
|---|---|---|
| `DEPOSIT_HD_MNEMONIC` (`wayones_deposit_hd_mnemonic`) | Dev/test child sweep fallback (`NODE_ENV !== 'production' && !CUSTODY_SIGNER_ENDPOINT`). Hard-blocked in `production` by `assertProductionRemoteSignerRequired` (`custody-vault.ts`) and `assertNonExportableSignerAvailable`. Deposit *address derivation* uses public account xpubs (`EVM_XPUB`, `BTC_XPUB`, `TRON_XPUB`, `LTC_XPUB`), not the mnemonic. | Do NOT remove until any legacy addresses are confirmed empty (`deposit_addresses` currently has 4 inactive orphaned rows and 0 customer balances) and child keys live inside the hardware HSM/KMS derived from the root seed during key ceremony. |
| `EVM_HOT_WALLET_PRIVATE_KEY` (`wayones_evm_hot_wallet_private_key`) | Non-production dev/test EVM withdrawal & gas funding only; blocked in production. Public `EVM_HOT_WALLET_ADDRESS` remains used as source address identity. | Generate non-exportable HSM/KMS ECDSA key, rotate hot wallet address if switching keys, verify zero pending sweep/withdrawal nonces, then retire env/Vault key. |
| `TRON_HOT_WALLET_PRIVATE_KEY` (`wayones_tron_hot_wallet_private_key`) | Non-production dev/test TRON withdrawal, gas, & energy delegation only; blocked in production. | Provision non-exportable TRON secp256k1 key in HSM/KMS, verify resource delegations settled, then retire. |
| `BTC_HOT_WALLET_PRIVATE_KEY` (`wayones_btc_hot_wallet_private_key`) | Non-production dev/test BTC UTXO withdrawal only; blocked in production. | Provision non-exportable BTC P2WPKH key in HSM/KMS, transfer hot wallet UTXOs cleanly, then retire. |
| `LTC_HOT_WALLET_PRIVATE_KEY` (`wayones_ltc_hot_wallet_private_key`) | Non-production dev/test LTC withdrawal only; blocked in production (`LTC` additionally disabled by KYT gate). | Keep LTC disabled until commercial KYT + HSM key coverage exist. |

---

## 3. Source Gate & Remaining Blockers
- `PRODUCTION_FUNDS_CAPABILITIES.nonExportableSigner` in `src/lib/security/production-funds-readiness.ts` **remains `false`**.
- **Blocked until:** real HSM/KMS/MPC gateway vendor contract, TLS/mTLS + HMAC credential provisioning, formal key ceremony + rotation/recovery drill (`docs/production/WAYONES-CUSTODY-KEY-CEREMONY.md`), and funded test-chain rehearsal against the real signer gateway.

---

## 4. Stage 2 Addendum — Envelope KMS Boundary & Post-Quantum Consensus Scope (2026-12-18)

- **Envelope Key-Encryption Layer (`src/lib/crypto/envelope-encryption.ts`):** Establishes `EnvelopeKeyProvider` separating per-record AES-256-GCM DEKs from master KEKs with AAD domain separation, zero-downtime key-version rotation (`kid`), `*_PREVIOUS` compatibility in 2FA/B2 encryption helpers, and a fail-closed `UnconfiguredExternalKmsEnvelopeProvider` placeholder pending vendor HSM/KMS integration (`CUSTODY_KMS_KEK_ID`).
- **Post-Quantum Off-Chain Attestation & Backup Architecture (`src/lib/crypto/post-quantum.ts`):** Verified against active Node `v24.20.0` (OpenSSL `3.5.7`) for hybrid `ML-KEM-768 + X25519` key establishment, `ML-DSA-65` (FIPS 204), and `SLH-DSA-SHA2-128s` (FIPS 205) off-chain signatures; explicitly blocked on experimental financial live paths (`isExperimentalLiveFinancialPqBlocked() === true`) and runtime-gated against Bun `1.4.4` (which lacks native `crypto.encapsulate`/`decapsulate` and `slh-dsa-sha2-128s`).
- **Non-Quantum-Proof Disclosure:** WAYONES does **not** claim end-to-end quantum safety for L1 blockchain broadcasts. Upstream Bitcoin, Litecoin, Ethereum, BNB Smart Chain, and TRON consensus mechanisms validate classical `secp256k1` signatures outside application control.

---

## 5. Stage 5 Addendum — Open-Source Threshold MPC Design & Local Proof-of-Concept (2026-12-18)

- **Design Document:** [CUSTODY_OPEN_SOURCE_MPC_DESIGN.md](file:///C:/Users/theki/wayones-release-audit-20261215/docs/production-readiness/CUSTODY_OPEN_SOURCE_MPC_DESIGN.md)
- **FOSS Compatibility Findings:** OpenBao standard `transit` omits native `secp256k1` wallet signing (`P-256`/`P-384`/`P-521`/`Ed25519` only); SoftHSM2 is a software PKCS#11 emulator only; ZetaChain `tss-lib` (MIT) supports `t`-of-`n` `secp256k1` ECDSA but relies on a Go multi-peer service wrapper and derives from a 2019 Binance `tss-lib` security audit.
- **Local Proof-of-Concept (`src/lib/custody/threshold-mpc-poc.ts` + `tests/custody-threshold-mpc-poc.test.ts`):** Implements no-dealer Feldman VSS DKG, X25519+HKDF-SHA256+AES-256-GCM peer transport with intent AAD binding, 2-of-3 Paillier homomorphic `MtA` `secp256k1` signing across `ETH`, `BSC`, `BTC`, and `TRON`, zero-sum proactive share resharing, replay rejection, and a hard production gate (`CUSTODY_MPC_POC_FORBIDDEN_IN_PRODUCTION`).
- **Final Attestation Status:** **`NON-EXPORTABLE SIGNER NOT PRODUCTION ATTESTED`**. `PRODUCTION_FUNDS_CAPABILITIES.nonExportableSigner` remains **`false`**.

---

## 6. Stage 6 Addendum — Full Chain Signing Hardening, Isolated Gateway Verifier & Dynamic Replacement Resharing (2026-12-18)

- **Detailed Stage 6 Architecture Report:** [STAGE6_CUSTODY_SIGNER_FINAL.md](file:///C:/Users/theki/wayones-release-audit-20261215/docs/production-readiness/STAGE6_CUSTODY_SIGNER_FINAL.md)
- **Live FOSS Evaluation Update:** Benchmarked `0xCarbon/DKLs23` (`v0.6.2`), `bnb-chain/tss-lib` (`v3.0.0`), `SafeMPC/tss-lib`, `openbao/openbao` (`v2.7.4`), `softhsm/SoftHSMv2` (`2.7.0`), and native `BTC` PSBT/P2WSH + `EVM` Safe + `TRON` TIP-16 multisig models.
- **Canonical Intent, PSBT & Worker Fixes:** Upgraded `non-exportable-signer.ts` with BIP-174 PSBT prevout/`SIGHASH_ALL`/BIP-32 verification (`validateBip174PsbtAgainstIntent`), 15-minute KYT freshness enforcement, EVM `gasParameters`/`txNonce`, TRON expiry/TAPOS/multisig weight tallying, and fixed `withdrawalWorker.ts` remote UTXO `script_hex` + worker KYT re-screening + PSBT binding.
- **Gateway & DB Intent Binding:** Added `src/lib/custody/mpc-signer-service.ts` (`CustodySignerGatewayService` HMAC/replay/policy verifier), encrypted share sealing & dynamic participant replacement reshare (`replaceAndReshareParticipantPoc`) in `threshold-mpc-poc.ts`, and `public.custody_signer_operations` with RLS + fresh-KYT/LTC-block trigger in `20261218130000_kyt_evidence_audit_and_signer_intent_binding.sql`.
- **Verdict Unchanged:** **`NON-EXPORTABLE SIGNER NOT PRODUCTION ATTESTED`** (`nonExportableSigner = false`).
