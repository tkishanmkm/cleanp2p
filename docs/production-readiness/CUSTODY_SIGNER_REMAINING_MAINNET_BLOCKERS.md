# CUSTODY SIGNER REMAINING MAINNET BLOCKERS

**Branch:** `wayones/mainnet-custody-signer-security-fixes`  
**Mandatory Interlocks Preserved Closed:**
- `PRODUCTION_FUNDS_CAPABILITIES.nonExportableSigner = false` (`src/lib/security/production-funds-readiness.ts`)
- `PRODUCTION_FUNDS_CAPABILITIES.onchainScreening = false` (`src/lib/security/production-funds-readiness.ts`)
- Live Litecoin (`LTC`) custody signing & screening remain disabled.

All identified code-level security defects in `wayones-custody-signer`, the TypeScript policy attestor/durable store, and custody database migrations have been fixed and verified locally. However, passing local tests and local multi-process tests does **NOT** establish mainnet custody readiness. The following owner-side infrastructure, credential, compliance, database, and external assurance blockers remain open:

---

## 1. Five Independent Trust Domains (Owner Infrastructure Prerequisite)
- **Status:** Verified across independent local OS processes on a single Windows workstation; **NOT verified across independent physical or administrative failure domains**.
- **Required:** Deploy `gateway`, `peer-1`, `peer-2`, `peer-3`, and `attestor` across five independently administered trust domains (attestor separated from all four signer hosts) strictly per [CUSTODY_SIGNER_FIVE_DOMAIN_DEPLOYMENT_SPEC.md](./CUSTODY_SIGNER_FIVE_DOMAIN_DEPLOYMENT_SPEC.md) (ephemeral Render containers or colocated containers on one host remain strictly disqualified), and execute all 7 live multi-host drills listed in that spec.

## 2. Hardware-Backed KMS / HSM KEK Protection (`CUSTODY_PRODUCTION_HSM_KMS_UNPROVISIONED`)
- **Status:** `ShareKeyProtectionMode` (`services/custody-signer/src/share_store/mod.rs`) and `PeerDaemonConfig::validate()` (`src/config.rs`) explicitly **fail closed** in `production_mode`: file/env KEKs are rejected (`CUSTODY_PRODUCTION_FILE_OR_ENV_KEK_FORBIDDEN`) and unprovisioned HSM/KMS integration aborts startup (`CUSTODY_PRODUCTION_HSM_KMS_UNPROVISIONED`).
- **Required:** Provision isolated hardware HSM or Cloud KMS domains per peer host, implement vendor-verified envelope unsealing for `ShareKeyProtectionMode`, run distributed DKG across those hosts, and verify host-isolated backups/recovery drills.

## 3. Production Internal PKI / mTLS & Network ACLs
- **Status:** Enforced in Rust (`SanPinningServerCertVerifier`, `expected_client_sans`, `expected_gateway_tls_san`), tested locally with synthetic `rcgen` X.509 certs.
- **Required:** Provision production internal CA + short-lived role-scoped leaf certs (`gateway.custody.internal`, `peer-1..3.custody.internal`, `wayones-app.internal`), distinct Ed25519/box keys, and firewall ACLs blocking lateral peer-to-peer spoofing and peer-to-database access.

## 4. Isolated Policy-Attestor Service Provisioning
- **Status:** DB-backed authoritative approval table/RPCs (`20261219120000`), admin route (`src/app/api/admin/custody/approvals/route.ts`), 24-field KYT binding, and `issueServerVerifiedPolicyAuthorization` are implemented and verified locally, but **no live isolated policy-attestor daemon/HSM is deployed**.
- **Required:** Deploy an isolated owner-controlled policy-attestor process/HSM holding the Ed25519 attestor private key separately from the web app, worker bundle, and custody peer hosts, and register its public key (`CUSTODY_TRUSTED_ATTESTOR_PUBKEYS`) across Gateway and Peers.

## 5. Live Supabase Production Migration Reconciliation
- **Status:** `20261219100000`, `20261219110000`, `20261219120000`, and `supabase/rollbacks/20261219110000_120000_custody_rollback.sql` verified in disposable **PostgreSQL 17**, **NOT applied to live Supabase (`eaiwgfxoiwxepinvcykg`)**.
- **Required:** Reconcile production migration drift safely after verified external backup/restore drills before applying custody migrations, and preserve legacy custody vault access until an audited address/UTXO/balance reconciliation confirms zero unrecovered legacy balances.

## 6. External PublicAML Commercial KYT Readiness
- **Status:** `PRODUCTION_FUNDS_CAPABILITIES.onchainScreening` remains `false`.
- **Required:** Verify PublicAML v2 live coverage/terms and a clean end-to-end screen; its API key is optional (free Basic Key only increases throughput), not a hard prerequisite. Confirm the lack of contractual SLA is acceptable; keep LTC disabled because Didit managed screening is not free recurring. Preserve honest `SERVER_DB_VERIFIED` trust assumptions.

