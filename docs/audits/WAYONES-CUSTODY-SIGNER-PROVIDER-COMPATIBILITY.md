# WAYONES — Custody Signer Provider Compatibility Matrix

**Date:** 2026-12-16  
**Scope:** Non-exportable signing boundary design (`src/lib/custody/non-exportable-signer.ts`) evaluated against AWS KMS, Google Cloud KMS (Cloud HSM), institutional MPC/HSM gateways, and WAYONES's exact 6-asset protocol requirements.

---

## 1. Official KMS / HSM Primitive Behavior (Verified Specification Constraints)

1. **AWS KMS (`ECC_SECG_P256K1` + `ECDSA_SHA_256` with `MessageType: "DIGEST"`):**
   - Private key never leaves AWS KMS FIPS 140-3 Level 3 HSM boundary.
   - `Sign` accepts any exact **32-byte raw digest** (`MessageType: "DIGEST"`) under `ECDSA_SHA_256` (meaning EVM Keccak-256 digests, BTC/LTC BIP143 SHA-256 digests, and TRON protobuf `raw_data_hex` SHA-256 digests are all cryptographically signable).
   - **Critical Constraint:** AWS KMS returns an **ASN.1 DER-encoded ECDSA `(r, s)`** signature with **NO Ethereum/TRON recovery ID (`v`)** and **NO guaranteed low-S normalization** (`s` may exceed `SECP256K1_HALF_ORDER`).

2. **Google Cloud KMS (`EC_SIGN_SECP256K1_SHA256`):**
   - **Critical Tier Constraint:** `EC_SIGN_SECP256K1_SHA256` requires **`--protection-level=hsm` (Cloud HSM)** in GCP KMS — software-level `secp256k1` keys are not supported.
   - `AsymmetricSign` accepts a 32-byte digest (`digest.sha256`) and returns an **ASN.1 DER-encoded `(r, s)`** signature without `v` and without guaranteed low-S normalization.

3. **Institutional MPC / Dedicated Crypto HSMs (Fireblocks / Fordefi / BitGo / DFNS / Securosys):**
   - Expose policy engines natively aware of blockchain calldata, address allowlists, multi-approver quorum, and recovery-ID / BIP174 / TRON transaction formatting, eliminating manual client-side DER-to-chain reconstruction risk, at higher recurring commercial cost.

---

## 2. Client-Side Gateway Adapter Post-Processing Rules

Because general Cloud HSMs (AWS KMS / GCP Cloud HSM) return raw ASN.1 DER `(r, s)`, ANY WAYONES remote signer gateway wrapping AWS/GCP KMS MUST perform these exact deterministic post-processing steps before `verifyReconstructedSignedEnvelope`:

1. **Parse ASN.1 DER `(r, s)`:** Reject trailing bytes, negative ASN.1 integers, or zero `r`/`s`.
2. **Enforce Canonical Low-S (`isCanonicalLowSEcdsa`):** If `s > SECP256K1_HALF_ORDER`, replace `s := SECP256K1_ORDER - s` (EIP-2, BIP-62, TRON consensus requirement).
3. **Derive Recovery ID (`recoveryId` in `{0, 1}`):** Recover uncompressed secp256k1 public key from `(digest32, r, s, recid)` for `recid = 0` then `1` against the KMS `GetPublicKey` key bytes and select the exact matching `recid`. Reject if neither recovers the attested public key.
4. **Chain Serialization:**
   - **EVM (`ETH`, `USDT_ERC20`, `USDT_BEP20`):** Serialize EIP-1559 (`yParity = recid`) or EIP-155 (`v = chainId * 2 + 35 + recid`), re-parse signed hex, verify recovered signer matches `sourceHotWalletAddress` and `chainId` (`1` vs `56`).
   - **TRON (`USDT_TRC20`):** Concatenate canonical 65-byte `r(32) || s(32) || v(recid)` (or TRON `27 + recid` only where protocol expects normalized byte), verify `recoverTronAddressFromProtobufDigest` == `sourceHotWalletAddress`, and run `verifyTronSignedWithdrawalPayload`.
   - **BTC / LTC:** Populate BIP174 PSBT `partialSig` using canonical DER of low-S `(r, s)` + `SIGHASH_ALL (0x01)`, run `psbt.validateSignaturesOfAllInputs`, and finalize inside clean isolated builder.
5. **Policy Separation Mandate:** AWS IAM / GCP IAM credentials held by Next.js / Edge Workers MUST NOT be permitted to call `kms:Sign` directly without passing through an isolated signing policy microservice that independently validates `SigningIntentContract`, DB withdrawal reservation, dual admin 2FA approval (`> $2,000`), and KYT clearance (`CustodySigningPolicyContext`).

---

## 3. Current Compatibility Verdict

- `RemoteKmsSignerAdapter` + `verifySigningIntentPolicy` + `verifyReconstructedSignedEnvelope` (`src/lib/custody/non-exportable-signer.ts`) implement the strict HTTPS + HMAC + canonical intent digest + policy contract locally.
- **Unprovisioned External Hardware Boundary:** `PRODUCTION_FUNDS_CAPABILITIES.nonExportableSigner` MUST remain `false` until AWS KMS / GCP Cloud HSM / MPC signing gateway + IAM isolation + independent key ceremony are provisioned and verified on testnets.
