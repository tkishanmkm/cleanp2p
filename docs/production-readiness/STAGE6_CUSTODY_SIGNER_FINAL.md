# WAYONES — Stage 6 Production Custody Signer & Non-Exportable Key Architecture

**Date:** 2026-12-18  
**Repository:** `tkishanmkm/cleanp2p` (`wayones/production-hardening-20261215`)  
**Attestation Verdict:** **`NON-EXPORTABLE SIGNER NOT PRODUCTION ATTESTED`**  
**Source Release Flag:** `PRODUCTION_FUNDS_CAPABILITIES.nonExportableSigner = false`  
**Litecoin Status:** **`DISABLED`** (`LTC_CUSTODY_SIGNING_DISABLED` / KYT unsupported)

---

## 1. Repository-Wide Signing & Key-Access Audit Matrix

Every codebase location that derives addresses, resolves keys, constructs transactions, or signs custody operations was audited (`src/lib/custody/`, `src/jobs/`, `src/lib/blockchain/`, `src/lib/security/`):

| Operation | Chains Covered | Current Production Signer Path | Key / Secret Access Guard | Intent & Envelope Validation | Production Safe Today? |
|---|---|---|---|---|---|
| **Withdrawals** (`src/jobs/withdrawalWorker.ts`) | `BTC`, `ERC20` (`ETH`/`USDT`), `BEP20` (`BNB`/`USDT`), `TRC20` (`USDT`), `LTC` | `resolveNonExportableSigner()` -> `RemoteKmsSignerAdapter` in `production` | `assertNonExportableSignerAvailable()` + `assertLegacyExportableSigningDisabled()` + `custody-vault.ts` prod block | Canonical digest (`wayones-signing-intent-v2` + `-ext-v1`), fresh `APPROVED` KYT + worker re-screen, EVM `gasParameters`+`txNonce`, real UTXO `script_hex` + BIP-174 PSBT (`BTC`), TRON `raw_data_hex` + `tronMetadata` | **Code fail-closed / Externally Blocked** (`nonExportableSigner = false`, external HSM/MPC cluster absent) |
| **Deposit Sweeps** (`src/jobs/sweeperWorker.ts`) | `BTC`, `ERC20` (`ETH`/`USDT`), `BEP20` (`BNB`/`USDT`), `TRC20` (`USDT`), `LTC` | `resolveNonExportableSigner()` -> `RemoteKmsSignerAdapter` (`signSweeperIntent`) | Same as above; derivation uses public xpub outside signing; sweep mnemonic hard-blocked in `production` | Pre-sweep KYT re-screen + `resolveSweepKytScreeningId()` freshness (`<= 15m`), `verifySigningIntentPolicy`, `verifyReconstructedSignedEnvelope`, EVM nonce equality check | **Code fail-closed / Externally Blocked** |
| **Gas Funding** (`src/jobs/sweeperWorker.ts`) | `ERC20`, `BEP20`, `TRC20` | `resolveNonExportableSigner()` -> `RemoteKmsSignerAdapter` | Same as above | Solvency & daily cap checks, fee ceilings, KYT ID binding, durable signed payload before broadcast | **Code fail-closed / Externally Blocked** |
| **TRON Resource Ops** (`src/jobs/sweeperWorker.ts`) | `TRC20` (`DelegateResourceContract` / `UnDelegateResourceContract`) | `resolveNonExportableSigner()` -> `RemoteKmsSignerAdapter` | Same as above | Contract type allowlist, protobuf SHA-256 verification, signer recovery | **Code fail-closed / Externally Blocked** |
| **Legacy Signing Helpers** (`providers.ts`, `tron.ts`, `utxo-withdrawal.ts`, `hd-derivation-engine.ts`) | `ETH`, `BSC`, `TRC20`, `BTC`, `LTC` | Explicitly blocked in `production` via `assertLegacyExportableSigningDisabled()` | `custody-vault.ts` rejects `wayones_deposit_hd_mnemonic` and all `*_hot_wallet_private_key` Vault reads when `NODE_ENV === 'production'` | Local dev/test only (`tests/legacy-exportable-signing-disabled.test.ts` verified) | **Blocked in production (safe)** |
| **Address Provisioning** (`hd-derivation-engine.ts`, `/api/wallets/*`) | `BTC`, `ERC20`, `BEP20`, `TRC20`, `LTC` | Public account xpubs only (no private keys read); provisioning default-disabled (`423` / gate) | Read-only public derivation verified in `tests/custody-vault-integration.test.ts` & `tests/deposit-address-provisioning-gate.test.ts` | Duplicate-owner & fingerprint DB guards | **Public xpub only; disabled by gate** |
| **Recovery / Rebroadcast** (`withdrawalWorker.ts`, `sweeperWorker.ts`) | All active chains | Rebroadcasts exact persisted `signed_tx` / `raw_signed_tx` bytes from durable tables | Never allocates a fresh nonce or invokes signer on ambiguous broadcast | Exact SHA-256 payload integrity re-check before rebroadcast | **Code-safe** |

