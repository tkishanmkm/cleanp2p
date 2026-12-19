# CUSTODY SIGNER DISTRIBUTED DKG VERIFICATION

**Branch:** `wayones/mainnet-custody-signer-security-fixes`  
**Cryptographic Engine:** Pinned `0xCarbon/DKLs23` `v0.6.2` (`beb6d3b066f870421e1707a22bd400b735e300d7`, `Apache-2.0 OR MIT`)

---

## 1. Defect Identified & Remediation

| Item | Detail |
|---|---|
| **Source Files** | `services/custody-signer/src/main.rs`, `services/custody-signer/src/mpc/mod.rs`, `services/custody-signer/src/peer/mod.rs`, `services/custody-signer/src/transport/mod.rs`, `services/custody-signer/src/share_store/mod.rs` |
| **Defect** | Legacy CLI commands (`ceremony-dkg`, `ceremony-refresh`, `ceremony-repair`) invoked `run_dkg_ceremony`, `run_complete_share_refresh`, and `run_lost_peer_repair_and_refresh` inside a single OS process while reading all party KEKs from CLI arguments, exposing secret KEKs in process listings/shell history and consolidating all shares in one process memory space. |
| **Fix** | Replaced single-process CLI entrypoints with `distributed-dkg`, `distributed-refresh`, and `distributed-repair` coordinating remote `/peer/dkg/phase1..4`, `/peer/refresh/phase1..4`, `/peer/repair/term`, and `/peer/repair/assemble` RPCs across independently running `wayones-custody-signer peer` daemons. Removed all KEK/secret CLI arguments (`CUSTODY_PEER_KEK_FILE` / `CUSTODY_PEER_KEK_HEX` env/file only). Added end-to-end encrypted P2P envelopes (`SealedPeerMessage` via `seal_p2p_payload` / `open_p2p_payload`: ephemeral `k256` ECDH + HKDF-SHA256 + AES-256-GCM + sender Ed25519 signature) so neither the coordinator nor unintended peers can read secret DKG/refresh/repair fragments. |
| **Implementation Scope** | **Locally implemented** in Rust core & **tested across independent local processes**; **NOT yet verified across independent physical hosts**. |

---

## 2. Protocol Flow & Zero-Coordinator-Privilege Properties

1. **Distributed DKG (`coordinate_distributed_dkg` -> `/peer/dkg/phase1..4`):**
   - Each `PeerDaemonState` generates its own `DkgSession<Secp256k1>` fragment inside its own process, seals point-to-point init zero-share / mul messages directly to the target peer's `box_pubkey_hex` (`SealedPeerMessage`), and seals only its own resulting `Party` share locally using its host-local `ShareKek`.
   - The coordinator (`distributed-dkg`) collects only `PublicKeyPackage`, `pk_hex`, `chain_code_hex`, `account_xpub`, `account_zpub`, and root addresses (`eth`, `tron`, `btc`), and asserts agreement across all peers (`DKG_PEER_PUBLIC_KEY_DISAGREEMENT` fail-closed).
2. **Distributed Share Refresh (`coordinate_distributed_refresh` -> `/peer/refresh/phase1..4`):**
   - Rotates polynomial shares (`poly_point`), OT gadgets, and zero-share seeds across live peer processes while preserving group `pk` and `chain_code`, merging each peer's refreshed `verifying_share` into the updated `PublicKeyPackage`.
3. **Distributed Lost-Peer Repair (`coordinate_distributed_repair` -> `/peer/repair/term`, `/peer/repair/assemble`, followed automatically by `coordinate_distributed_refresh`):**
   - Surviving helper peers `{i, j}` seal DKLs23 `RepairTerm` values directly to replacement peer `k`'s `box_pubkey_hex`; peer `k` assembles its hollow share locally under a fresh KEK and immediately participates in a full 3-peer `RefreshComplete` before resuming threshold signing.
4. **HD Derivation Parity Preserved:**
   - Unhardened child derivation from `PublicKeyPackage` + `chain_code` (`m/0/{index}`) remains bit-for-bit aligned between Rust `wayones-custody-signer derive-address` and TypeScript `deriveAllDepositAddressesFromXpubs` (`src/lib/crypto/hd-derivation.ts`).
5. **Bounded Payload Sizing Adjustment Discovered During Real HTTP Testing:**
   - Over real HTTP loopback (`HttpPeerTransport`), DKLs23 DKG OT/ZK JSON responses exceed 256 KiB; `MAX_PEER_MESSAGE_BYTES` in `services/custody-signer/src/transport/mod.rs` and Axum `DefaultBodyLimit::max(MAX_PEER_MESSAGE_BYTES)` in `services/custody-signer/src/peer/mod.rs` were set to `4 * 1024 * 1024` (4 MiB), preserving DoS upper bounds (`413 PAYLOAD_TOO_LARGE` verified above 4 MiB) while permitting full HTTP DKG/refresh/repair execution.

---

## 3. Observed Test & Verification Results

| Test / Verification | Scope Level | Observed Outcome |
|---|---|---|
| `test_distributed_dkg_refresh_repair_and_p2p_e2e_isolation` (`services/custody-signer/tests/custody_signer_tests.rs`) | Locally implemented + in-process multi-peer transport | **PASS** — Verified distributed DKG, absence of plaintext `poly_point` in sealed envelopes, `SealedPeerMessage` rejection for unintended Peer 3 vs decryption by Peer 2, distributed refresh `pk`/`chain_code` invariance + share rotation, wiped Peer 2 recovery via replacement KEK + repair, and `{1, 2}` signing. |
| `test_dkg_2of3_quorums_refresh_and_repair_recovery` (`custody_signer_tests.rs`) | Locally implemented | **PASS** — Verified all 3 pairs sign valid low-S signatures, single peer fails closed, stale pre-refresh `PublicKeyPackage` rejected (`ShareMismatch`), and post-refresh repair succeeds. |
| `test_bip32_child_derivation_and_signing` (`custody_signer_tests.rs`) | Locally implemented | **PASS** — Verified `xpub`/`zpub` export and child `m/0/{0,1,7,42}` derivation & signing across ETH/TRON/BTC. |
| `tests/custody-mainnet-signer-rust-e2e.test.ts` (`Cross-language E2E`) | **Tested across independent local OS processes** | **PASS (1/1)** — Spawned 3 independent `wayones-custody-signer peer` OS daemons (loading KEKs/keys via `*_FILE`, zero secrets in CLI args), executed `distributed-dkg`, `distributed-refresh`, bit-for-bit Node/Rust BIP-32 HD parity (`1, 2, 7, 42`), gateway EVM/BEP20-child-7/BTC-PSBT/TRON signing + failover, wiped Peer 2 + ran `distributed-repair`, and verified post-repair `{1, 2}` signing. |

---

## 4. Remaining External / Multi-Host Gap

- **Verified across independent physical hosts:** **NOT YET VERIFIED** (all 3 peer processes and gateway ran on loopback/local Windows workspace during verification).
- **Owner-side provisioning & audit required:** Deploy `peer-1`, `peer-2`, `peer-3` and `gateway` on 4 separate physical/administrative hosts with host-resident HSM/KMS-backed KEKs, run ceremony & failure drills there, and obtain an independent third-party cryptographic/implementation audit of `wayones-custody-signer` and pinned `DKLs23 v0.6.2`.
