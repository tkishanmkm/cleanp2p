# WAYONES — Signer & KYT Next-Step Engineering Report

> **Superseded by the integration gate dated 2026-12-21:** this earlier snapshot was written before the recovered Rust 2-of-3 signer, Ed25519 policy-attestor, durable Supabase lifecycle, admin approval route and withdrawal-worker integration were brought into the active branch. The earlier "not wired" statements in sections 4 and 5 are historical findings and are no longer current. Use [SIGNER_KYT_INTEGRATION_GATE_2026-12-21.md](./SIGNER_KYT_INTEGRATION_GATE_2026-12-21.md) for the current implementation, tests and remaining production blockers. Mainnet remains **NOT APPROVED**.


**Date:** 2026-12-21
**Scope:** Remote signer response hardening, Litecoin KYT review adapter, hosted custody-schema verification.
**Release verdict:** **NOT APPROVED FOR MAINNET CUSTOMER FUNDS.** Code-level checks pass, but the live signing and compliance-provider boundaries are not provisioned or integrated end-to-end.

## 1. Engineering changes in this step

Updated `src/lib/custody/non-exportable-signer.ts`:

- Bounds remote signer JSON response reads to 1 MiB.
- Bounds returned signed transaction hex to 524,288 characters.
- Requires the returned key identifier to exactly match the configured key identifier.
- Requires a bounded provider identifier and a recent UTC attestation timestamp (no more than five minutes old or 30 seconds in the future).
- Requires a strict 32-byte transaction hash and validates optional PSBT / TRON signature metadata before reconstructing and verifying the transaction.
- Keeps the signed transaction subject to the existing independent chain-specific intent and signature checks.
- Preserves the remote signer’s declared provider name for audit, while explicitly not treating that self-declared label as proof of HSM hardware or provider attestation.
- The outbound signer request already disables redirects and caching and has a 10-second timeout; the adversarial suite now asserts those transport controls remain enabled.

Added adversarial cases to `tests/custody-stage6-adversarial.test.ts` for a mismatched key ID, stale/future attestation timestamp, missing provider identity, and oversized response. The existing local MPC gateway remains a non-production test fixture.

## 2. Local verification

Verified on the connected Windows workstation in `C:\Users\theki\cleanp2p-release-e485`:

| Check | Result |
|---|---|
| Focused custody + GraphSense Litecoin tests | 16 passed, 0 failed |
| `bun run typecheck` | Passed |
| `bun run build:worker` | Passed; 660.8 KB bundle |
| `bun run build` | Passed; Next.js production build; 31/31 static pages generated |
| `bun run test:production-hardening` | Passed; process exit code 0 |
| `npm audit --omit=dev --audit-level=high` | 0 production dependency vulnerabilities |
| `git diff --check` | Passed |

The build emitted existing lint warnings across unrelated UI and worker files; it completed successfully with exit code 0.

These are local code/test results. They do not establish a live HSM, external signer, KYT vendor, hosted financial integration or testnet/mainnet transaction.

## 3. Hosted Supabase read-only verification

Project: `eaiwgfxoiwxepinvcykg`, PostgreSQL 17.6.1.166.

- `public.check_custody_signer_durable_state_ready()` returned `ready: true` for the durable signer schema's columns, indexes, constraints, forced RLS, triggers and function/grant contracts.
- The custody signer, audit, approval, policy-attestation, attestor-replay and KYT tables exist.
- Their current row counts are zero: no signer operations, signer audit events, approvals, policy attestations, attestor replay claims or KYT screening records.
- A read-only query of `vault.secrets` returned no custody/signer/attestor/KYT-named secrets.
- This database readiness RPC validates structural readiness only; it does not prove the application invokes the lifecycle RPCs or that a real signer/attestor is provisioned.
- The current source checkout contains 647 local migration files while hosted Supabase reports 397 applied versions. The hosted December 20 custody migrations are not all represented in this local migration directory. This is source/schema drift and must be reconciled from authoritative migration source before further schema deployment. No production database changes were made.

## 4. Important integration blockers discovered

### Durable signer lifecycle is not wired into the signing workers

The hosted database exposes the durable contracts including `reserve_custody_signer_operation_v2`, `record_custody_signer_outcome`, the policy-attestation read/finalize contracts and replay-claim contract. Source inspection did not find calls to these lifecycle RPCs in the withdrawal or sweeper signing code. It also did not find an application policy-attestor implementation that produces/verifies the required independently signed approval attestation.

The verified SQL contracts make the missing pieces concrete:

