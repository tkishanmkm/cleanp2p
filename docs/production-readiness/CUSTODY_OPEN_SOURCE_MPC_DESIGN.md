# WAYONES — Custody & Open-Source Threshold MPC Architecture Design

**Document Status:** Engineering Proof-of-Concept & Release Architecture  
**Final Signer Decision:** `NON-EXPORTABLE SIGNER NOT PRODUCTION ATTESTED`  
**Release Flag:** `PRODUCTION_FUNDS_CAPABILITIES.nonExportableSigner = false`  
**Unsupported Network Policy:** Litecoin (`LTC`) code paths remain retained for historical compatibility only and remain disabled for financial release (`BLOCKED`).

---

## 1. Executive Summary

WAYONES requires hardware- or threshold-protected non-exportable `secp256k1` signing across **Bitcoin (`BTC`)**, **Ethereum (`ERC20`)**, **BNB Smart Chain (`BEP20`)**, and **TRON (`TRC20`)**.  
During this stage:
- We evaluated free/open-source custody building blocks against exact `secp256k1` compatibility, licensing, security audit currency, and operational architecture.
- We implemented an **isolated local proof-of-concept** (`src/lib/custody/threshold-mpc-poc.ts`) demonstrating no-dealer Feldman VSS Distributed Key Generation (DKG), Paillier homomorphic `MtA` `t`-of-`n` threshold ECDSA signing, encrypted X25519 + AES-256-GCM peer transport with canonical intent binding, and proactive zero-sum share resharing.
- **This local PoC runs inside one TypeScript process and is strictly forbidden in production** (`NODE_ENV === 'production'` throws `CUSTODY_MPC_POC_FORBIDDEN_IN_PRODUCTION`).

Because independent peer nodes, hardware/enclave-backed share storage, an attested key ceremony, rotation/recovery drills, and an independent third-party cryptographic security review do not yet exist:

> **`NON-EXPORTABLE SIGNER NOT PRODUCTION ATTESTED`**

---

## 2. Evaluation of Free / Open-Source Custody Options

| Candidate | Category | License | `secp256k1` Signing Support | Security Review Status | Production Suitability Verdict |
|---|---|---|---|---|---|
| **OpenBao (`openbao/openbao`)** | Secrets & Encryption Manager | MPL-2.0 | Standard `transit` supports `ecdsa-p256`, `ecdsa-p384`, `ecdsa-p521`, `ed25519`. Does **not** ship official upstream native wallet `secp256k1` ECDSA custody signing (requires unverified custom plugins or forks). | Active community/CNCF governance, no `secp256k1` blockchain custody attestation | Suitable for **envelope KEK / secrets management**, NOT a drop-in blockchain transaction signer. |
| **SoftHSM2 (`opendnssec/SoftHSMv2`)** | Software PKCS#11 HSM Simulator | 2-Clause BSD | Stores keys in software-backed filesystem tokens (`CKM_ECDSA`). | Explicitly documented as a software emulator, not hardware protection | **Simulator / CI only.** Never treat as hardware HSM protection in production. |
| **ZetaChain `tss-lib` (`zeta-chain/tss-lib`)** | Go Threshold ECDSA (`GG18`/`GG20`) | MIT | Full `t`-of-`n` `secp256k1` DKG, signing, and dynamic resharing. | Forked from Binance `tss-lib` whose **Kudelski Security audit dates to 2019** (must not be treated as a current audit of the fork or custom deployment). | **Viable core math engine**, provided WAYONES supplies authenticated mTLS transport, reliable broadcast, persistent share sealing, policy verification, and independent audit. |
| **Self-Hosted Multi-Party Threshold Service + Cloud KMS Sealing (e.g., AWS KMS / GCP Cloud HSM / OpenBao Transit KEK)** | Architecture Pattern | N/A | Full `BTC`, `ETH`, `BSC`, `TRON` `secp256k1` via isolated signer daemons | Requires dedicated independent third-party cryptographic & infra audit | **Recommended free/self-hosted target topology** when commercial MPC (Fireblocks/Turnkey/Coinbase WaaS) is not procured. |

---

## 3. Production Canonical Signing Contract (`src/lib/custody/non-exportable-signer.ts`)

Every money-moving or chain-state operation (`WITHDRAWAL`, `SWEEP`, `GAS_FUNDING`, `RESOURCE_DELEGATION`, `RESOURCE_UNDELEGATION`) must pass:

1. **Intent Construction & Digest (`computeCanonicalSigningIntentDigest`):**
   Deterministically binds:
   - `operationId` & `operationType`
   - `asset`, `networkCode`, & `chainId` (`ERC20=1`, `BEP20=56`, validated against canonical table)
   - `tokenContract` (`CANONICAL_CHAIN_CONTRACTS` strict match; native assets reject any contract)
   - `sourceHotWalletAddress` & `destinationAddress`
   - `amountBaseUnits` & `maxFeeBaseUnits` (exact base-unit integer strings)
   - `nonceOrUtxoDigest` & `approvalDigest`
   - `expiresAtIso`
   - `policyContext` (KYT decision = `APPROVED` + non-null `kytScreeningId`, per-tx/daily USD ceilings, destination allowlist, dual non-support admin approval quorum above threshold, exact EVM `calldataHex`, UTXO `utxoInputs`/`utxoOutputs`, or TRON `tronRawDataHex` + `tronContractType`).
2. **Pre-Signing Policy Gate (`verifySigningIntentPolicy`):**
   Rejects expired, tampered, KYT-unapproved, over-limit, or mismatched-contract intents before calling any signer transport.
