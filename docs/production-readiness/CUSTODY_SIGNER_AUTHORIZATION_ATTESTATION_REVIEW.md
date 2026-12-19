# CUSTODY SIGNER AUTHORIZATION ATTESTATION REVIEW

**Branch:** `wayones/mainnet-custody-signer-security-fixes`  
**Honest Provider Disclosure:** PublicAML (`https://api.publicaml.com`) does **not** return provider-signed cryptographic attestations on screening verdicts; accordingly `kytVerificationMode` is explicitly declared as `'SERVER_DB_VERIFIED'` rather than claiming vendor cryptographic signatures exist.

---

## 1. Defect Identified & Remediation

| Item | Detail |
|---|---|
| **Source Files** | `src/lib/custody/policy-authorization-attestor.ts`, `src/lib/custody/non-exportable-signer.ts`, `src/lib/custody/mpc-signer-service.ts`, `services/custody-signer/src/policy/mod.rs`, `services/custody-signer/src/api/mod.rs`, `services/custody-signer/src/peer/mod.rs`, `services/custody-signer/src/state/mod.rs`, `supabase/migrations/20261219110000_custody_signer_strict_recovery.sql` |
| **Defect** | Previously, Gateway and Peers trusted caller-supplied claims inside `SigningIntentContract.policyContext` (`kytDecision = "APPROVED"`, `approvals[].totpVerified = true`) without an independent cryptographic signature binding the transaction intent to verified server-side KYT and AAL2 approval records from an isolated policy-attestation authority. |
| **Fix** | Implemented `SignedPolicyAuthorization` (`wayones-policy-attestation-v1`) using Node 24 native Ed25519 signing/verification (`policy-authorization-attestor.ts`) and Rust `ed25519-dalek` strict verification (`verify_signed_policy_authorization` in `policy/mod.rs`). Gateway AND every Peer Daemon independently validate the Ed25519 signature against explicitly configured `trusted_attestor_pubkeys` (`CUSTODY_TRUSTED_ATTESTOR_PUBKEYS`), check revocation (`CUSTODY_REVOKED_ATTESTATIONS`), enforce `attestationId` uniqueness/replay protection (`gateway_seen_attestations`, `peer_seen_attestations`, PostgreSQL `idx_custody_signer_operations_attestation_id`), and bind `keyId`, `operationId`, `operationType`, `asset`, `networkCode`, `chainId`, `tokenContract`, `sourceHotWalletAddress`, `destinationAddress`, `amountBaseUnits`, `maxFeeBaseUnits`, `intentDigest`, KYT evidence (`kytScreeningId`, `kytProviderName == "publicaml"`, `kytDecision == "APPROVED"`, `kytOutcome == "APPROVED"`, `kytEvaluatedAtIso`, `kytRawResponseSha256`, `kytVerificationMode == "SERVER_DB_VERIFIED"`), admin AAL2 approval claims (`approvalsRequired`, non-self `approverId`, non-support/non-customer role, `aal2SessionVerifiedAtIso`, `approvalRecordId`, `approvalDigest`), and `issuedAtIso`/`expiresAtIso`. |
| **Fail-Closed Client/Gateway Enforcement** | `RemoteKmsSignerAdapter` fails closed if `policyAuthorization` is absent when `NODE_ENV === 'production'` or `CUSTODY_REQUIRE_POLICY_ATTESTATION === 'true'`. `issueServerVerifiedPolicyAuthorization` verifies the `onchain_kyt_screenings` row in PostgreSQL before signing. Neither `src/jobs/withdrawalWorker.ts` nor `src/jobs/sweeperWorker.ts` holds or embeds the attestor private key by default, preserving key separation between the web/worker process, policy attestor, and custody shares. |

---

## 2. Canonical Attestation Payload Structure (`wayones-policy-attestation-v1`)

Signed byte preimage: `wayones-policy-attestation-v1|<JSON tuple>` with sorted `approvedBy` tuples (`approverId`, lowercased `role`, `approvalRecordId`, `aal2SessionVerifiedAtIso`, lowercased `approvalDigest`) and deterministic field order identical between TypeScript (`canonicalPolicyAuthorizationBytes`) and Rust (`canonical_policy_authorization_bytes`).

---

## 3. Observed Test & Verification Results

| Test Case | File | Observed Outcome |
|---|---|---|
| `test_gateway_adversarial_attacks_replay_failover_and_attestations` | `services/custody-signer/tests/custody_signer_tests.rs` | **PASS** — Rejects caller `kytDecision="APPROVED"` + `totpVerified=true` without `policy_authorization` (`CUSTODY_GATEWAY_POLICY_ATTESTATION_REQUIRED`), forged Ed25519 sig (`POLICY_ATTESTATION_SIGNATURE_INVALID`), revoked `attestationId` (`POLICY_ATTESTATION_REVOKED`), self-approval (`POLICY_ATTESTATION_SELF_APPROVAL_FORBIDDEN`), `support_agent` approver (`POLICY_ATTESTATION_APPROVER_ROLE_INSUFFICIENT`), expired attestation (`POLICY_ATTESTATION_EXPIRED`), replayed `attestationId` across operations (`409 CUSTODY_GATEWAY_ATTESTATION_REPLAY_DETECTED`), and **direct peer `handle_round1` call bypassing gateway with tampered destination** (independent per-peer verification). |
| `RemoteKmsSignerAdapter enforces durable reservation, verifyReady, cryptographic attestation, and idempotent replay` | `tests/custody-durable-store-and-worker-failover.test.ts` | **PASS** — Rejects missing `policyAuthorization` (`CUSTODY_SIGNER_POLICY_ATTESTATION_REQUIRED`), forged attestation (`CUSTODY_SIGNER_HTTP_ERROR_422`), and reused `attestationId` at PostgreSQL RPC layer (`CUSTODY_SIGNER_ATTESTATION_REPLAY_DETECTED`). |
| `rehearsal-mainnet-custody-signer.pg17.mjs` assertions #12–#13 | `tests/rehearsal-mainnet-custody-signer.pg17.mjs` | **PASS** — Verifies `reserve_custody_signer_operation_v2` persists `attestation_id`/`attestor_key_id`, logs `ATTESTATION_VERIFIED` immutable audit event, and raises `CUSTODY_SIGNER_ATTESTATION_REPLAY_DETECTED` on reuse. |

---

## 4. Unresolved External Integration Prerequisite

- **Isolated Owner Policy-Attestor Service Deployment Required:** `issueServerVerifiedPolicyAuthorization` (`src/lib/custody/policy-authorization-attestor.ts`) is implemented and tested locally, but a live isolated server/HSM process holding the Ed25519 attestor private key separately from the web app, worker bundle, and peer hosts has **not yet been provisioned** by the infrastructure owner. Until provisioned, production signing remains blocked (`CUSTODY_SIGNER_POLICY_ATTESTATION_REQUIRED` and `PRODUCTION_FUNDS_CAPABILITIES.nonExportableSigner = false`).
- **PublicAML Commercial Screening Limitation:** Because PublicAML does not offer provider-signed transaction screening responses, trust in `kytVerificationMode = 'SERVER_DB_VERIFIED'` depends on integrity of the database/attestor pipeline between `publicaml` HTTP screening, `onchain_kyt_screenings` persistence, and the isolated Policy Attestor.
