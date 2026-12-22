# WAYONES — Stage 7 Custody Signer & Key Architecture Final Report

**Date:** 2026-12-18
**Attestation Verdict:** **`NON-EXPORTABLE SIGNER NOT PRODUCTION ATTESTED`** (`Gate A: BLOCKED`)
**Source Release Flag:** `PRODUCTION_FUNDS_CAPABILITIES.nonExportableSigner = false`
**Litecoin Status:** **`DISABLED`** (`LTC_CUSTODY_SIGNING_DISABLED`; unsupported by commercial KYT)
**Verified Candidate Code Commit:** `7cfead2f1f64c167edd2650cf3f928f9b8454251`

---

## 1. Full Production & Legacy Signing Path Verification

Re-verification across [non-exportable-signer.ts](file:///C:/Users/theki/wayones-release-audit-20261215/src/lib/custody/non-exportable-signer.ts), [mpc-signer-service.ts](file:///C:/Users/theki/wayones-release-audit-20261215/src/lib/custody/mpc-signer-service.ts), [threshold-mpc-poc.ts](file:///C:/Users/theki/wayones-release-audit-20261215/src/lib/custody/threshold-mpc-poc.ts), [withdrawalWorker.ts](file:///C:/Users/theki/wayones-release-audit-20261215/src/jobs/withdrawalWorker.ts), [sweeperWorker.ts](file:///C:/Users/theki/wayones-release-audit-20261215/src/jobs/sweeperWorker.ts), [withdrawalService.ts](file:///C:/Users/theki/wayones-release-audit-20261215/src/lib/services/withdrawalService.ts), [custody-vault.ts](file:///C:/Users/theki/wayones-release-audit-20261215/src/lib/security/custody-vault.ts), [providers.ts](file:///C:/Users/theki/wayones-release-audit-20261215/src/lib/blockchain/providers.ts), [tron.ts](file:///C:/Users/theki/wayones-release-audit-20261215/src/lib/blockchain/tron.ts), and [utxo-withdrawal.ts](file:///C:/Users/theki/wayones-release-audit-20261215/src/lib/blockchain/utxo-withdrawal.ts) confirms:

- **Production Fails Closed with Zero Exportable Fallbacks:**
  - `assertNonExportableSignerAvailable()` rejects unconfigured production signers and keeps `PRODUCTION_FUNDS_CAPABILITIES.nonExportableSigner === false`.
  - `assertLegacyExportableSigningDisabled()` and `custody-vault.ts` block loading `wayones_deposit_hd_mnemonic` and all `*_hot_wallet_private_key` entries from Vault or environment variables whenever `NODE_ENV === 'production'`.
  - `LocalThresholdMpcPocSignerAdapter` (`src/lib/custody/threshold-mpc-poc.ts`) throws `CUSTODY_MPC_POC_FORBIDDEN_IN_PRODUCTION` in production and is permanently disallowed as a production signer.
- **Stage 7 Worker Custody Reliability Additions (`7cfead2f`):**
  - **Problem Found:** `sweepTronDepositAddress`, `sweepBtcDepositAddress`, `sweepLtcDepositAddress`, and `sweepUserDepositAddress` in `src/jobs/sweeperWorker.ts` stopped leases manually before early returns, risking orphaned interval heartbeats or un-destroyed `ethers.JsonRpcProvider` handles on transient throws; `claim_next_deposit_sweep` rows lacking `deposit_address` remained in `CLAIMED` until lease timeout. `depositIngestion.ts` unconditionally ran `scanLtcDeposits` when legacy LTC rows appeared.
  - **Exact Fix:** Wrapped all 4 sweep entrypoints and 4 EVM recovery provider blocks in deterministic `finally { stopHeartbeat(); ... provider.destroy(); }` cleanup, transitioned malformed missing-address sweep claims explicitly to `FAILED`, and gated `scanLtcDeposits` behind `WAYONES_ENABLE_LTC_CUSTODY === 'true'`.
  - **Remaining Limitation:** Live signing, key shares, hardware HSM/KMS backing, and remote peer isolation do not exist externally yet.

---

## 2. Open-Source Architecture Selection & Security Evaluation

Stage 6's live upstream repository evaluations remain accurate in Stage 7 (`STAGE6_CUSTODY_SIGNER_FINAL.md`, `CUSTODY_OPEN_SOURCE_MPC_DESIGN.md`):

| Option | License / Maintainer | Security & Audit Reality | Final Selection Role |
|---|---|---|---|
| **Commercial HSM / KMS / MPC Vendor** (e.g., AWS KMS + Nitro Enclave / GCP Cloud HSM / Fireblocks / Turnkey) | Commercial / Cloud IAM | Hardware FIPS 140-3 Level 3 / TEE attestation + commercial SLA | **Recommended fastest commercial path** when budget is authorized. |
| **`0xCarbon/DKLs23` (`v0.6.2`, Rust)** | Apache-2.0 / MIT | Constant-time OT-based 3-round DKLs23 (`secp256k1`, no Paillier trapdoors); **no published third-party implementation audit on `v0.6.2`** | Strongest self-hosted TSS candidate **only after** external implementation audit + mTLS control plane. |
| **`bnb-chain/tss-lib` (`>= v3.0.0`, Go)** | MIT | Supports GG18/GG20 DKG/sign/reshare; **2019 Kudelski audit predates `v2`/`v3` fixes** | Viable Go TSS math engine only inside isolated 3-host cluster after modern audit. |
| **Native Multi-Sig (`BTC` BIP-174 P2WSH + `TRON` TIP-16 Permission Weights)** | Protocol-native | Validated directly on-chain (`BTC` input scripts/witnesses; `TRON` `permissionId` + weight accumulation) | Recommended defense-in-depth alongside hardware/MPC keys per chain. |
| **`openbao/openbao` (`v2.7.4`)** | MPL-2.0 | Transit lacks upstream `secp256k1` crypto tx signing | **Approved ONLY as KEK / share-wrapping engine**, never raw L1 signer. |
| **`softhsm/SoftHSMv2` (`2.7.0`) & `threshold-mpc-poc.ts`** | BSD-2-Clause / Internal PoC | Software filesystem emulator / single-process PoC | **Strict CI/local test use only; permanently blocked in production.** |

---

## 3. Canonical Signing Intent & Chain Policy Enforcement

Every production signer call passes immutable `SigningIntentContract` + `CustodySigningPolicyContext` verified by `verifySigningIntentPolicy` and `verifyReconstructedSignedEnvelope`, plus database trigger `guard_custody_signer_operation_requires_fresh_approved_kyt()` (`20261218130000_kyt_evidence_audit_and_signer_intent_binding.sql`):

- **Bitcoin (`BTC`):** BIP-174 PSBT parsing & digest verification (`psbtDigest`), prevout `scriptPubKeyHex` binding, UTXO double-spend/reservation uniqueness (`utxo_reservations`), `SIGHASH_ALL`, change-address ownership, fee & dust bounds, BIP-62 low-`S`.
- **Ethereum (`ERC20` chain `1`) & BSC (`BEP20` chain `56`):** Strict chain ID, explicit `txNonce` matching DB allocator, `maxFeePerGas` / `maxPriorityFeePerGas` / `gasLimit` ceilings, canonical USDT contract allowlist, decoded `transfer(address,uint256)` calldata equality against `destinationAddress` & `amountBaseUnits`, EIP-155 & EIP-2 low-`S` check.
- **TRON (`TRC20`):** Expiration (`expirationMs`), TAPOS `refBlockBytes`/`refBlockHash`, `feeLimitSun`, permission ID & threshold signature weights, duplicate/unknown signer rejection, protobuf SHA-256 verification.

---

## 4. Target Production Protocol, Secrets (Names Only) & Key Ceremony Requirements

- **Required Signer Configuration (Names Only):** `CUSTODY_SIGNER_ENDPOINT` (`https://` private/mTLS URL), `CUSTODY_SIGNER_HMAC_SECRET`, `CUSTODY_SIGNER_KEY_ID`, `CUSTODY_KMS_KEK_ID`, and code gate `PRODUCTION_FUNDS_CAPABILITIES.nonExportableSigner` (`false`).
- **Pre-Launch Mandatory Ceremony & Recovery Prerequisites:**
  1. Provision 3 genuinely independent hardware/cloud-isolated `2-of-3` signing hosts outside the web/worker dyno (`mTLS` mutual auth + hardware KMS KEK per share).
  2. Run formal multi-custodian DKG key ceremony generating clean production keys without loading `wayones_deposit_hd_mnemonic` or legacy Vault private keys.
  3. Execute & archive signed recovery drills: 1-of-3 peer loss -> threshold sign; quorum reshare/peer replacement; KMS KEK rotation; key revocation; funded testnet tx rehearsal across `BTC`, `ETH/ERC20`, `BSC/BEP20`, and `TRON/TRC20`.
  4. Inventory all historical derived deposit addresses and prove zero balances/delegations before archiving legacy Vault keys (`VAULT_AND_RENDER_ENV_INVENTORY.md`).
  5. Obtain an independent third-party cryptographic & custody infrastructure audit before toggling `nonExportableSigner = true`.

---

## 5. Tests Executed (Simulated Local Tests vs Live Custody)

- `tests/custody-stage6-adversarial.test.ts` (3/3 test blocks covering 30 adversarial tampering, PSBT, EVM, TRON, HMAC, replay & quorum scenarios): **PASS** (`mocked in-process gateway`).
- `tests/custody-threshold-mpc-poc.test.ts` (4/4), `tests/custody-signer-kyt-tron-quorum.test.ts`, `tests/custody-chain-signing-psbt-evm-tron.test.ts`, `tests/custody-attack-and-kyt-rehearsal.test.ts`: **PASS** (`test-only ephemeral keys`).
- `tests/worker-non-exportable-signer-boundary.test.ts` (4/4), `tests/legacy-exportable-signing-disabled.test.ts` (2/2), `tests/custody-vault-integration.test.ts`, `tests/production-funds-readiness.test.mjs` (3/3): **PASS**.
- `tests/rehearsal-stage6-custody-kyt-audit.pg17.mjs` & `tests/rehearsal-stage7-backup-restore-and-ledger.pg17.mjs`: **PASS** (`local PostgreSQL 17`).

**Important Disclosure:** All passing tests above exercise mocked signers, local single-host test keys, and local PostgreSQL 17. Live multi-host custody signing remains **`NON-EXPORTABLE SIGNER NOT PRODUCTION ATTESTED`**.


## Stage 8 Addendum — Remote Signer Preflight Revalidation (2026-12-21)

- The remote signer client now validates HTTPS-only endpoint configuration, rejects URL credentials/fragments, rejects malformed or control-character key identifiers, and requires at least 32 bytes of HMAC secret before worker preflight can proceed to nonce/UTXO reservation. The signing adapter repeats these checks immediately before signing.
- Regression tests cover insecure/malformed endpoints, weak HMAC configuration, valid non-production transport configuration, and the immutable production release gate.
- The source-controlled `nonExportableSigner` capability remains false. No production remote signer endpoint, application HMAC credential or signer key ID is provisioned in the current service inventory. No independently attested HSM/MPC service, production key ceremony, peer-loss/recovery drill or external cryptographic assurance has been demonstrated.
- `CUSTODY_KMS_KEK_ID` is not consumed by the WayOnes application adapter. The selected remote signer service must hold and enforce its KMS KEK configuration inside its own protected service boundary; the app must not be made responsible for direct KMS key management unless a reviewed gateway contract explicitly requires it.
- Free-tier application hosting cannot establish the independent hardware-backed key custody, durable multi-host quorum and recovery guarantees required for production signing. Keep the release gate false and all customer-fund movement disabled.
