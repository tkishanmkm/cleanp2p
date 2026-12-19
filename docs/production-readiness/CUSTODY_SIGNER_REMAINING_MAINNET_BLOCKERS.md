# CUSTODY SIGNER REMAINING MAINNET BLOCKERS

**Branch:** `wayones/mainnet-custody-signer-security-fixes`  
**Mandatory Interlocks Preserved Closed:**
- `PRODUCTION_FUNDS_CAPABILITIES.nonExportableSigner = false` (`src/lib/security/production-funds-readiness.ts`)
- `PRODUCTION_FUNDS_CAPABILITIES.onchainScreening = false` (`src/lib/security/production-funds-readiness.ts`)
- Live Litecoin (`LTC`) custody signing & screening remain disabled.

Passing local and local multi-process tests does **NOT** establish mainnet custody readiness. The following external infrastructure, provisioning, compliance, and independent assurance blockers remain unresolved and prevent enabling real customer-fund signing or withdrawals:

---

## 1. Independent Physical Hosts & Hardware-Backed Custody Key Protection (Owner Provisioning Required)
- **Status:** Verified across independent local OS processes on one Windows workstation; **NOT verified across independent physical hosts**.
- **Required:**
  - Deploy `peer-1`, `peer-2`, `peer-3`, and `gateway` on **4 separate physical/administrative failure domains** (separate accounts/VPCs/bare-metal HSM environments; ephemeral Render filesystems or colocated containers on one host are unacceptable).
  - Provision hardware HSM / Cloud KMS-sealed KEKs (`CUSTODY_PEER_KEK_FILE`) isolated per peer host so no single operator or host accesses 2 KEKs or 2 sealed shares.
  - Execute full live multi-host distributed DKG ceremony, address derivation parity sign-off, quarterly `distributed-refresh`, and lost-peer `distributed-repair` + `$0` / testnet signing drills.

## 2. Production Internal PKI / mTLS & Network ACLs (Owner Provisioning Required)
- **Status:** Verified locally with synthetic `rcgen` X.509 certificates over loopback mTLS sockets.
- **Required:**
  - Provision production internal CA + short-lived role-scoped X.509 leaf certs (`gateway.custody.internal`, `peer-1..3.custody.internal`, `wayones-app.internal`) + unique per-service Ed25519 keys (`CUSTODY_GATEWAY_ED25519_KEY_*`, `CUSTODY_PEER_ED25519_KEY_*`) and secp256k1 box keys (`CUSTODY_PEER_BOX_PRIVKEY_*`).
  - Enforce network firewall rules blocking direct peer-to-peer lateral impersonation or peer access from public/application subnets, and keeping peer hosts isolated from PostgreSQL/Supabase.

## 3. Isolated Policy-Attestor Service Provisioning (Owner Provisioning Required)
- **Status:** Attestor contract (`PolicyAuthorizationPayload` / `SignedPolicyAuthorization`), verification (`verify_signed_policy_authorization`), and DB-backed issuer (`issueServerVerifiedPolicyAuthorization`) implemented and tested locally, but **no live isolated policy-attestor daemon/HSM is deployed**.
- **Required:** Deploy an isolated owner-controlled policy-attestation service holding the Ed25519 attestor key separately from the web app, worker process, and peer hosts, and register its public key (`CUSTODY_TRUSTED_ATTESTOR_PUBKEYS`) on Gateway and Peers.

## 4. External KYT & PublicAML Commercial Readiness (External Blockers Remain)
- **Status:** `PRODUCTION_FUNDS_CAPABILITIES.onchainScreening` remains `false`.
- **Required:**
  - `KYT_SCREENING_API_KEY` and commercial license/quotas on Render must be verified.
  - PublicAML's transaction-level screening endpoint status (`/v1/tx-enrich` deprecation behavior), LTC exclusion/coverage decision, and honest lack of PublicAML provider-signed responses must remain explicitly resolved per Stage 6/7 KYT findings before customer deposits or withdrawals are released.

## 5. Production Database Schema Reconciliation & Operational Preconditions
- **Status:** `20261219100000_custody_signer_durable_state.sql` and `20261219110000_custody_signer_strict_recovery.sql` verified in disposable **PostgreSQL 17**, **NOT applied to live Supabase (`eaiwgfxoiwxepinvcykg`)**.
- **Required:**
  - Reconcile full production migration drift safely after verified external backup & restore drills before applying `custody_signer_operations` migrations.
  - Keep legacy exportable Vault/Render custody keys until an audited address/UTXO/balance reconciliation confirms zero legacy sweep balances remain.

## 6. Independent Third-Party Cryptographic & Security Audit (External Audit Required)
- **Status:** `0xCarbon/DKLs23` `v0.6.2` (`beb6d3b066f870421e1707a22bd400b735e300d7`) and `services/custody-signer` have **not** undergone an external third-party cryptographic and penetration audit for WAYONES' commercial deployment.
- **Required:** Obtain an independent external security audit covering `wayones-custody-signer`, its mTLS/Ed25519 transport, P2P `SealedPeerMessage` construction, DKLs23 integration, and multi-host operations prior to enabling `nonExportableSigner = true`.
