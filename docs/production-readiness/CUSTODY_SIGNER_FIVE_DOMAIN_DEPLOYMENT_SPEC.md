# CUSTODY SIGNER FIVE-INDEPENDENT-TRUST-DOMAIN DEPLOYMENT & REHEARSAL SPECIFICATION

**Branch:** `wayones/mainnet-custody-signer-security-fixes`  
**Important Honesty Notice:** Running 3 `wayones-custody-signer peer` processes and 1 `gateway` process on a single workstation/loopback **does NOT prove physical or administrative separation**. Four containers or four VMs managed by a single cloud account or single host kernel share common compromise domains. The minimum trust topology is **five independently administered domains**: Gateway, Peer 1, Peer 2, Peer 3, and Policy Attestor. The attestor must be separate from all four signer hosts. All multi-host and hardware-backed KMS prerequisites below remain **owner-side infrastructure prerequisites**.

---

## 1. Required Five-Independent-Trust-Domain Topology

| Host / Node Role | Separation Requirement | Secrets & State Stored Here (Exclusive) | Forbidden on This Host |
|---|---|---|---|
| **Gateway Host (`gateway.custody.internal`)** | Dedicated hardened VM/host behind internal mesh; separated from WAYONES web/worker Render runtime and from all 3 Peer hosts. | `CUSTODY_SIGNER_HMAC_SECRET`, `CUSTODY_GATEWAY_ED25519_KEY_FILE`, Gateway mTLS leaf cert/key, Client/Peer CA bundle (`CUSTODY_PEER_CA_CERT_PEM`, `CUSTODY_GATEWAY_TLS_CLIENT_CA_PEM`), `gateway-state.db` on encrypted persistent volume, `CUSTODY_TRUSTED_ATTESTOR_PUBKEYS` (public keys only). | **ZERO** `ShareKek` / KMS share keys, zero `*.sealed.json` shares, zero Policy Attestor Ed25519 private keys, zero Supabase `service_role` keys. |
| **Peer 1 Host (`peer-1.custody.internal`)** | Independent cloud account / bare-metal enclave / HSM-backed KMS domain #1 (distinct SSH/IAM/operator control from Peer 2, Peer 3, Gateway). | `peer-1` Ed25519 RPC key, `peer-1` secp256k1 E2E box privkey, `peer-1.sealed.json` (wrapped by Domain #1 HSM/KMS KEK — **never** raw disk/env in production), `peer1-state.db` (persistent SSD WAL), `peer-1` mTLS cert/key, public `CUSTODY_PEER_DIRECTORY`, `CUSTODY_TRUSTED_GATEWAY_PUBKEY_HEX`, `CUSTODY_TRUSTED_ATTESTOR_PUBKEYS`. | Peer 2 or Peer 3 shares/KEKs, Gateway Ed25519 private key, Policy Attestor private key, direct public internet exposure, PostgreSQL access. |
| **Peer 2 Host (`peer-2.custody.internal`)** | Independent cloud account / bare-metal enclave / HSM-backed KMS domain #2 (distinct IAM/KMS & operator failure domain). | `peer-2` Ed25519/box keys, `peer-2.sealed.json` wrapped by Domain #2 HSM/KMS KEK, `peer2-state.db`, `peer-2` mTLS cert/key, public peer directory & attestor pubkeys. | Peer 1 or Peer 3 shares/KEKs, Gateway private key, Policy Attestor private key. |
| **Peer 3 Host (`peer-3.custody.internal`)** | Independent cloud account / bare-metal enclave / HSM-backed KMS domain #3 (distinct IAM/KMS & operator failure domain). | `peer-3` Ed25519/box keys, `peer-3.sealed.json` wrapped by Domain #3 HSM/KMS KEK, `peer3-state.db`, `peer-3` mTLS cert/key, public peer directory & attestor pubkeys. | Peer 1 or Peer 2 shares/KEKs, Gateway private key, Policy Attestor private key. |
| **Policy Attestor Authority (`attestor.internal`)** | Separated from WAYONES web bundle, worker hosts, Gateway, and Peer hosts. | Isolated Ed25519 Policy Attestor private key (`CUSTODY_POLICY_ATTESTOR_PRIVATE_KEY_HEX` or Cloud KMS/HSM Ed25519 key), read/RPC access strictly limited to querying `onchain_kyt_screenings` + calling `consume_authoritative_custody_approvals(...)`. | Any custody share, KEK, Gateway HMAC secret, or Gateway Ed25519 key. |

---

## 2. Network ACL & Mutual TLS Rules

1. **Ingress Firewall Matrix:**
   - `WAYONES Worker -> Gateway`: TCP `9443` only, restricted by VPC/WireGuard ACL + mTLS client cert pinned in `CUSTODY_GATEWAY_CLIENT_SANS` (`wayones-app.internal`; empty list rejected in `production_mode`).
   - `Gateway -> Peers {1, 2, 3}`: TCP `9443` only, restricted strictly to Gateway egress IP/identity + mTLS client cert pinned by `CUSTODY_EXPECTED_GATEWAY_TLS_SAN=gateway.custody.internal` + Gateway Ed25519 signature + replay nonce.
   - `Gateway` outbound TLS enforces `SanPinningServerCertVerifier`: every Peer endpoint's `https://<host>` must match its configured `expected_tls_san`, AND the presented X.509 leaf SAN is verified directly in Rustls (`CUSTODY_PEER_ENDPOINT_SAN_MISMATCH` / `ApplicationVerificationFailure` on mismatch).
   - `Peers <-> Peers`: Peers do **NOT** expose open lateral signing routes to each other; point-to-point ceremony secrets are encrypted inside `SealedPeerMessage` (ephemeral `k256` ECDH + HKDF-SHA256 + AES-256-GCM + sender Ed25519 signature) relayed as opaque ciphertext.
   - **Zero public ingress** allowed on any Gateway or Peer daemon port.