3. **Fail-Closed Remote Boundary (`RemoteKmsSignerAdapter` / `assertNonExportableSignerAvailable`):**
   Requires HTTPS endpoint (`CUSTODY_SIGNER_ENDPOINT`), HMAC request integrity (`X-Wayones-Signer-Request-Id`, `Timestamp`, `Signature`), `CUSTODY_SIGNER_KEY_ID`, and source flag `PRODUCTION_FUNDS_CAPABILITIES.nonExportableSigner = true`. Legacy exportable key fallbacks remain permanently blocked in production (`assertLegacyExportableSigningDisabled`).
4. **Post-Signing Independent Verification (`verifyReconstructedSignedEnvelope`):**
   Parses returned signed bytes independently in the worker, checking `txHash`, recovered signer address matching `sourceHotWalletAddress`, `chainId`, destination/token calldata or UTXO payout+change outputs, fee ceiling, and canonical BIP-62/EIP-2 low-`S` ECDSA bounds (`isCanonicalLowSEcdsa`).

---

## 4. Target Independent MPC Peer Topology & Threat Model

For commercial production release without a paid vendor MPC SaaS, an acceptable deployment requires:

- **Quorum Topology (`2-of-3` or `3-of-5`):**
  - Peer A (`Signer-Core-VPC`): Isolated private Render/cloud VPC worker, identity via SPIFFE/mTLS client cert + hardware/cloud KMS sealed share.
  - Peer B (`Policy-CoSigner-IndependentHost`): Separate cloud account/region running independent `verifySigningIntentPolicy` validation against read-only chain RPCs & database intent record before participating.
  - Peer C (`Cold/Recovery-Quorum-Operator` or secondary policy node): Offline/air-gapped or hardware-protected third share used only for disaster recovery & resharing.
- **Peer Transport Security:**
  - Mutually authenticated TLS 1.3 (or Noise/X25519 + HKDF-SHA256 + AES-256-GCM) with transcript/session-ID AAD binding to prevent MITM, reflection, and cross-session share confusion.
- **Threats Addressed:**
  - Single-host compromise (`web` server RCE, database read leak, Render env dump): yields 0 complete signing keys and at most 0–1 shares, insufficient for quorum signing.
  - Arbitrary calldata substitution / address spoofing: independent Policy CoSigner independently parses EVM calldata / BTC outputs / TRON protobuf raw data and verifies canonical `intentDigest` + DB approval & KYT state before signing.
  - Signature malleability / weak randomness: RFC/GG18 multi-party blinded nonce (`k_i`, `gamma_i`), commitment before reveal, and BIP-62/EIP-2 low-`S` normalization.

---

## 5. Local Proof-of-Concept Implementation & Test Evidence

- **Implementation:** `src/lib/custody/threshold-mpc-poc.ts`
  - **No-dealer DKG (`runThresholdDkgPoc`):** Each peer samples an independent degree-`t-1` polynomial over `secp256k1`, exchanges Feldman commitments and encrypted sub-shares over `AuthenticatedPeerChannel` (X25519 ECDH + HKDF-SHA256 + AES-256-GCM), verifies `share * G == sum(C_k * x^k)`, and derives joint compressed pubkey + `ETH`/`BSC`/`BTC`/`TRON` addresses without reconstructing any private scalar.
  - **Threshold ECDSA (`signDigestThresholdEcdsaPoc`):** Paillier 2048-bit homomorphic `MtA` converts `k_i * gamma_j` and `k_i * w_j` pairwise into additive shares without reconstructing `k` or `d`, normalizes low-`S`, computes `recoveryId`, and verifies via `tiny-secp256k1` `ecc.verify`.
  - **Proactive Resharing (`reshareThresholdSharesPoc`):** Zero-constant-term Feldman VSS polynomials rotate share scalars (`epoch + 1`) while preserving master public key & derived addresses.
  - **Production Hard-Block (`LocalThresholdMpcPocSignerAdapter`):** Throws `CUSTODY_MPC_POC_FORBIDDEN_IN_PRODUCTION` in `NODE_ENV === 'production'`.
- **Verification Test:** `tests/custody-threshold-mpc-poc.test.ts` (4 tests covering DKG, transport tampering, all 2-of-3 quorum subsets, peer loss `< 2`, zero-sum resharing, canonical `ERC20 USDT`, `BEP20 GAS_FUNDING`, `BTC P2WPKH`, and `TRON` signed tx envelope reconstruction + replay & production hard-block).

---

## 6. Mandatory External Prerequisites Before Enabling `nonExportableSigner = true`

1. **Provision Independent Multi-Host / Hardware-Backed Signer Cluster:** Either contract an attested commercial MPC/HSM vendor (Fireblocks, Turnkey, AWS KMS + Nitro Enclave, GCP Cloud HSM) OR deploy independent multi-account `tss-lib` peers + hardware/KMS-sealed share storage outside the web/app Render dyno.
2. **Verify Production Secrets & Transport:** Provision `CUSTODY_SIGNER_ENDPOINT`, `CUSTODY_SIGNER_HMAC_SECRET` (or mTLS identity), `CUSTODY_SIGNER_KEY_ID`, and independent chain RPC endpoints (`wayones_tron_rpc_secondary_url`, etc.).
3. **Key Ceremony & Backup/Recovery Drill:** Conduct documented ceremony generating production custody keys across isolated custodians, test peer-loss recovery and share resharing without service outage, and verify small-value testnet + mainnet dry runs.
4. **Legacy Key Decommission Plan:** Audit every historical derived address and balance associated with `wayones_deposit_hd_mnemonic` and `wayones_*_hot_wallet_private_key` in Supabase Vault metadata before rotating or retiring legacy keys.
5. **Independent Cryptographic & Security Audit:** Complete an external audit of the deployed signing infrastructure and policy boundary prior to changing `PRODUCTION_FUNDS_CAPABILITIES.nonExportableSigner` from `false` to `true`.
