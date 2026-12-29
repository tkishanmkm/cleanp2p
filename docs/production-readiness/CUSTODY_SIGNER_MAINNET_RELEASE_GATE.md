# WAYONES Production Custody Signer — Mainnet Release Gate Register

**Overall Status:** **SOFTWARE IMPLEMENTATION COMPLETE — MAINNET CUSTODY NOT YET APPROVED. OWNER-SIDE PEER PROVISIONING AND KEY CEREMONY REMAIN REQUIRED.**

| Gate | Requirement | Status | Evidence / Remaining Action |
|---|---|---|---|
| **Gate A** | Open-source 2-of-3 threshold ECDSA engine pinned (`0xCarbon/DKLs23 v0.6.2`, `beb6d3b066f870421e1707a22bd400b735e300d7`, `Apache-2.0 OR MIT`) | **CODE COMPLETE (LOCAL VERIFIED)** | `services/custody-signer/Cargo.toml` + `Cargo.lock` committed; 7/7 release Rust tests passed (`cargo test --release`). |
| **Gate B** | Preserve WAYONES `NonExportableSignerProvider` / `RemoteKmsSignerAdapter` boundary without breaking existing workers/ledger | **CODE COMPLETE (LOCAL VERIFIED)** | `src/lib/custody/non-exportable-signer.ts`, `withdrawalWorker.ts`, `sweeperWorker.ts`, `test:production-hardening` passed. |
| **Gate C** | Deterministic BIP-32 HD wallet compatibility (`m/44'/195'/0'/0/index`, `m/44'/60'/0'/0/index`, `m/84'/0'/0'/0/index`) | **CODE COMPLETE (LOCAL VERIFIED)** | Verified bit-for-bit equality between `deriveAllDepositAddressesFromXpubs` and Rust `derive-address` + child sweep signing (`custody-mainnet-signer-rust-e2e.test.ts`). Note: importing legacy pre-existing private keys without trusted dealer is unsupported by design; fresh DKG ceremony or planned migration required for production addresses. |
| **Gate D** | Durable database & local SQLite WAL replay, idempotency, quorum, & immutable audit | **CODE COMPLETE (LOCAL VERIFIED)** | Migration `20261219100000_custody_signer_durable_state.sql` verified on disposable PG 17 (`rehearsal-mainnet-custody-signer.pg17.mjs`) + gateway/peer SQLite WAL hash chain. |
| **Gate E** | Zero exportable-key fallback & fail-closed release interlock (`nonExportableSigner = false`) | **LOCKED SAFE** | `PRODUCTION_FUNDS_CAPABILITIES.nonExportableSigner === false`, `LTC` blocked at TS + Rust + PG trigger layers. |
| **Gate F** | 3 genuinely independent persistent peer hosts (`peer-1`, `peer-2`, `peer-3`) & separated gateway host | **OWNER ACTION REQUIRED** | Local E2E proves multi-process localhost execution; production requires 3 physically/administratively isolated persistent hosts. |
| **Gate G** | Offline PKI mTLS certificates & independently administered per-peer non-exportable KMS/HSM KEK custody | **BLOCKED — PROVIDER NOT IMPLEMENTED** | mTLS loopback tested with `rcgen`; production CA/leaf certificates, a real KMS/HSM adapter, per-peer provider identities, and independent verification remain required. Local file/env KEKs are forbidden in production. |
| **Gate H** | Production distributed key ceremony & testnet funded rehearsal (`$0` / testnet BTC, ETH/BSC, TRON) | **OWNER ACTION REQUIRED** | Ceremony CLI implemented (`ceremony-dkg`, `ceremony-refresh`, `ceremony-repair`); production ceremony not yet executed. |
| **Gate I** | Owner-side Render env config (`CUSTODY_SIGNER_ENDPOINT`, `CUSTODY_SIGNER_HMAC_SECRET`, `CUSTODY_SIGNER_KEY_ID`, `CUSTODY_SIGNER_DURABLE_STORE=true`) | **OWNER ACTION REQUIRED** | Secrets not set on Render yet. |
| **Gate J** | Complete non-deprecated KYT transaction screening (`onchainScreening = true`) | **OUT OF SCOPE / STILL CLOSED** | `PRODUCTION_FUNDS_CAPABILITIES.onchainScreening` remains `false`; `KYT_SCREENING_API_KEY` not provisioned on Render. |
| **Gate K** | Legacy Vault private-key / mnemonic migration & balance inventory before deletion | **OWNER ACTION REQUIRED** | Legacy keys must remain intact until reconciliation + threshold sweep completes. |
| **Gate L** | Independent third-party security review of `wayones-custody-signer` + pinned `DKLs23 v0.6.2` | **EXTERNAL AUDIT PENDING** | No external cryptography audit exists yet on `0xCarbon/DKLs23 v0.6.2`. |

