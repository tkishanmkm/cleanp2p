# CUSTODY SIGNER AUTHORIZATION ATTESTATION REVIEW

**Branch:** `wayones/mainnet-custody-signer-security-fixes`  
**Honest Provider Disclosure:** PublicAML (`https://api.publicaml.com`) does **not** return provider-signed cryptographic attestations on screening verdicts; `kytVerificationMode` remains honestly declared as `'SERVER_DB_VERIFIED'` rather than claiming vendor signatures exist.

---

## 1. Defects Identified & Closures Applied

| Item | Detail |
|---|---|
| **Source Files** | `supabase/migrations/20261219120000_custody_authoritative_approvals.sql`, `src/app/api/admin/custody/approvals/route.ts`, `src/lib/custody/policy-authorization-attestor.ts`, `src/jobs/withdrawalWorker.ts`, `src/lib/custody/non-exportable-signer.ts`, `services/custody-signer/src/policy/mod.rs`, `services/custody-signer/src/api/mod.rs`, `services/custody-signer/src/peer/mod.rs`, `tests/custody-policy-attestor-kyt-adversarial.test.ts` |
| **Closure Defects Fixed** | (1) `issueServerVerifiedPolicyAuthorization` previously accepted caller-supplied `verifiedApprovals` and defaulted `approvalsRequired` to `0`, trusting caller claims (`totpVerified`, roles, timestamps). (2) KYT lookup did not bind all 24 `onchain_kyt_screenings` columns and fabricated a fallback SHA-256 hash when `raw_response_sha256` was missing. (3) Rust `verify_signed_policy_authorization` permitted `approvals_required == 0` when unvalidated or needed strict KYT screening ID matching. |
| **Remediation** | (1) **Authoritative DB Approvals (`20261219120000`):** Added `public.custody_operation_approvals` (`FORCE RLS`, `service_role` only, `CHECK (approver_user_id <> initiator_user_id)`, immutable core-fields trigger), `record_authoritative_custody_approval` (using `pg_catalog.sha256`), `revoke_authoritative_custody_approval`, and `consume_authoritative_custody_approvals`, deriving `approvalsRequired` directly from `public.platform_settings.withdrawal_approval_threshold_usd` (`>= 1` always, `>= 2` at/above threshold), validating `is_active_admin_identity`, excluding support/customer roles, enforcing fresh AAL2 verification, and marking `consumed_at`. Removed `verifiedApprovals` & `approvalsRequired` parameters from `issueServerVerifiedPolicyAuthorization`. Added authenticated admin route `src/app/api/admin/custody/approvals/route.ts` (`verifyServerAdmin` + non-support check + `isProductionFundsMovementReleased()` + server-verified AAL2 extraction). (2) **Full 24-Column KYT Binding:** `policy-authorization-attestor.ts` inspects all 24 `onchain_kyt_screenings` columns (`operation_type`, `operation_id`, `user_id`, `direction`, `network_code`, `asset_code`, `token_contract`, chain-normalized `counterparty_addresses` & `transaction_focus_address`, `tx_hash`/pre-broadcast stage, `canonical_outcome`, `transaction_decision`, `partial_evidence`, `deprecated_endpoint_detected`, `risk_path_status`, `expires_at`, persisted 64-hex `raw_response_sha256` with fallback fabrication removed). `resolveApprovedWithdrawalKytId` in `withdrawalWorker.ts` persists `token_contract` / `transaction_focus_address` and enforces `operation_id` + completeness + canonical `match.id` UUID. (3) **Rust Verifier:** `verify_signed_policy_authorization` (`services/custody-signer/src/policy/mod.rs`) requires `approvals_required >= 1` and exact `kyt_screening_id` match alongside `wayones-policy-attestation-v1` Ed25519 signature verification and replay locks on both Gateway and every Peer Daemon. |

---

## 2. Observed Verification Results

| Check / Test Case | File / Command | Observed Outcome |
|---|---|---|
| Authoritative Approval Thresholds & Untrusted Caller Rejection | `npx tsx --test tests\custody-policy-attestor-kyt-adversarial.test.ts` | **PASS** — Verifies caller-supplied `totpVerified` / unapproved ops fail closed, threshold `>= 2` enforced at/above `withdrawal_approval_threshold_usd`, and support/self/revoked approvals rejected. |
| 24-Field KYT Adversarial Mismatch Matrix | `npx tsx --test tests\custody-policy-attestor-kyt-adversarial.test.ts` | **PASS** — Fails closed on wrong destination, wrong `transaction_focus_address`, wrong network, wrong asset, wrong `token_contract`, wrong user, wrong operation, `partial_evidence`, `deprecated_endpoint_detected`, and missing/malformed `raw_response_sha256`. |
| Gateway + Independent Peer Attestation Verification | `cargo test --release --manifest-path services\custody-signer\Cargo.toml` | **PASS (11/11)** — `test_gateway_adversarial_attacks_replay_failover_and_attestations` rejects missing attestation, forged signature, `approvals_required == 0`, mismatched `kyt_screening_id`, revoked `attestationId`, self-approval, `support_agent`, expired attestation, replay, and gateway-bypassed peer calls. |
| Disposable PG17 Authoritative Approval & KYT Binding | `tests/rehearsal-mainnet-custody-signer.pg17.mjs` (`bun run test:pg17`) | **PASS (17/17)** — Verifies `record_authoritative_custody_approval`, `consume_authoritative_custody_approvals`, self/support blocking, single-use consumption, revocation, and `reserve_custody_signer_operation_v2` replay protection. |

---

## 3. Unresolved External Integration Prerequisites

- **Isolated Policy-Attestor Service Deployment:** No live isolated policy-attestor daemon/HSM holding the Ed25519 attestor key separately from the web app, worker runtime, and peers has been provisioned by the infrastructure owner (`CUSTODY_TRUSTED_ATTESTOR_PUBKEYS`).
- **Live PublicAML / KYT Gate:** `PRODUCTION_FUNDS_CAPABILITIES.onchainScreening` remains `false`; a clean live PublicAML v2 verification and an acceptable provider assurance/SLA decision remain external prerequisites (the PublicAML API key is optional; Didit LTC screening is not free recurring), and `SERVER_DB_VERIFIED` reflects the absence of vendor-signed PublicAML attestations.