## 7. Independent Third-Party Cryptographic & Penetration Audit
- **Status:** Pinned `0xCarbon/DKLs23` `v0.6.2` (`beb6d3b066f870421e1707a22bd400b735e300d7`), `services/custody-signer`, `SealedPeerMessage`, mTLS transport, and multi-host operations have **not** undergone an independent third-party commercial security audit.
- **Required:** Complete external cryptographic and penetration review before flipping `PRODUCTION_FUNDS_CAPABILITIES.nonExportableSigner = true` or unlocking financial kill switches.


## Interim custody signer state-write lock — candidate only, not yet applied (2026-12-20)

The live pre-RPC production table public.custody_signer_operations is postgres-owned, RLS and FORCE RLS enabled, service-role-only policy, and has zero rows. Its status default is 'SIGNED'::text, and its current status constraint permits only terminal statuses SIGNED/BROADCASTED/CONFIRMED/REJECTED/FAILED. The durable audit table and reservation/outcome/recovery RPCs do not exist in production. The full future RPC-only migration 20261220240000 cannot safely be applied until the missing durable schema and functions are installed.

A narrow interim candidate migration is supabase/migrations/20261220122213_revoke_direct_custody_signer_table_writes.sql. It:
- Requires the exact pre-RPC schema, postgres ownership, RLS + FORCE RLS, expected service-only policy, terminal-only status constraint and SIGNED default.
- Requires the operations table to remain empty, service-role SELECT to be present, and durable audit/RPC schema to remain absent.
- Rejects independently granted column-level writes before mutating privileges.
- Revokes direct INSERT/UPDATE/DELETE/TRUNCATE/REFERENCES/TRIGGER on the operations table from PUBLIC, anon, authenticated and service_role; preserves service_role SELECT for diagnostics.
- Does not modify status default, status constraint, rows, RLS policy, audit/approval state, feature flags or worker schedules.
- Runs transactional preflight and postflight checks; the postflight ensures service_role is read-only and browser roles have no table access.

The TypeScript durable signer store already uses only reserve_custody_signer_operation_v2, record_custody_signer_outcome, and retire_interrupted_custody_signer_operations; it does not directly write the table. These RPCs are absent in live production and the signer release flag remains false, so the interim lock is a deliberate temporary read-only state until the complete database-owned state machine is installed.

Static contracts pass 3/3. The disposable PG17 test is registered in npm run test:pg17; the static test is registered in npm run test:production-hardening. The local PG17 test was skipped because the current Windows identity is an administrator; no safety guard was bypassed. **The interim migration has not been applied in production. Do not treat the direct-write grant as removed until exact hosted PG17 validation and live postflight are complete.**


## Current custody status correction — 2026-12-20

The interim custody signer direct-write lock has now been applied in production as migration 20261220122213 and independently verified. The earlier interim-candidate sections in this report are superseded: service_role is now SELECT-only on the empty pre-RPC operations table. The secure durable reservation/outcome/recovery RPCs and immutable audit schema remain missing, so custody is still unavailable and the signer must remain disabled. Current migration crosswalk is 688 local / 379 production with 348 exact matches and 202 local-only migrations still unclassified.

## 8. 2026-12-22 implementation boundary and free-tier decision

A direct source audit confirms there is no production KMS/HSM provider in the Rust signer. main.rs forces ExternalKmsOrHsmUnprovisioned in production and PeerDaemonConfig::validate() unconditionally returns CUSTODY_PRODUCTION_HSM_KMS_UNPROVISIONED. CUSTODY_KMS_KEK_ID has no Rust runtime reference; adding it to Render does not connect a KMS. No PKCS#11, TPM, or cloud KMS client is included in the signer Cargo dependencies.

The isolated Policy Attestor also remains software-key based: src/attestor.ts reads its Ed25519 private seed from an environment variable or protected file and PolicyAttestorServerService derives the public key and signs in-process. It has no hardware-backed Ed25519 provider. This is a separate unresolved key-custody issue.

The verified free-tier topology cannot host the required five independent durable domains. Render Free is a single sleeping, ephemeral public web service without private-service networking; Supabase Free is not an HSM/KMS or isolated compute platform. The connected Windows TPM is one potential local peer only and does not solve quorum, independent failure domains, Gateway, Attestor or recovery. Under the free-only constraint there is no currently verified deployment path to production custody.

Do not treat the four Render variables (CUSTODY_SIGNER_ENDPOINT, CUSTODY_SIGNER_HMAC_SECRET, CUSTODY_SIGNER_KEY_ID, CUSTODY_KMS_KEK_ID) as sufficient. They are endpoint/auth/config identifiers, not a provisioned MPC cluster or hardware key custody. Keep the Rust production refusal and both financial release flags false.