| **Gate M** | Peer quarantine atomically retires durable signing/ceremony records and removes matching in-memory signing/DKG/refresh sessions before acknowledgement | **CODE COMPLETE (LOCAL VERIFIED)** | See CUSTODY_SIGNER_QUARANTINE_REMEDIATION_20261227.md; 34/34 Rust tests, Clippy, formatting, and release build passed. |

## Key-protection provider clarification (2026-12-29)

**Additional hard gate: production share wrapping remains NO-GO until a real external KMS/HSM adapter is implemented, configured, and independently tested.** The current `ExternalKmsOrHsmUnprovisioned` enum value is an explicit fail-closed marker, not a functioning provider. Do not set it as a deployment workaround.

The following free-tier services are useful for application secrets or encrypted database storage, but do **not** satisfy the signer’s required non-exportable KEK unwrap boundary by themselves:

- **Cloudflare Workers Secrets / Secrets Store:** secret values are injected into Worker runtime code as environment-like values. They are not a remote `wrap`/`unwrap` API that keeps the wrapping key non-exportable from the signer process. A Worker can protect configuration distribution, but must not be represented as an HSM/KMS adapter.
- **Supabase Vault:** encrypts stored values at rest and decrypts them through `vault.decrypted_secrets`; project root-key management is separate from the database, but Vault is a database secret-storage facility, not a signer-facing non-exportable KEK API. Giving the signer access to decrypted values would expose the KEK to that runtime.
- **Environment variables, encrypted files, Cloudflare KV/D1/R2, and SQLite:** none are substitutes for an independently controlled HSM/KMS unwrap operation. Encryption at rest alone does not establish key non-exportability.

Provider acceptance criteria before opening this gate:

1. The signer submits an envelope/key reference and authenticated context to a provider; it never receives raw KEK bytes.
2. Provider identity and policy are bound to the specific peer, key ID, operation, and environment; least-privilege permissions prohibit arbitrary decrypt/export.
3. Key creation, rotation, disablement, audit events, backup/recovery, and compromise response are documented and exercised.
4. Each of the three signer peers has a separately administered provider identity and isolated durable host/failure domain. Three Workers/projects under one owner/account do not alone prove independent custody.
5. Integration tests prove unauthorized identities, wrong peer/key/context, disabled keys, provider outage, and replay all fail closed; no local file/env fallback exists in production.
6. The actual provider plan, free-tier eligibility, quotas, availability, and payment-method requirements are verified before any claim of a zero-budget deployment.

**Current disposition:** no provider has been verified against all criteria under the zero-budget/no-payment-method constraint. Keep `nonExportableSigner=false`, keep production startup fail-closed, and do not enable mainnet withdrawals or automated sweeps. This is a real deployment blocker, not a documentation-only checkbox.

Reference documentation reviewed:
- Cloudflare Workers Secrets: https://developers.cloudflare.com/workers/configuration/secrets/
- Supabase Vault: https://supabase.com/docs/guides/database/vault
## Managed KMS candidate assessment — Cloudflare OIDC to AWS KMS (2026-12-29)

A stronger managed-provider candidate was identified after reviewing the current Cloudflare Workers documentation. This does **not** change the zero-budget release disposition:

- **Cloudflare Workers Federated Credentials (OIDC)** can prove a Worker's identity and call AWS APIs using short-lived AWS credentials. Cloudflare documents that the OIDC JWT and temporary AWS credentials are exchanged, cached, and used outside Worker memory; the Worker invokes the provider through a federated binding. This avoids storing a long-lived AWS access key in the Worker. The feature is documented as Beta; its availability under the exact free-plan/account setup must be confirmed before implementation.
- **AWS KMS** is a genuine managed key service. Customer-managed symmetric KMS keys keep their key material non-exportable from the service. AWS currently prices each customer-managed KMS key at **US$1/month** (prorated), while the free tier covers 20,000 KMS requests/month. The free request tier does not remove the monthly customer-managed key charge. AWS-managed keys have no key-storage charge, but AWS states that customers cannot manage their lifecycle or access permissions; they are not a substitute for a dedicated application KEK under our required peer-specific policy.
- **Cloudflare Secrets Store is not KMS.** It now documents that a stored value cannot be read back through the API/dashboard and can be bound only to an authorized service, but the Workers integration explicitly retrieves the value with `await env.<BINDING>.get()`. A Worker can therefore receive the secret value in its runtime. It is useful for static application secrets, not proof of a non-exportable HSM/KMS wrapping operation.
- **Supabase Vault is not KMS for this purpose.** It stores encrypted values at rest but exposes decrypted values through a database view, so it does not provide the required signer-facing non-exportable KEK operation.

### Candidate architecture if a non-zero budget is later authorized

1. Use AWS KMS symmetric customer-managed keys for envelope encryption; keep the KMS key material inside AWS KMS. Do not use asymmetric KMS operations for this wrapping path.
2. Use one separately administered KMS key and one least-privilege AWS IAM role per signer peer (illustrative floor: **US$3/month for three keys**, before any billable overage or other AWS costs). Bind each role to a distinct Cloudflare Worker identity through OIDC trust conditions; do not put AWS access keys in Worker secrets or peer environment variables.
3. A narrow, peer-specific KMS broker must authorize only the exact peer/key ID and authenticated encryption context. The signer may receive an envelope data-encryption key (DEK) for in-process share decryption; it must never receive or store the KMS key-encryption key (KEK). Bind encryption context to peer ID, custody key ID, envelope version, and purpose; reject missing or mismatched context.
4. The broker endpoint must be authenticated from the peer using the existing peer mTLS identity and a pinned broker identity. It must not become a general-purpose decrypt oracle. Apply strict request schemas, size limits, replay protection, rate limits, audit logging, and per-peer authorization.
5. Integration tests must prove cross-peer decrypt denial, wrong-context denial, key disablement/rotation behavior, replay rejection, provider outage fail-closed behavior, and that no raw KEK is present in process configuration, logs, database, or backup.
6. Verify Cloudflare OIDC binding entitlement and limits, AWS account onboarding/payment requirements, regional support, pricing, and independent account/administrator separation before provisioning. Do not create resources or incur charges without explicit owner-side billing authorization.

**Decision under current owner constraint:** this is a technically plausible near-zero-cost integration path, but it is **not zero-cost** because each customer-managed AWS KMS key has a monthly charge. The 20,000-request free tier does not make the keys free. No provider resources have been created, no credentials have been read, and no production configuration has been changed. Keep Gate G blocked and mainnet signing/sweeps/withdrawals disabled until an acceptable funded provider is actually integrated and verified.

References (official provider documentation):
- Cloudflare Federated Credentials: https://developers.cloudflare.com/workers/configuration/federated-credentials/
- Cloudflare Secrets Store Workers integration: https://developers.cloudflare.com/secrets-store/integrations/workers/
- Cloudflare Secrets Store access control: https://developers.cloudflare.com/secrets-store/access-control/
- AWS KMS pricing: https://aws.amazon.com/kms/pricing/
- AWS KMS FAQ: https://aws.amazon.com/kms/faqs/
- Supabase Vault: https://supabase.com/docs/guides/database/vault

## Authenticated provider contract hardening (2026-12-29)

The signer now has a stricter provider interface contract, but **no production provider implementation is connected**:

- `ShareKekProvider` must return an `AuthenticatedShareKekResponse`; an unsigned metadata-only `ShareKekResponse` is no longer accepted by the common loading helper.
- The helper creates a fresh 32-byte random request nonce and verifies the provider's pinned Ed25519 verification key, exact peer/key/version/purpose binding, nonce, and response freshness before releasing the DEK.
- The Ed25519 signing payload is held in a zeroizing buffer because it contains the DEK bytes. Malformed provider key identifiers are rejected before payload construction.
- Focused local tests cover valid signatures, wrong provider keys, replayed nonces, stale/future timestamps, tampered DEKs, and random nonce generation.