### Confirmed Worker Defect Found & Fixed in Stage 6
- `src/jobs/withdrawalWorker.ts` previously passed `script_hex: ''` in its remote UTXO signing branch, causing `verifyBitcoinLikeSignedIntent` to fail with `UTXO_MANIFEST_OUTPUT_INVALID`. It now computes authentic output scripts (`bitcoin.address.toOutputScript`), attaches prevout `scriptPubKeyHex`, builds and validates a BIP-174 PSBT (`buildUnsignedBitcoinPsbtForIntent`) for `BTC`, and enforces 15-minute KYT freshness with automatic fail-closed worker re-screening (`resolveApprovedWithdrawalKytId`), EVM `gasParameters`/`txNonce`, and TRON `tronMetadata`.

---

## 2. Live Open-Source Custody Research Evaluation (Verified 2026-12-18)

Evaluated directly against live upstream repositories, release tags, source structure, dependencies, licenses, and audit history:

| Project / Mechanism | License | Latest Verified Release / Commit (2026-12-18) | Curve & Chain Support | Cryptographic / Audit Findings | Stage 6 Decision |
|---|---|---|---|---|---|
| **`0xCarbon/DKLs23`** | Dual `Apache-2.0` / `MIT` | `v0.6.2` (`dev` commit `b2b1cc517f6b19acb6a3ff509098bf71d7c53ee7`, 2026-12-10; Rust MSRV `1.88.0`) | `secp256k1` (`BTC`, `ETH`/`BSC`, `TRON` examples), 3-round OT-based DKLs23 | Avoids Paillier trapdoors (`subtle` constant-time, `zeroize`, active `SECURITY.md`), **no published third-party implementation audit for `v0.6.2`** | **Strongest long-term FOSS MPC math candidate** once externally audited |
| **`bnb-chain/tss-lib`** | `MIT` | `v3.0.0` (commit `f204718ae5950ac8bf9e1a8c1a5a3f0261121bf6`, 2026-09-23; Go) | `secp256k1` GG18/GG20 + ECDSA/EdDSA | 2019 Kudelski audit is historical; pre-v2 releases affected by BitForge/TSSHOCK & timing issues (`CVE-2023-26556`); `v2`/`v3` added `modproof`/`facproof` & breaking reshare | **Viable core Go engine**, requires hardened `>= v3.0.0`, mTLS transport & fresh multi-party deployment audit |
| **`SafeMPC/tss-lib`** | `MIT` | Commit `9ee4e89ee94ca67d64b94806203e70fc5d1d11b2` (2026-01-03; 2 stars, 0 tags) | Minimal maintenance | No independent audit, minimal community adoption | **Rejected** |
| **`openbao/openbao`** | `MPL-2.0` | `v2.7.4` (commit `b50e8b418b897581105bb42db67176a40f42234d`, 2026-12-17) | Transit supports NIST curves & Ed25519; **lacks native upstream `secp256k1` crypto signing** | Audited general secret engine, not a raw Bitcoin/EVM/TRON tx signer | **Approved ONLY for KEK / encrypted share wrapping, NOT raw transaction signing** |
| **`softhsm/SoftHSMv2`** | `2-Clause BSD` | `2.7.0` (commit `ad79831aee06c4c6bde13c3f14d9cc6c4913281f`, 2026-12-09) | Software PKCS#11 | Explicit software HSM emulator (no hardware tamper boundary) | **CI / Simulation only; never production custody** |
| **Native Chain Multisig** | Standard BIP-174 / Solidity / TIP-16 | Current specs (`BTC` P2WSH, `EVM` Safe, `TRON` Account Permission) | Chain-native multi-party rules | `BTC` PSBT + P2WSH needs zero contracts & matches single-sig fee efficiency; `Safe{Core}` adds calldata/deployment complexity for disposable deposit sweeps; `TRON` TIP-16 natively supports threshold key weight (`weight` tallying & `permissionId`) | **Recommended hybrid: BTC P2WSH/PSBT + TRON TIP-16 multisig complement Threshold ECDSA (`secp256k1`)** |

---

## 3. Canonical Signing Intent & Chain Validation Completed

