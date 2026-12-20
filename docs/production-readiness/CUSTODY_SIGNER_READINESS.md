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

## 7. Live Render Deployment Snapshot � 2026-12-19

Read-only inspection of the connected Render workspace confirmed the service currently serving `https://wayones.onrender.com`:

- Render service: `wayones` (service ID `srv-dc1eip942hec73a581n0`), Git repository `https://github.com/tkishanmkm/cleanp2p`, configured branch `main`, auto-deploy on commit enabled.
- Latest listed live deploy: commit `445458fd1e053df2b6eb1213ad93d636576ac539`, built on December 12, 2026. This is not the current hardening branch.
- Plan/runtime: Free plan, one instance, Singapore region, Node runtime, no Render health-check path configured. The only Render resource named `wayones` in the connected workspace is this web service; no separate Wayones worker or cron service was returned by the service inventory. `RUN_STANDALONE_WORKER` exists in the direct environment-name list, but its value was not read.
- Render direct environment-variable names include `SUPABASE_SERVICE_ROLE_KEY`, `wayones_deposit_hd_mnemonic` and the four `wayones_*_hot_wallet_private_key` names. The direct variable-name response did not include `CUSTODY_SIGNER_ENDPOINT`, `CUSTODY_SIGNER_HMAC_SECRET`, `CUSTODY_SIGNER_KEY_ID`, or `CUSTODY_KMS_KEK_ID`. Values were never requested or read. Render's direct-variable listing excludes keys inherited from linked environment groups, so their absence from this list is not proof that no such inherited variables exist.
- The deployed `445458fd�` Git tree does not contain `src/lib/security/production-funds-readiness.ts` or `src/lib/custody/non-exportable-signer.ts`. Its `src/lib/security/custody-vault.ts` still defines exportable private-key/mnemonic retrieval, and the deployed source has call sites in the sweeper, EVM provider, TRON, and UTXO withdrawal paths. The old Vault code can retrieve those secret names through the Supabase service-role path; actual Vault record population and worker invocation state were not inspected.

### Live deployment consequence

**Do not use the currently deployed Render `main` build for real-funds operation.** The current hardening branch blocks legacy exportable signing in production and requires the non-exportable signer boundary, but that code is not the version serving the live URL. This is an evidence-backed deployment divergence and a release blocker, not proof that funds have moved or that secrets were read.

### Owner-controlled cutover prerequisites

1. Confirm the production signer gateway/vendor and provision `CUSTODY_SIGNER_ENDPOINT`, `CUSTODY_SIGNER_HMAC_SECRET`, `CUSTODY_SIGNER_KEY_ID`, the relevant KMS KEK identifier, and required TLS/mTLS trust material through Render's secret UI. Keep values out of ChatGPT, Git, logs, and ordinary reports.
2. Complete the hardware-backed key ceremony, address/public-key reconciliation, recovery/rotation drill, and funded test-chain end-to-end rehearsal. Do not set `nonExportableSigner` to true as a substitute for those proofs.
3. Review and merge the hardening branch through the normal release process; deploy only after the complete production gate and migration rehearsal pass. Do not repoint the live service to this branch until the signer and compliance providers are actually provisioned.
4. Only after successful migration and reconciliation, retire legacy environment/Vault private-key and mnemonic material, rotate affected keys, and verify no pending sweep/withdrawal operations remain. Do not delete key material before that reconciliation.
5. Verify Render's actual runtime switches and linked environment groups in the Dashboard before the cutover. Their values were not exposed or changed during this audit.

No Render branch, service configuration, environment variable, secret, deployment, worker schedule, or production database setting was changed in this review.


## Stage LXVIII - custody rollback evidence preservation - 2026-12-20

The custody rollback helper was found to violate append-only evidence guarantees: it disabled the signer audit mutation trigger, rewrote old audit event types, dropped the approval and replay-claim tables, and removed attestation metadata. It has been revised to remove later executable authorization/attestation RPCs while preserving operation, audit, approval, replay and attestation evidence. The audit trigger and widened event/status domains remain intact. The approval table is retained as a service-role read-only archive with direct DML revoked. The custody rehearsal now checks audit UPDATE/DELETE rejection, evidence row-count preservation across rollback, approval ACLs, audit-trigger continuity and forward reapplication. A static contract test protects these properties. Static verification passed: 7/7 custody migration preflight tests, production-hardening suite, typecheck, node syntax check and diff check. Full PG17 execution remains pending a non-admin token; no production/staging mutation or deployment occurred. See local-audit-logs/STAGELXVIII-CUSTODY-ROLLBACK-IMMUTABILITY-HARDENING-20261220.md.


## Stage LXXII - database signer lifecycle hardening (local-only) - 2026-12-20

