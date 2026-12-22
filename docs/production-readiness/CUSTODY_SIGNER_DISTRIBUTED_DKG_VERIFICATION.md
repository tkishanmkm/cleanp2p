# CUSTODY SIGNER DISTRIBUTED DKG VERIFICATION

**Branch:** `wayones/mainnet-custody-signer-security-fixes`  
**Cryptographic Engine:** Pinned `0xCarbon/DKLs23` `v0.6.2` (`beb6d3b066f870421e1707a22bd400b735e300d7`, `Apache-2.0 OR MIT`)

---

## 1. Defects Identified & Closures Applied

| Item | Detail |
|---|---|
| **Source Files** | `services/custody-signer/src/main.rs`, `services/custody-signer/src/mpc/mod.rs`, `services/custody-signer/src/peer/mod.rs`, `services/custody-signer/src/transport/mod.rs`, `services/custody-signer/src/share_store/mod.rs`, `services/custody-signer/src/config.rs` |
| **Original & Closure Defects** | (1) Single-process `ceremony-dkg`/`ceremony-refresh`/`ceremony-repair` previously consolidated all party shares and accepted secret KEKs on the command line. (2) During final closure, ceremony commands also lacked shared production validation (`validate_ceremony_environment`), duplicate peer index/key/SAN rejection, and explicit separation between local file/env test KEKs and external HSM/KMS key protection (`ShareKeyProtectionMode`). |
| **Remediation** | Implemented `distributed-dkg`, `distributed-refresh`, and `distributed-repair` over `/peer/dkg/phase1..4`, `/peer/refresh/phase1..4`, `/peer/repair/term`, and `/peer/repair/assemble` across independent `wayones-custody-signer peer` daemons using `SealedPeerMessage` E2E encryption (`k256` ECDH + HKDF-SHA256 + AES-256-GCM + sender Ed25519 signature). Added `parse_kv_map` / `parse_peer_endpoints` / `validate_peer_endpoint_set` / `validate_ceremony_environment` so ceremony CLI commands reject HTTP peer URLs, missing peer CA or client identity material, endpoint/SAN mismatches, and duplicate peer indices/keys/SANs in production mode. Added `ShareKeyProtectionMode` (`LocalTestFileOrEnv` vs `ExternalKmsOrHsmUnprovisioned`) so `PeerDaemonConfig::validate()` rejects file/env KEKs in `production_mode` (`CUSTODY_PRODUCTION_FILE_OR_ENV_KEK_FORBIDDEN`) and fails closed (`CUSTODY_PRODUCTION_HSM_KMS_UNPROVISIONED`) until real KMS/HSM wrapping is integrated. |
| **Verification Scope** | **Locally implemented** & **tested across independent local OS processes and loopback mTLS**; **NOT yet deployed or verified across 4 independent physical hosts**. |

---

## 2. Protocol Flow & Zero-Coordinator-Privilege Properties

1. **Distributed DKG (`coordinate_distributed_dkg` -> `/peer/dkg/phase1..4`):**
   - Each `PeerDaemonState` generates its own `DkgSession<Secp256k1>` fragment inside its own process, seals point-to-point init zero-share / multiplication messages to the target peer's `box_pubkey_hex` (`SealedPeerMessage`), and seals only its resulting `Party` share locally via `ShareKek`.
   - The coordinator (`distributed-dkg`) collects only public packages (`PublicKeyPackage`, `pk_hex`, `chain_code_hex`, `account_xpub`, `account_zpub`, root addresses) and fails closed on any peer public-key disagreement.
2. **Distributed Share Refresh & Lost-Peer Repair (`coordinate_distributed_refresh`, `coordinate_distributed_repair`):**
   - Rotates polynomial shares, OT gadgets, and zero-share seeds while keeping `pk` and `chain_code` invariant; lost-peer repair seals `RepairTerm` shares directly to the replacement peer's `box_pubkey_hex` and runs a 3-peer refresh immediately afterward.
3. **HD Derivation Parity Preserved:**
   - Unhardened child derivation (`m/0/{index}`) matches bit-for-bit between Rust `wayones-custody-signer derive-address` and TypeScript `deriveAllDepositAddressesFromXpubs` (`src/lib/crypto/hd-derivation.ts`).
4. **Payload Bound Sizing:**
   - `MAX_PEER_MESSAGE_BYTES` in `transport/mod.rs` and Axum `DefaultBodyLimit::max(MAX_PEER_MESSAGE_BYTES)` in `peer/mod.rs` remain `4 * 1024 * 1024` (4 MiB), rejecting oversized requests (`413 PAYLOAD_TOO_LARGE`) while permitting DKLs23 OT/ZK HTTP payloads.

---

## 3. Observed Test & Verification Results

| Test / Suite | Scope | Observed Outcome |
|---|---|---|
| `cargo test --release --manifest-path services\custody-signer\Cargo.toml` | Rust unit, DKG, refresh, repair, P2P `SealedPeerMessage`, BIP-32, mTLS & config rejection | **11 passed, 0 failed** (11.35s) — includes `test_distributed_dkg_refresh_repair_and_p2p_e2e_isolation`, `test_dkg_2of3_quorums_refresh_and_repair_recovery`, `test_bip32_child_derivation_and_signing`, `test_production_config_fails_closed_without_tls_mtls_and_unique_identities`, and `test_sealed_share_store_encryption_and_tamper_detection`. |
| `tests/custody-mainnet-signer-rust-e2e.test.ts` | **Independent local OS daemons** | **PASS** (1/1 within 4/4 suite) — 3 separate `peer` daemons (`*_FILE` KEKs/keys, zero CLI secrets), `distributed-dkg`, `distributed-refresh`, BIP-32 parity (`1, 2, 7, 42`), EVM/BEP20-child-7/BTC-PSBT/TRON signing + failover, Peer 2 wipe + `distributed-repair`, and post-repair `{1, 2}` signing. |

---

## 4. Remaining Physical Host & KMS/HSM Prerequisites

- **Physical Host Isolation:** Single-workstation processes do not provide independent failure domains. Follow [CUSTODY_SIGNER_FIVE_DOMAIN_DEPLOYMENT_SPEC.md](./CUSTODY_SIGNER_FIVE_DOMAIN_DEPLOYMENT_SPEC.md) to deploy Gateway, Peer 1, Peer 2, Peer 3, and the Policy Attestor on separated hosts/accounts.
- **Hardware KMS/HSM Integration:** `production_mode` intentionally fails closed (`CUSTODY_PRODUCTION_HSM_KMS_UNPROVISIONED`) until `ShareKeyProtectionMode::ExternalKmsOrHsmUnprovisioned` is replaced by a real vendor-verified HSM/Cloud KMS envelope unsealer.
- **External Cryptographic Audit:** Obtain independent review of `wayones-custody-signer` and pinned `0xCarbon/DKLs23` `v0.6.2`.
