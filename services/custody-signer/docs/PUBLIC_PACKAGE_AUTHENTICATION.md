# WAYONES Authenticated Canonical Public-Package Distribution

## Overview
Each 2-of-3 DKLs23 key (`key_id`) requires a canonical `AuthenticatedPublicPackage` (`version = 1`) distributed and durably persisted on every peer before any signing, refresh, or repair-term operation is permitted.

## Cryptographic Binding & Authentication
1. **Transcript & Package Digests (`share_store/mod.rs`):**
   - `transcript_digest_sha256` binds: `protocol` (`dkg` | `refresh`), `ceremony_id`, `session_id_hex`, `key_id`, `epoch`, `threshold = 2`, `share_count = 3`, `pk_hex`, `chain_code_hex`, `account_xpub`, `account_zpub`, `root_eth_address`, `root_tron_address`, `root_btc_address`, and all three compressed `verifying_share` points (`p1`, `p2`, `p3`).
   - `package_sha256` binds `transcript_digest_sha256` and the canonical `postcard` encoding of `dkls23_secp256k1::PublicKeyPackage`.
2. **Three-Peer Ed25519 Attestation:**
   - Every peer (`1..=3`) unseals its local share, verifies `verify_party_share_against_public_package(...)` and `session_id` / `chain_code` / `pk` bindings, and signs `"wayones-peer-package-attestation-v1|{package_sha256}|{party_index}|{key_id}|{session_id_hex}|{epoch}"` via `/peer/public-package/attest`.
   - Every peer receiving `/peer/public-package/install` verifies all 3 distinct `PeerPackageAttestation` signatures against its configured `peer_directory` Ed25519 public keys before persisting.
3. **Cloudflare Worker DKG Relay (`cloudflare_worker.rs` + `cloudflare_dkg_relay.rs`):**
   - Phase-4 completion metadata includes `publicKeyPackageHex` (`postcard`-encoded `PublicKeyPackage`), `chainCodeHex`, `dklsSessionIdHex`, `peerPublicKeyHex`, and `peerSignatureHex` signed by the Worker's `CUSTODY_PEER_ED25519_PRIVATE_KEY`.
   - `CloudflareDkgRelayTransport::validate_phase4_completion` verifies the Ed25519 signature, decodes `PublicKeyPackage`, checks 2-of-3 parameters and all 3 verifying shares, and enforces cross-peer equality across all 3 peers.

## Durable Storage & Recovery
- **File Publication:** `<share_dir>/<key_id>.public_package.v1.json` is written to a private temporary file (`0o600` on Unix), `sync_all()`ed, published via no-clobber `hard_link` for `epoch = 0` or `ShareReplacementLock`-protected `atomic_replace_file` for `epoch > 0`, and parent-directory synced (`sync_parent_directory`).
- **SQLite Receipt (`peer_public_packages`):** Uses `TransactionBehavior::Immediate`. Any `RESERVED` row blocks future installs and signing (`CUSTODY_PUBLIC_PKG_AMBIGUOUS_RESERVED` / `CUSTODY_PUBLIC_PKG_INSTALL_RESERVED_CONFLICT`). Conflicting replays at the same epoch are rejected (`CUSTODY_PUBLIC_PKG_EPOCH_CONFLICT`).
