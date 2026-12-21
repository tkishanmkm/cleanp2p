# WAYONES — Custodial Signer & KYT Integration Gate

**Date:** 2026-12-21
**Branch:** `wayones/production-hardening-20261215`
**Scope:** Durable signer lifecycle, policy-attestor, 2-of-3 Rust threshold signer, withdrawal KYT enforcement and Litecoin GraphSense evidence path.
**Release decision:** **NOT APPROVED for production customer funds.** Source-level integration and local automated checks are complete for this stage. Production trust roots, independent hosts, hardware key protection, live provider configuration and independent assurance remain unprovisioned.

## 1. Work completed in this stage

The project-authored custody implementation was recovered from the reconciled production-closure branch and integrated into the active production-hardening branch. It is not merely a mock TypeScript signer:

- A Rust `services/custody-signer` service implements DKLs23 2-of-3 threshold key generation/signing, mTLS peer transport, peer identity/SAN pinning, policy verification, durable local replay/idempotency state, sealed peer messages and controlled DKG/resharing.
- The web/worker code now has a `SupabaseCustodySignerDurableStore` adapter. It checks database readiness, retires only expired interrupted attempts, reserves a signing operation using `reserve_custody_signer_operation_v2`, persists SIGNING/SIGNED/FAILED/REJECTED lifecycle outcomes, and binds transaction hash, signed-envelope SHA-256, session ID and actual peer IDs.
- Withdrawal and sweep signing call sites route through `worker-signing-helper`. A separate policy-attestor authorization is obtained and verified before a remote signer request.
- A separate Ed25519 policy-attestor service implements authoritative approval consumption, exact operation/amount/fee/source/destination/asset/network/KYT binding, durable attestor request replay prevention, canonical payload signing and server-held private-key operation.
- The admin custody-approval API enforces the authoritative approval route and AAL2 policy. Caller-supplied approval claims are not treated as authority.
- The policy-attestor client uses mTLS material and pinned trust, bounded request/response sizes, timeouts, no redirects, no fetch cache, and safe error labels. A Cloudflare Worker edge proxy path has its own certificate fingerprint, HMAC, request-size, timestamp and route/method checks.
- Production mode refuses the in-process reference gateway. The local TypeScript MPC implementation remains a test fixture and cannot sign in production.
- There is no synthetic quorum fallback. Signed envelopes must return the exact signing-session ID and distinct positive participant peer IDs. The app validates quorum evidence and compares it with the participant set already persisted by Supabase on idempotent replay.
- Each signer HTTP attempt uses a fresh random UUID request ID (one-use HMAC-authenticated transport nonce). The operation idempotency key and canonical intent digest are separate durable identifiers. On retry, Supabase returns the original persisted signing-session ID and quorum peer set; the Rust gateway accepts only a new request ID for the same idempotency key/digest and returns the exact cached envelope. Reusing a request ID is rejected.
- Rust signer idempotency preserves both boundaries: the one-use request-ID replay guard runs first; a fresh request ID with the same idempotency key/digest then returns the exact stored envelope and original session/peer evidence. Changed-digest reuse remains rejected. A dedicated Rust regression test covers reused request ID, fresh retry request ID and changed-digest conflict.
- Rust timestamps are emitted in canonical UTC `Z` format expected by the strict TypeScript client.
- Remote signer responses are size-bounded and checked for exact key ID, provider label format, fresh attestation timestamp, strict transaction-hash format, transaction body bounds and chain-specific signature/transaction validity.
- Withdrawal KYT evidence is stricter: the persisted row must match the exact withdrawal; contain canonical APPROVED outcome, raw-response SHA-256, screening reference and policy version; be complete and non-deprecated; have a recent, non-future evaluation time and a future expiry. A fresh screen must itself be persisted before signing proceeds. No fabricated screening ID fallback is accepted.

## 2. Local verification completed

Verified on the connected Windows workstation in `C:\Users\theki\cleanp2p-release-e485` after the replay/quorum hardening changes:

| Check | Result |
|---|---|
| Full `bun run test:production-hardening` | **PASS**, exit code 0 |
| Focused signer + policy-attestor + KYT integration tests | **23/23 PASS** |
| Didit config/initiation/decision + reservation contract | **29/29 PASS** |
| Didit webhook runtime/security/persistence contracts | **41/41 PASS** across runtime (10), security contract (15) and persistence (16) suites |
| Attestor/mTLS/Edge Worker suite | **46/46 PASS** |
| Custody / MPC test group | **24/24 PASS** |
| GraphSense Litecoin + PublicAML KYT group | **27/27 PASS** |
| Deposit/withdrawal KYT release gates | **5/5 PASS** |
| Project TypeScript typecheck | **PASS** |
| Worker bundle | **PASS**, approximately 690.1 KB |
| Policy-attestor service bundle | **PASS**, approximately 107.8 KB |
| Policy-attestor Edge Worker bundle | **PASS**, approximately 6.0 KB |
| Next.js production build | **PASS**, 31/31 static pages generated on the final Didit-integrated tree |
| `npm audit --omit=dev --audit-level=high` | **0 production dependency vulnerabilities reported** |
| Local migration version preflight | **655/655 valid unique version prefixes** |
| `git diff --check` | **PASS** |

The local workstation does not have Cargo/Rust installed. The Rust source, including its new durable-idempotency test, has therefore **not** been compiled or tested locally. The corrected GitHub workflow is configured to run Rust release tests/build and the Node-to-Rust integration test on pushes to this branch and pull requests targeting `main`. GitHub Actions confirmation is still required; no CI success is claimed in this report.

## 3. Hosted Supabase read-only findings

Project: `eaiwgfxoiwxepinvcykg`, PostgreSQL 17.6.1.166.

- The hosted database contains the durable custody signer, audit, approval, policy-attestation, attestor replay and KYT tables/RPC contracts.
- `public.check_custody_signer_durable_state_ready()` returned structurally ready.
- `reserve_custody_signer_operation_v2` requires the attestation ID/key ID and a fresh, complete, non-partial, non-deprecated approved KYT evidence row.
- `record_custody_signer_outcome` requires session binding for SIGNING and tx hash, signed-envelope digest, session ID and actual quorum peer IDs for SIGNED.
- The authoritative approval contract enforces active full-admin status, rejects self-approval and support-admin approval, and requires a recent AAL2 verification. The approval-consumption RPC rechecks policy, account/KYC restrictions, password-change hold, transaction limits and exact transaction fields.
- The Supabase SQL finalization function stores a 64-byte Ed25519 signature and key identifier but does not itself cryptographically verify that detached signature. Verification is implemented in the Rust signer using independently configured/pinned trust keys. Production trust keys still need to be provisioned and independently verified.
- The custody operation/audit/approval/attestation/KYT tables were empty when checked. This proves schema presence, not successful live operation.
- No custody/signer/attestor/KYT-related secrets were present in Supabase Vault during the read-only query.
- The local migration directory contains 655 SQL migration files; hosted Supabase now reports 398 applied migration versions, including the newly applied `20261221121515_kyc_didit_session_creation_reservations`. The full historical migration-source/version discrepancy still requires authoritative reconciliation. The Didit reservation migration was the only production schema change in this stage; no KYC, webhook, user, wallet, or financial rows were created or altered.

## 4. Litecoin KYT position

### Open-source path

The integrated adapter is `src/lib/compliance/graphsense-litecoin-kyt.ts`, dispatched from `screenOnchainOperation` when `KYT_GRAPHSENSE_API_URL` and `KYT_GRAPHSENSE_API_KEY` are configured.

The GraphSense route verifies Litecoin transaction hash and block height; extracts transaction participants; screens address tags; checks tag provenance/confidence/currency; rejects partial or mismatched responses; applies request/page/concurrency limits; and handles provider rate limits. A sufficiently strong severe-risk tag blocks. Other concerning or incomplete evidence goes to review. Empty/untagged results are **not clean** and never produce automatic approval.

GraphSense is an open-source blockchain analytics and attribution platform, not a complete sanctions/KYT verdict provider. Public tag packs do not guarantee an exhaustive risk universe or continuous coverage. Its self-hosted stack requires a synchronized chain data/indexing environment, Cassandra and PostgreSQL TagStore. It is not a realistic fit for the current Render Free app service.