This is protocol hardening only. No provider adapter, provider-key provisioning, envelope unwrap integration, or startup wiring exists yet. Do not mark Gate G complete. The production HSM/KMS gate remains fail-closed and mainnet signing/sweeps/withdrawals remain disabled until a real, independently administered provider is integrated and verified.


## Per-custody-key DEK runtime boundary (2026-12-29)

`PeerDaemonState` now stores a key-scoped map of unwrapped share DEKs rather than one global DEK reused across every custody key. Signing, DKG, refresh, repair, and share-unsealing paths select the DEK by the exact key ID. The new `new_with_share_keks` constructor rejects an empty, missing, or extra key scope. The legacy `new` constructor remains explicitly for local test/development and fans its test DEK across configured keys to preserve existing test harnesses.

The provider contract now also exposes `load_validated_share_keks`, which loads the full configured key set sequentially, verifies each authenticated response against a fresh nonce and pinned provider key, and rejects empty/duplicate scopes without returning a partial map. Focused local tests cover successful multi-key loading and empty/duplicate rejection. This is still a runtime boundary/helper only. The peer startup path does not yet call `ShareKekProvider`, no HTTP/KMS/HSM adapter exists, and no provider identities or wrapped DEKs have been provisioned. Production `PeerDaemonConfig::validate()` still returns `CUSTODY_PRODUCTION_HSM_KMS_UNPROVISIONED`; this fail-closed behavior was not changed. Local RDC verification after this refactor: the 15-test custody signer integration suite passed; `cargo fmt --check`, `cargo clippy --locked --all-targets -- -D warnings`, and `git diff --check` passed. The production provider gate remains blocked.


## HTTPS/mTLS provider transport adapter (2026-12-29)

A concrete `HttpsShareKekProvider` transport adapter now implements the existing `ShareKekProvider` interface:

- Requires an HTTPS endpoint, a configured private CA trust root, and a client identity (mTLS); rejects HTTP, endpoint userinfo/fragments, and missing TLS material before network use.
- Uses rustls-backed reqwest with HTTPS-only mode, no redirects, no proxy inheritance, a 3-second connect timeout, a 10-second overall timeout, and a strict 16 KiB response-body cap (including chunked responses without Content-Length).
- Requires an application/json response and parses only the expected peer/key/version/purpose, issue timestamp, echoed nonce, provider signature, and DEK fields. Provider errors and transport failures return stable generic error codes; response bodies are never logged.
- Holds the raw response buffer, nonce/signature decode buffers, and DEK hex string in zeroizing containers. The DEK is moved into the existing zeroizing `ShareKek` type.
- The adapter does not trust transport success as response authentication. The common loader still verifies the provider Ed25519 signature against a separately pinned public key, plus exact scope, nonce, and freshness.
- Local unit tests reject non-HTTPS endpoints, absent mTLS material, endpoint userinfo, and fragments.

**Critical limitations / production gate unchanged:** this is a transport client, not a KMS/HSM. It does not implement the remote broker, prove that the broker performs a non-exportable KMS unwrap, provision provider signing identities, authenticate provider authorization policy, or wire peer startup to the provider. It has not been exercised against a live mTLS provider. Do not configure it as production-ready, do not bypass `CUSTODY_PRODUCTION_HSM_KMS_UNPROVISIONED`, and do not enable mainnet signing, sweeps, or withdrawals based on this adapter alone.


## Server-side broker policy contract (2026-12-29)

Added a server-side broker orchestration boundary in `share_store::provider_broker`:

- `PeerCertificateRoster` requires exactly three distinct, non-zero SHA-256 mTLS leaf-certificate fingerprints and binds each fingerprint to one fixed peer index. Authorization uses constant-time fingerprint comparison.
- `NonExportableShareKekBackend` is the only DEK-unwrapping boundary. Its production implementation must use a non-exportable managed KMS/HSM key and bind peer index, custody key ID, envelope version, and purpose in the provider's cryptographic context.
- `ProtectedProviderResponseSigner` is a separate protected signing-key boundary. The signing key must not be exportable to the broker application.
- `DurableProviderNonceStore` requires an atomic persistent claim before any unwrap, preventing a repeated (peer, nonce) request from triggering a second unwrap.
- `issue_authenticated_share_kek` enforces certificate-to-peer authorization, rejects zero nonces and unsafe nonce lifetimes, claims the nonce before unwrap, then signs the response using the same canonical payload verified by signer peers.
- RDC unit tests cover exact peer certificate authorization, complete/distinct peer roster requirements, successful signed response verification, replay rejection, and certificate mismatch rejection.