Source review found that the earlier signer outcome RPC enforced a quorum count but not a monotonic state graph, and did not require complete signed-envelope evidence or distinct peers for quorum. Local migration 20261220330000_enforce_monotonic_custody_signer_transitions.sql now restricts state changes to RESERVED -> SIGNING/SIGNED/REJECTED/FAILED, SIGNING -> SIGNED/REJECTED/FAILED, SIGNED -> BROADCASTED and BROADCASTED -> CONFIRMED. It rejects backward/repeated transitions, late signing after expiry, incomplete tx/envelope/session evidence, duplicate/non-positive peers, changed persisted tx/envelope/session identifiers and failure outcomes without a reason. Audit insertion is atomic with state mutation. Migration pre/postflight checks preserve postgres ownership, SECURITY DEFINER and service_role-only execution.

Custody contract tests 8/8 pass; TypeScript typecheck and rehearsal syntax pass; production-hardening suite passed before final transaction/postflight wrapper edits, and the focused contract passed again after those edits. The full PG17 runtime rehearsal remains skipped because the connected Windows identity has an enabled Administrators token. This is not runtime verification.

Production is unchanged. The last read-only state still shows direct service_role signer-table INSERT/UPDATE and the SIGNED default; the durable signer evidence schema is not deployed. Do not apply this migration independently or enable signer/mainnet funds movement. Mainnet remains NOT READY. Detailed evidence: local-audit-logs/STAGELXXII-MONOTONIC-CUSTODY-SIGNER-LIFECYCLE-20261220.md.


## Stage LXXIII addendum - authoritative approval concurrency (2026-12-20)

Local migration `20261220340000_serialize_custody_approval_consumption.sql` now serializes candidate approver actors in sorted UUID order before locking approval rows, aligning approval consumption with the Support Admin actor-mutex convention and closing the role-change time-of-check/time-of-use race found in source review. Quorum insufficiency remains an exception inside the same database invocation, so partial row consumption is rolled back by PostgreSQL.

A separate cross-RPC failure window remains: the attestor commits approval consumption before validating the returned policy snapshot and signing the attestation. A later TypeScript exception can leave approvals consumed without a signed attestation/reservation. This is not safely reversible under the current immutable approval trigger; implement a two-phase reservation/finalization or bounded audited release protocol before enabling funds movement.

Static verification: approval contract 2/2, custody migration preflight 8/8, TypeScript typecheck and rehearsal syntax pass. PG17 runtime rehearsal remains skipped by the enabled Windows Administrators-token guard; no bypass or shared PostgreSQL service was used. Production is unchanged. Mainnet remains NOT READY.


## Stage LXXIV addendum - two-phase approvals and durable signed attestation (2026-12-20)

Local migration `20261220350000_two_phase_custody_approval_reservations.sql` changes authoritative approvals from immediate consumption to a five-minute reservation. The attestor validates the full policy, constructs and signs the payload, self-verifies the Ed25519 signature, and only then calls the finalizer. The finalizer rechecks approver eligibility under sorted actor locks, verifies the exact approval claims, writes the signed artifact to a forced-RLS table with no direct grants, and consumes the reserved quorum in one transaction. A lost finalizer acknowledgement can be recovered through a service-role-only RPC that returns the durable artifact; TypeScript verifies exact canonical payload bytes and signature before returning it. Failed pre-commit issuance leaves an expiring reservation rather than permanently consuming approvals.

Static verification: attestor adversarial tests 6/6; focused migration/lock-order tests 14/14; full `npm run test:production-hardening` passed; typecheck and rehearsal syntax passed. The disposable PostgreSQL 17 runtime rehearsal remains skipped by the enabled Windows Administrators-token guard; no bypass or shared service was used. Consequently, this migration is local-only and has not been applied to production/staging. Mainnet remains NOT READY.


Stage LXXIV final verification update: the durable signed-attestation table now has an append-only trigger rejecting UPDATE and DELETE, including direct owner-level attempts. Two-phase reservation and actor-lock-order contract tests are included in `npm run test:production-hardening`; final full hardening run passed (54.78 seconds), TypeScript typecheck passed, and the rehearsal syntax check passed. PostgreSQL 17 runtime remains skipped by the unchanged Windows non-admin guard. Migration remains local-only.