### Current release decision

- Litecoin remains manual-review/unavailable for automatic clearance.
- The hosted LTC asset/network row is disabled.
- The custody database signing guard rejects LTC signing.
- `PRODUCTION_FUNDS_CAPABILITIES.onchainScreening` remains `false`.
- No GraphSense instance or API credentials were configured.
- Existing PublicAML transaction enrichment is deprecated and is not accepted as production automatic-clearance evidence.
- PublicAML coverage does not currently establish Litecoin screening support.

The GraphSense adapter is a supplemental risk-evidence path only. It does not unblock LTC credit, sweep, withdrawal or broadcast.

## 5. Production owner-side requirements

These require account ownership, independent trust, key custody or infrastructure access; code changes cannot substitute for them.

### Custodial signer

1. Deploy the gateway, three independent MPC peers and policy-attestor across at least four separate physical/administrative failure domains. A single workstation, one VPS, one provider account, or multiple containers on one host is not an acceptable production quorum.
2. Provision HSM/KMS-backed KEK protection separately for each peer. The Rust production configuration intentionally refuses file/environment KEKs and aborts when the production HSM/KMS integration is unprovisioned.
3. Provision the independent internal PKI: CA, role-specific short-lived mTLS leaf certificates, certificate/key rotation, SAN allowlists, server CA trust and network ACLs.
4. Complete distributed DKG with independent custodians. Preserve the ceremony transcript, peer identities, key ID, public key/address derivation checks, encrypted backup/recovery procedure, reshare/revocation drills and dual-control evidence.
5. Deploy a separate policy-attestor boundary with Ed25519 private key material held outside the app/worker/gateway/peer services. Configure the corresponding public-key trust roots (including `CUSTODY_TRUSTED_ATTESTOR_PUBKEYS`) on the signer and peers.
6. Generate the worker-to-signer and app-to-attestor HMAC secrets locally with cryptographically secure random generation. Configure them only in the relevant secret stores; do not send them in chat or commit them. Configure the exact signer key ID and service endpoints only after the real services exist.
7. Reconcile all extant wallet addresses, derivation paths, UTXOs/nonces, native/token balances and in-flight operations before moving to the new threshold key. Do not delete or rotate legacy custody material until the reconciliation and recovery ceremony are signed off.
8. Run Rust CI, live multi-host peer-auth/DKG/quorum drills, restart/failover/idempotency/timeout-after-sign tests, testnet transactions, fee/nonce checks, broadcast/reconciliation and recovery/rotation exercises. Obtain independent cryptographic and penetration review.

### KYT / Litecoin

1. Provision a secured GraphSense REST endpoint and credentials only if it will be used as supplemental analyst intelligence. Provide monitoring, tag-pack source/license governance, update cadence, data freshness, backup and operator runbooks.
2. For any automatic Litecoin clearance, procure or independently operate an authoritative KYT/sanctions source that explicitly covers LTC transaction-level risk, wallet attribution, sanctions and exposure, with update cadence, availability, false-positive handling and auditable policy.
3. Complete curated known-positive/known-negative/untagged/multi-input/nonstandard-script/reorg/provider-outage/rate-limit tests against the real provider. Confirm transaction/block/participant identity and evidence persistence.
4. Keep Litecoin manual review or disabled until the source and compliance policy are validated. Do not treat a clean/empty GraphSense tag response as an approval.

### Hosted release and operational governance

1. Reconcile all 655 local migrations against the 398 hosted migration versions from authoritative repository/deployment records. The Didit reservation migration is aligned by exact version; the remaining historical discrepancies must be reviewed with backup/restore evidence before additional schema deployment.
2. Provision monitoring, alerting, incident response, key compromise recovery, operational access control, independent approver separation and audit retention.
3. Only after all evidence is reviewed may a separate release authorization consider changing the source-controlled feature gates. No gate change is made by this stage.

## 6. Didit code and hosted KYC database