**Not deployable as a broker yet:** these are deliberately abstract interfaces; there is no concrete KMS/HSM backend, protected response signer, durable nonce-store adapter, HTTP server route, or provider deployment. The tests use software-only fixtures and prove the policy orchestration contract—not production key custody. Production signer startup and the mainnet release gate remain blocked.


### Durable broker nonce replay store (2026-12-29)

Implemented `SqliteProviderNonceStore` as a concrete `DurableProviderNonceStore` adapter:

- Uses a persistent SQLite file, WAL mode, `synchronous=FULL`, and a primary key over `(peer_index, nonce)`.
- Claims execute under an IMMEDIATE transaction, delete expired claims, then insert-or-ignore; the unique constraint prevents replay across independent store connections/processes sharing the database.
- Rejects invalid peer indexes, already-expired claims, clock failures, and database errors with stable fail-closed codes.
- Local tests verify duplicate rejection across two independent SQLite connections, peer isolation, and invalid/expired claim rejection.

The broker policy layer now has a concrete durable replay-store implementation, but still has no production KMS/HSM unwrap backend, protected response-signing adapter, live mTLS HTTP endpoint, or deployed broker. Do not mistake the SQLite nonce store for key protection.


### Protected broker signer identity pin (2026-12-29)

The broker policy now requires an explicit PinnedProviderSignerIdentity containing both a stable signing-key version ID and the corresponding Ed25519 public verification key. Construction rejects malformed IDs and invalid Ed25519 public keys. Before nonce consumption or any DEK unwrap, the broker compares the configured key ID and public-key bytes (constant-time for the key bytes) against the protected signer adapter's reported identity. This prevents a replacement signer from presenting the expected key ID while using a different signing key.

RDC verification on the authorized workstation: all 65 Rust library tests passed; all-target Clippy with warnings denied passed; formatting check and git diff --check passed. The broker signer remains an abstract protected-key interface: no production KMS/HSM signing implementation or live broker deployment exists, so Gate G remains blocked and mainnet signing/sweeps/withdrawals remain disabled.

## Cloudflare/Supabase zero-budget peer-host assessment (2026-12-29)

The current provider documentation confirms that Cloudflare Durable Objects are available on Workers Free, but this does not qualify them as three production custody peers:

- Workers Free permits SQLite-backed Durable Objects only. The published free allocation is 100,000 Durable Object requests/day, 13,000 GB-s/day, 5 million SQLite rows read/day, and 100,000 rows written/day. Workers Free invocations have a 10 ms CPU limit. These quotas can stop requests/objects when exhausted; they are not an always-available signer SLA.
- Durable Objects are hosted within the account's Cloudflare trust boundary. Three namespaces, objects, or Worker projects controlled by one account/administrator do not establish three independently administered custody domains, nor do they provide a non-exportable HSM/KMS key-unwrapping API.
- Supabase Free is capped at 500 MB per project and pauses projects after a week of low activity; it is suitable for application persistence within limits, not a dependable always-on signer host.

**Decision:** Cloudflare Workers/SQLite Durable Objects may be used for non-secret coordination, transport, and replay metadata if quotas and failure handling are tested. They must not be represented as independent MPC peers or a KMS/HSM. Do not deploy custody shares or production signing authority there as a zero-cost workaround. The current $0/no-payment-method constraint still has no verified provider solution meeting Gate G. Keep the production fail-closed guard and all mainnet sweep/withdrawal capabilities disabled.

Official references reviewed 2026-12-29:
- https://developers.cloudflare.com/durable-objects/platform/pricing/
- https://developers.cloudflare.com/durable-objects/platform/limits/
- https://developers.cloudflare.com/workers/platform/limits/
- https://supabase.com/docs/guides/platform/free-project-pausing
- https://supabase.com/pricing
## Broker request freshness enforcement

