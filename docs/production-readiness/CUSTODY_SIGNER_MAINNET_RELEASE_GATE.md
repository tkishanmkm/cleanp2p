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
