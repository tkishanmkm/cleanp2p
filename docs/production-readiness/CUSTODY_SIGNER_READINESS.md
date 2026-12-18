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