The share-DEK broker now checks its own system clock before claiming a request nonce or invoking the KMS/HSM unwrap backend. The broker rejects `issued_at_unix` values more than 60 seconds in the past or future (`CUSTODY_BROKER_ISSUED_AT_OUT_OF_RANGE`). This prevents a caller-controlled timestamp from extending nonce retention or creating an accepted response with an arbitrary issue time. The clock must be synchronized on every broker host; the freshness check is defense-in-depth, not a substitute for NTP/clock monitoring.

## Production broker implementation inventory (verified 2026-12-29)

The broker code currently provides policy interfaces and supporting transport/replay primitives, not a deployable production KMS service:

- `NonExportableShareKekBackend` and `ProtectedProviderResponseSigner` are interfaces. Repository search finds test-only implementations; no production KMS/HSM adapter is wired.
- `issue_authenticated_share_kek` is broker orchestration logic but has no production HTTP handler or service bootstrap calling it.
- `SqliteProviderNonceStore` is a durable replay store. It does not protect or unwrap share KEKs and must not be confused with a KMS.
- `HttpsShareKekProvider` is a signer-side mTLS client, not the broker-side KMS implementation.
- `PeerDaemonConfig::validate` explicitly rejects production startup with `CUSTODY_PRODUCTION_HSM_KMS_UNPROVISIONED` after checking the other required production settings. The custody signer integration test asserts this fail-closed behavior.

**Release consequence:** the broker server is not deployable for production custody yet. The next implementation boundary is a real managed-HSM/KMS adapter plus protected response-signing adapter, followed by an authenticated service handler, independent peer provisioning, and a production key ceremony. Until then, keep production startup and funds movement disabled. Do not replace this gate with software KEKs or environment-stored private keys.


## Managed HSM free-tier feasibility check (2026-12-29)

A provider review found one technically promising Always Free HSM offer, but it is not usable under the project's explicit no-payment-method constraint:

- **Oracle Cloud Infrastructure Vault:** Oracle documents 20 Always Free HSM-protected key versions per tenancy. OCI Vault supports AES encrypt/decrypt and RSA/ECDSA signing operations, so its API surface is a plausible candidate for a future KEK unwrap and protected response-signing adapter. However, Oracle's India Free Tier FAQ and signup instructions require credit/debit card information for identity/payment verification. Therefore OCI is **not an eligible $0/no-card deployment option** for this project. Do not create duplicate accounts to work around the one-account rule.
- **AWS KMS:** customer-managed keys cost USD $1 per key per month. The free request allowance does not make customer-managed key storage free, and asymmetric cryptographic operations are excluded from the free request tier. This does not meet the zero-budget requirement.
- **Google Cloud KMS:** Google requires an active Cloud Billing account to use Cloud KMS. The published Always Free operation allowance is limited to qualifying usage (including Autokey-created key versions); it is not evidence that an HSM-backed custody deployment can be operated without billing setup or any risk of charges. Do not treat it as a verified no-card solution.
- **Cloudflare Worker Secrets:** Cloudflare documents secrets as values passed to the Worker as environment bindings. They are suitable for application credentials, but are not an API for non-exportable HSM key operations and do not satisfy the broker's KEK unwrap or protected signing requirements.

**Decision:** no reviewed provider is verified to satisfy all three constraints simultaneously: (1) non-exportable managed HSM/KMS operations required by the broker, (2) no payment method or billing commitment, and (3) zero ongoing cost. OCI is the closest technical candidate, but its mandatory card verification excludes it for this deployment. Keep the production KMS/HSM gate closed; do not downgrade to Worker secrets, software-held keys, or a single shared server key.

Official references reviewed 2026-12-29:
- https://www.oracle.com/in/cloud/free/faq/
- https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm
- https://docs.oracle.com/en-us/iaas/Content/KeyManagement/Tasks/usingkeys_topic-To_decrypt_data_by_using_your_Vault_master_encryption_key.htm
- https://docs.oracle.com/en-us/iaas/Content/KeyManagement/Tasks/usingkeys_topic-To_sign_data_by_using_your_Vault_master_encryption_key.htm
- https://aws.amazon.com/kms/pricing/
- https://cloud.google.com/kms/pricing
- https://cloud.google.com/docs/free
- https://developers.cloudflare.com/workers/configuration/secrets/