- The server requires a strong `KYC_DOCUMENT_FINGERPRINT_SECRET` and `DIDIT_RESPONSE_MINIMIZATION_CONFIRMED=true` before Didit readiness can report ready. Real signed webhook events are also blocked before session lookup/event claim unless minimization is confirmed; signed provider test acknowledgments remain non-mutating and available. The webhook continues to HMAC-SHA256 fingerprint document numbers and refuses approval if the fingerprint cannot be created.
- KYC initiation now reserves one 90-second lease per user before creating a provider session, prevents parallel billable sessions, verifies the Didit session URL/workflow, and finalizes the lease and existing actor-bound `initiate_didit_kyc_secure` call atomically. All provider failure paths release the lease with an allow-listed reason.
- Supabase migration `20261221121515_kyc_didit_session_creation_reservations` is live. The reservation table has RLS and FORCE RLS, no policies/direct grants, and service-role-only SECURITY DEFINER functions with empty search paths. Hosted permission checks passed; the reservation, KYC verification, fingerprint and webhook tables remained empty.
- Didit live workflow `5558747f-8c69-4ade-8313-79de853de022` costs USD 0.65/session (within the USD 0.70 cap); the USD 10.00 monthly credit was still present and auto-refill off. No provider session was created.
- **Didit remains blocked for production privacy/operations:** the published workflow and its existing draft both have `response_attributes=null`, which Didit defines as returning all fields, including document data and liveness selfie/video. The connector actions available to this session do not expose a setter for that property. The Didit Console Returned Data allow-list must be applied and sandbox-tested before live KYC. New deployment gate `DIDIT_RESPONSE_MINIMIZATION_CONFIRMED` is default false and must remain false until that test passes.
- The live Didit webhook remains disabled and has zero deliveries. Render still serves old `main`, not this candidate. The provider-reported webhook secret suffix is `SlP0`; the Render secret value was not read, so secret equality is not verified. The Didit compliance profile is `no_profile`; application website/Terms/Privacy/redirect metadata are blank and require genuine owner-provided legal details.
- Render contains the existing Didit environment-variable names, but values were not read or changed: `DIDIT_API_KEY`, `DIDIT_API_URL`, `DIDIT_APPLICATION_ID`, `DIDIT_ENVIRONMENT`, `DIDIT_WEBHOOK_SECRET`, `DIDIT_WORKFLOW_ID`, `KYC_DOCUMENT_FINGERPRINT_SECRET`, `NEXT_PUBLIC_SITE_URL`, `NEXT_PUBLIC_APP_URL`, and `WAYONES_DISABLE_DIDIT_KYC`. New required gate `DIDIT_RESPONSE_MINIMIZATION_CONFIRMED` is not present; leave it false/unset until the provider allow-list is published and a signed sandbox decision verifies the returned fields.

## 7. Interlocks and actions not taken

- `PRODUCTION_FUNDS_CAPABILITIES.nonExportableSigner` remains `false`.
- `PRODUCTION_FUNDS_CAPABILITIES.onchainScreening` remains `false`.
- Hosted withdrawal/deposit/sweep/broadcast capabilities remain disabled.
- No production secret, signer key, attestor key, HSM/KMS key, certificate or API credential was generated or installed.
- The only production schema change in this stage was the additive Didit reservation migration; no signer/KYT financial schema, financial settings, deployment, merge, signing request, broadcast, wallet credit or customer-fund movement was changed.
- The active pull request remains draft/unmerged at the time of this report. Rust CI must be checked after the local source commits are pushed.

## Final assessment

**Code integration and local TypeScript/Node hardening: completed for this stage.** The real Rust signer source, independent policy-attestor source, durable Supabase lifecycle adapter, strict withdrawal KYT contract, Litecoin review-only GraphSense adapter and adversarial regression coverage are now in the candidate branch.

**Commercial/mainnet readiness: still blocked.** Independent production hosts, HSM/KMS KEK integrations, actual MPC key ceremony, production PKI, attestor private/public trust keys, live KYT provider coverage (especially Litecoin), migration reconciliation, external Rust CI and independent security/compliance review remain owner/provider prerequisites. Do not enable customer-fund movement until those are independently verified.