- `record_authoritative_custody_approval` requires a full active administrator, rejects self-approval and support admins, and accepts only a recent AAL2 verification timestamp. The current `/api/admin/withdrawals/approve` route still calls legacy `approve_withdrawal`; it does not write this durable approval and does not enforce Supabase AAL2 for this approval.
- `consume_authoritative_custody_approvals` rechecks withdrawal governance, KYC/account restrictions, password-change hold, per-transaction and rolling 24-hour limits, and exact source/destination/amount/maximum-fee binding. It reserves one or two matching approvals for the attestation flow.
- `finalize_authoritative_custody_approval_reservation` checks the approval claims and stores a 128-hex-character signature plus an opaque attestor key ID, but its SQL body does not cryptographically verify the signature or establish a trust root. The app must verify the attestor signature against a pinned public-key/algorithm contract. No such verifier, trusted-key configuration, canonical payload specification or attestor endpoint exists in this source checkout. The 256-bit HMAC used by the signer transport is not a substitute for this detached approval signature.
- `reserve_custody_signer_operation_v2` requires a fresh, complete, non-partial, non-deprecated `APPROVED` KYT evidence row, plus an attestation ID and attestor key ID. It enforces durable request/idempotency/operation/attestation replay locks.
- `record_custody_signer_outcome` requires a signing-session ID for `SIGNING`; `SIGNED` additionally requires the exact transaction hash, signed-envelope SHA-256, a session ID and a quorum-sized set of distinct positive peer IDs. The current `SignedTransactionEnvelope` has no signing-session ID or participating-peer list, so the app cannot honestly populate a production `SIGNED` record from the current response.
- The three withdrawal signing call sites and sweeper signing helper still call `signCanonicalIntent` directly. They do not reserve an operation, persist `SIGNING`/`SIGNED`/`FAILED` transitions, or correlate the signer output with the durable audit trail.

No cryptographic signature algorithm or key encoding is assumed here. The DB column's 64-byte length alone is insufficient evidence that the value is a valid Ed25519 or secp256k1 signature. The authoritative migration source and intended attestor protocol must be recovered/confirmed before building the verifier or mutating production schema.

Therefore the green database readiness result is not equivalent to a completed, durable signing lifecycle. This must be wired and tested as one atomic, fail-closed flow before any production signer release.

### No real non-exportable signer is provisioned

Render service `wayones` remains on the `main` branch and Free plan. The following variables are absent from the service configuration: `CUSTODY_SIGNER_ENDPOINT`, `CUSTODY_SIGNER_HMAC_SECRET`, `CUSTODY_SIGNER_KEY_ID`. No independent HSM/KMS/MPC signer service, non-exportable key, KEK, real attestor key, recovery process, or custodian ceremony was verified.

The local threshold-MPC implementation is explicitly a proof-of-concept and production-blocked. The HMAC secret authenticates worker-to-signer requests; it is not the custody private key and does not provide HSM protection.

### KYT and Litecoin remain unavailable for automatic clearance

Render has no `KYT_SCREENING_API_KEY`, `KYT_GRAPHSENSE_API_URL` or `KYT_GRAPHSENSE_API_KEY`. No GraphSense instance or hosted access was provisioned. Existing PublicAML transaction enrichment is deprecated and must not be treated as a production clearance result; current strict logic keeps deprecated transaction evidence from being automatically approved.

The Litecoin GraphSense adapter is an open-source analytics-evidence adapter, not a comprehensive sanctions/KYT decision service. Untagged or partially attributed transactions remain manual-review/unavailable, never automatically clean. The hosted custody signer trigger explicitly rejects LTC signing (`LTC_CUSTODY_SIGNING_DISABLED`); the LTC asset-network row is also disabled. Do not bypass that database policy.

### Existing deployment and funds controls remain closed

Render is still on the older `main` deployment, not this PR branch. Hosted asset/network records show deposits and withdrawals disabled for every listed asset/network. The production release capability flags remain false. No production deploy, schema mutation, key change, broadcast, or customer-fund movement was made.

## 5. Owner-pending requirements

1. Provision an independently operated, audited hardware-backed HSM/KMS or production threshold-MPC service that supports the required secp256k1/BTC/EVM/TRON signing semantics and non-exportable key custody.
2. Provision a separate, independent policy-attestor signing boundary and key; define trust roots, key rotation, revocation, dual-control and recovery. The attestor must sign the exact canonical approval payload after authoritative admin/AAL2 approvals are verified.
3. Reconcile deployed migration source to this repository before applying any new database migration. Obtain the authoritative source for all hosted Dec 20 custody migrations; do not reverse-engineer changes into a fresh migration by guessing.
4. Provision signer endpoint, HMAC secret and key identifier securely in both services; never send secrets through chat or commit them.
5. Complete wallet-address / nonce / UTXO reconciliation, root-key derivation and custody ceremony before retiring legacy exportable key material.
6. Choose and provision a validated transaction-level KYT source. For Litecoin, either provide authoritative/contracted screening coverage or formally keep it manual-review-only. GraphSense self-hosting requires Cassandra/indexing infrastructure and TagStore; it is not a realistic Render Free deployment.
7. Run signed testnet transactions, key recovery/rotation and outage/replay drills with the actual signer and KYT service. Obtain independent security/compliance approval before a reviewed release enables any financial capability.

## 6. Release safeguards

Keep `nonExportableSigner` and `onchainScreening` source capabilities false. Keep production withdrawals, deposit credit, sweeping and broadcasts disabled. Do not remove legacy custody secrets until assets and address ownership are reconciled and the replacement key ceremony is complete.

**Final assessment:** The code hardening and local automated checks in this step are complete. Custodial signing and KYT are **not yet production/commercial ready** because the durable signing/attestor lifecycle is not wired through the workers and the independent external custody and screening infrastructure is absent. No claim of live signer verification or Litecoin automatic-clearance capability is made.