Updated files:
- `src/lib/custody/non-exportable-signer.ts`:
  - `SigningIntentContract` now carries `requestId`, `idempotencyKey`, `keyId`, `tokenDecimals`, and `txNonce`, hashed cleanly with deterministic `wayones-signing-intent-v2` + `wayones-signing-intent-ext-v1` extension when present.
  - `CustodySigningPolicyContext` enforces `kytOutcome === 'APPROVED'`, `kytEvaluatedAtIso` freshness (`<= 15 minutes` default, `SIGNING_KYT_EVIDENCE_STALE`), EVM `gasParameters` (`type`, `gasLimit`, `maxFeePerGas`, `maxPriorityFeePerGas`, `gasPrice`), BIP-174 PSBT (`validateBip174PsbtAgainstIntent` verifying `psbtDigest`, prevouts, `SIGHASH_ALL`, BIP-32 path/pubkey, outputs, change ownership, max fee), and TRON `tronMetadata` (`expirationMs`, `refBlockBytes`, `refBlockHash`, `feeLimitSun`, `permissionId`, `requiredSignatureWeight`, `signerPermissions`).
  - `verifyReconstructedSignedEnvelope` validates reconstructed EVM nonces/gas scalars/chainID/calldata/low-S, UTXO/PSBT witnesses/low-S/`SIGHASH_ALL`, and TRON protobuf SHA-256 + multi-sig signature weight accumulation + duplicate/unknown signer rejection.
  - `RemoteKmsSignerAdapter` enforces local replay (`seenOperationKeys`), idempotency cache (`seenIdempotencyKeys`), `X-Wayones-Signer-Idempotency-Key`, injectable `fetchImpl`, HTTPS enforcement, HMAC-SHA256 headers, and source release gate failure.
- `src/lib/custody/threshold-mpc-poc.ts` (strictly non-production simulation):
  - Added AES-256-GCM encrypted at-rest share sealing (`sealPeerShareAtRest` / `openPeerShareFromStorage`) with AAD binding & `CUSTODY_MPC_SHARE_CORRUPTED` tamper rejection, secret zeroization (`zeroizePeerShare`), transport message size bounds (`131,072` bytes), transport replay detection, peer revocation (`revokePeer`), dynamic quorum replacement resharing without a trusted dealer (`replaceAndReshareParticipantPoc`), fault-injection abort/timeout/malicious-commitment controls, full BIP-174 PSBT signing, and EVM nonce/gas parameter honoring.
  - Explicitly guarded with `NODE_ENV === 'production'` & `MPC_POC_ATTESTATION_STATUS = 'NON-EXPORTABLE SIGNER NOT PRODUCTION ATTESTED'`.
- `src/lib/custody/mpc-signer-service.ts`:
  - Isolated reference HTTP gateway + policy cosigner (`CustodySignerGatewayService`) verifying HMAC-SHA256 signatures (`timingSafeEqual`), 60-second clock-drift tolerance, request-ID replay protection, idempotency conflict (`409`), key-ID allowlist (`403`), canonical policy verification (`422`), post-sign envelope verification, and non-secret `CustodySignerAuditEvent` logging (blocking PoC signers in `NODE_ENV=production` with HTTP `503`).
- `supabase/migrations/20261218130000_kyt_evidence_audit_and_signer_intent_binding.sql`:
  - Added `public.custody_signer_operations` with RLS + `FORCE ROW LEVEL SECURITY` (`anon`/`authenticated` zero privileges) and `guard_custody_signer_operation_requires_fresh_approved_kyt()` trigger blocking `LTC`, expired intents, stale (`> 15m`) or non-`APPROVED` KYT rows, and mismatched destination addresses at the database layer.

---

## 4. Target Production Protocol & Required Owner/External Prerequisites

Required production environment configuration (Render/Enclave/Signer — **names only**):
- `CUSTODY_SIGNER_ENDPOINT` (`https://` internal mTLS/VPC endpoint)
- `CUSTODY_SIGNER_HMAC_SECRET` (>= 32-byte shared secret rotated with HSM gateway)
- `CUSTODY_SIGNER_KEY_ID` (non-exportable master/cluster key ID)
- `CUSTODY_KMS_KEK_ID` (external KMS KEK identifier for DEK/share sealing)
- `PRODUCTION_FUNDS_CAPABILITIES.nonExportableSigner = true` (source gate — **must remain `false` until below prerequisites finish**)

**Remaining External Prerequisites (Why Signer Remains Not Production Attested Today):**
1. Provision 3 genuinely independent hardware/cloud-isolated signing peers (`2-of-3` or audited commercial HSM/MPC vendor) outside the web/worker dyno; Render Free tier (512 MiB, ephemeral filesystem, sleeps) is unsuitable for distributed MPC peers.
2. Provision real hardware KMS/OpenBao Transit KEK sealing per peer share across independent failure domains + mTLS identity certificates.
3. Conduct a formal documented multi-custodian key ceremony (creating production cluster shares without loading legacy `wayones_deposit_hd_mnemonic` or legacy Vault private keys), backup & recovery drill, peer loss & replacement reshare rehearsal, and funded testnet transaction verification.
4. Inventory all derived addresses and confirm zero orphaned balances on historical Vault keys before retiring legacy Vault secret names (`VAULT_AND_RENDER_ENV_INVENTORY.md`).
5. Obtain an independent third-party cryptographic and infrastructure security audit of the deployed external signer service before opening `PRODUCTION_FUNDS_CAPABILITIES.nonExportableSigner`.