2. **Persistent Storage & WAL Rules:**
   - Each Peer's `share_dir` and `state_db_path`, plus Gateway's `state_db_path`, must reside on encrypted, snapshot-backed persistent storage (never tmpfs/ephemeral container layers). On restart, `DurableState::open()` executes `retire_interrupted_sessions_on_startup()`.

---

## 3. Mandatory Owner Pre-Production Five-Domain Drill Checklist

Before setting `PRODUCTION_FUNDS_CAPABILITIES.nonExportableSigner = true`, the infrastructure owner must execute and record evidence for all 7 drills across the **five independent trust domains** (Gateway, three peers, and isolated Policy Attestor):

1. **Production Startup Fail-Closed Verification:** Confirm `wayones-custody-signer peer` fails closed with `CUSTODY_PRODUCTION_HSM_KMS_UNPROVISIONED` until the selected real KMS/HSM KEK unsealing provider is integrated and verified.
2. **Five-Domain Distributed DKG & HD Parity Sign-Off:** Run `distributed-dkg` with `CUSTODY_ENV=production` across real `peer-1`, `peer-2`, `peer-3` hosts with the Gateway and Policy Attestor separately administered; confirm bit-for-bit equality between Rust `derive-address` and TS `deriveAllDepositAddressesFromXpubs` (`m/0/{0,1,7,42}`).
3. **Cross-Host Quorum Failover & Zero-Trust Substitution Test:** Stop Peer 2 host -> verify live signing succeeds via `{1, 3}` on testnet (`BTC`, `ETH/BSC`, `TRON`); swap Peer 2's cert into Peer 1's endpoint -> verify `SanPinningServerCertVerifier` rejects TLS handshake.
4. **Controlled Lost-Peer Recovery (`distributed-repair` + RefreshComplete):** Wipe Peer 2 host disk/share -> reprovision fresh Peer 2 host + fresh HSM KEK #2 -> run `distributed-repair` (`helpers = 1,3`) -> verify `pk` unchanged and post-repair `{1, 2}` signing succeeds.
5. **Routine Proactive Share Refresh (`distributed-refresh`):** Execute across all 3 hosts -> confirm `pk` and deposit addresses remain identical while prior-epoch share combinations fail.
6. **Gateway & Peer Crash/Replay Drills:** Terminate Gateway after returning signed envelope -> confirm retry returns exact `rawSignedTxHex`/`txHash`; terminate Peer mid-Round 2 -> confirm startup WAL retires session cleanly (`CUSTODY_PEER_SESSION_INTERRUPTED_RETIRED`); test Supabase stale `RESERVED` retirement via `retire_interrupted_custody_signer_operations()` + clean reauthorization.
7. **Isolated Attestor & Revocation Drill:** Confirm worker/caller forged `totpVerified` / unapproved ops fail fail-closed with `POLICY_ATTESTOR_AUTHORITATIVE_APPROVALS_INSUFFICIENT`; revoke an `attestationId` via `CUSTODY_REVOKED_ATTESTATIONS` and an admin approval via `revoke_authoritative_custody_approval(...)`.

## 4. Free-tier feasibility and implementation boundary (2026-12-22)

The project's free-only hosting constraint cannot currently satisfy this topology. Render Free is a single public web service in the verified account, sleeps when idle, has ephemeral filesystem storage and no private-service network; it is not suitable for the durable isolated Gateway or any of the three signer peers. Supabase Free supplies application database services, not five independent compute/key-custody domains or a hardware-backed share KEK. A single Windows TPM is at most one local peer-domain candidate and cannot provide the other independent peers, Gateway, Attestor, HA, or recovery.

The Rust implementation deliberately does not have a production KMS/HSM provider: in main.rs, production sets ShareKeyProtectionMode::ExternalKmsOrHsmUnprovisioned; PeerDaemonConfig::validate() then returns CUSTODY_PRODUCTION_HSM_KMS_UNPROVISIONED unconditionally. CUSTODY_KMS_KEK_ID has no Rust runtime reference; it is not a working signer KMS integration. The Rust signer has no PKCS#11, TPM, AWS/GCP/Azure KMS client dependency in Cargo.toml. The Node Policy Attestor currently loads its Ed25519 private key from CUSTODY_POLICY_ATTESTOR_PRIVATE_KEY_HEX or a protected file and signs in-process; it has no HSM-backed Ed25519 provider adapter.

Therefore there is no honest owner-only list of four environment variables that can make the current signer production-ready. CUSTODY_SIGNER_ENDPOINT, CUSTODY_SIGNER_HMAC_SECRET, CUSTODY_SIGNER_KEY_ID, and CUSTODY_KMS_KEK_ID alone cannot provision or activate it. Do not enter placeholder values, do not set nonExportableSigner=true, and do not weaken the production validation. The minimum implementation work before ceremony is: (a) select a real HSM/KMS interface and per-peer identity model; (b) implement vendor-backed KEK unwrap/seal with key policy, audit, rotation and attestation; (c) implement an HSM-backed Policy Attestor Ed25519 signing interface; (d) deploy five independently administered trust domains with durable state and internal network controls; (e) complete the seven testnet/recovery drills and independent security review.