## 2026-12-20 Stage LXXV verification update
- The monotonic signer lifecycle migration 20261220330000 was corrected after real PostgreSQL 17 exposed truncated SIGNED evidence regexes and appended partial SQL fragments. SIGNED now requires a valid 64-hex transaction hash (optional 0x prefix), 64-hex envelope digest, signing-session ID, and a distinct positive peer quorum.
- Disposable PostgreSQL 17.12 hosted rehearsal passed on GitHub Actions run 50565993189: 1/1 test, 0 skipped, 0 failed. The rehearsal applies the custody migration sequence twice and exercises expiry/reclaim, concurrent reservation attempts, revocation/finalization locking, atomic rollback, durable artifact recovery, and forward reapplication.
- This is local disposable runtime evidence only; no hosted Supabase migration was applied. Production signer remains blocked by missing Render signer endpoint/HMAC/key ID/KMS KEK, nonExportableSigner still false, and outstanding HSM ceremony/address reconciliation. KYT provider key and commercial coverage remain unverified. Mainnet is NOT READY; do not enable financial release controls.

## Stage LXXXV — current signer production boundary and Render configuration (2026-12-20, read-only)

- Current source-controlled production capability state: `nonExportableSigner=false`. Production cannot override it with an environment variable.
- `resolveNonExportableSigner` resolves `RemoteKmsSignerAdapter` in production, and the adapter checks the source release gate before attempting network signing. Once released, it requires HTTPS `CUSTODY_SIGNER_ENDPOINT`, `CUSTODY_SIGNER_HMAC_SECRET`, and a key identifier from `intent.keyId` or `CUSTODY_SIGNER_KEY_ID`.
- Production remote signing additionally requires a durable `CustodySignerOperationStore` with `verifyReady`, signed policy authorization, replay/idempotency enforcement and post-signature transaction re-parsing. The live Supabase catalog currently lacks the required signer audit/approval/attestor tables, and `custody_signer_operations` still allows direct service_role SELECT/INSERT/UPDATE with status default `SIGNED`.
- Policy attestation resolves through `CUSTODY_POLICY_ATTESTOR_ENDPOINT` and `CUSTODY_POLICY_ATTESTOR_HMAC_SECRET`; production transport requires mTLS client certificate, client key and server CA (or their approved secret-file configuration). The signer gateway HMAC is also passed to the attestor for signer envelope verification.
- Render's direct environment name list has none of `CUSTODY_SIGNER_ENDPOINT`, `CUSTODY_SIGNER_HMAC_SECRET`, `CUSTODY_SIGNER_KEY_ID`, `CUSTODY_POLICY_ATTESTOR_ENDPOINT`, `CUSTODY_POLICY_ATTESTOR_HMAC_SECRET`, `CUSTODY_POLICY_ATTESTOR_CLIENT_CERT_PEM[_FILE]`, `CUSTODY_POLICY_ATTESTOR_CLIENT_KEY_PEM[_FILE]`, or `CUSTODY_POLICY_ATTESTOR_SERVER_CA_PEM[_FILE]`. No values were inspected.
- Five legacy lower-case Render variable names remain: deposit HD mnemonic plus BTC, LTC, EVM and TRON private-key names. Their values were not accessed. In the current production code, `custody-vault.ts` rejects exportable mnemonic/private-key retrieval before calling the Vault RPC, and the application does not use those lower-case names as process-env fallbacks. Still treat these stored variables as a custody cleanup risk; do not delete or rotate until address ownership, recovery and signer cutover are independently reconciled.
- Live Render remains `main` at old commit `445458fd` on Free plan, so this candidate source is not deployed. Do not enable signer or financial workers; mainnet is NOT READY.
## Stage LXXXVI — current release boundary after hosted PG17 pass (2026-12-20)

The isolated hosted PostgreSQL 17 matrix now passes 34/34 on commit `bc4dca85`. This validates disposable migration/test behavior only and does not deploy the branch or change production custody state.

Production `nonExportableSigner` remains source-hardcoded false. The remote signer requires HTTPS `CUSTODY_SIGNER_ENDPOINT`, `CUSTODY_SIGNER_HMAC_SECRET`, `CUSTODY_SIGNER_KEY_ID`, durable store readiness, and cryptographic policy authorization. The policy attestor requires `CUSTODY_POLICY_ATTESTOR_ENDPOINT`, `CUSTODY_POLICY_ATTESTOR_HMAC_SECRET`, plus client certificate, client private key, and trusted server CA (PEM values or approved file references). Render's direct variable name list lacks all of those required names.

Production attempts to retrieve exportable Vault mnemonic/private-key material fail before the Vault RPC, and all inspected local signing paths carry the production guard. Lower-case legacy hot-wallet and deposit-mnemonic variable names remain in Render, but their values were not accessed. Keep them quarantined pending independently verified key/address ownership and recovery review; do not delete or rotate based on names alone.

Custody durable schema remains incomplete in production: audit events, approvals and durable attestor request tables absent; `custody_signer_operations` still grants service_role direct SELECT/INSERT/UPDATE and status defaults to `SIGNED`. No source release gate may be turned on until external signer, durable schema, key ceremony/address reconciliation and adversarial live-path verification all pass.