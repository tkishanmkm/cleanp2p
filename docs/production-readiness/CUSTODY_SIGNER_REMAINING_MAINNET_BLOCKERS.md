# CUSTODY SIGNER REMAINING MAINNET BLOCKERS

**Branch:** `wayones/mainnet-custody-signer-security-fixes`  
**Mandatory Interlocks Preserved Closed:**
- `PRODUCTION_FUNDS_CAPABILITIES.nonExportableSigner = false` (`src/lib/security/production-funds-readiness.ts`)
- `PRODUCTION_FUNDS_CAPABILITIES.onchainScreening = false` (`src/lib/security/production-funds-readiness.ts`)
- Live Litecoin (`LTC`) custody signing & screening remain disabled.

All identified code-level security defects in `wayones-custody-signer`, the TypeScript policy attestor/durable store, and custody database migrations have been fixed and verified locally. However, passing local tests and local multi-process tests does **NOT** establish mainnet custody readiness. The following owner-side infrastructure, credential, compliance, database, and external assurance blockers remain open:

---

## 1. Independent 4-Failure-Domain Physical Hosts (Owner Infrastructure Prerequisite)
- **Status:** Verified across independent local OS processes on a single Windows workstation; **NOT verified across independent physical or administrative failure domains**.
- **Required:** Deploy `gateway`, `peer-1`, `peer-2`, `peer-3`, and `attestor` across separated accounts/VPCs/physical hosts strictly per [CUSTODY_SIGNER_FOUR_DOMAIN_DEPLOYMENT_SPEC.md](./CUSTODY_SIGNER_FOUR_DOMAIN_DEPLOYMENT_SPEC.md) (ephemeral Render containers or colocated containers on one host remain strictly disqualified), and execute all 7 live multi-host drills listed in that spec.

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
- **Required:** Verify commercial `KYT_SCREENING_API_KEY`, PublicAML endpoint terms/coverage (without enabling LTC), and honest `SERVER_DB_VERIFIED` trust assumptions before customer funds release.

## 7. Independent Third-Party Cryptographic & Penetration Audit
- **Status:** Pinned `0xCarbon/DKLs23` `v0.6.2` (`beb6d3b066f870421e1707a22bd400b735e300d7`), `services/custody-signer`, `SealedPeerMessage`, mTLS transport, and multi-host operations have **not** undergone an independent third-party commercial security audit.
- **Required:** Complete external cryptographic and penetration review before flipping `PRODUCTION_FUNDS_CAPABILITIES.nonExportableSigner = true` or unlocking financial kill switches.
