# WAYONES Production Custody Signer — Implementation Report

**Branch:** `wayones/mainnet-custody-signer`  
**Cryptographic Engine:** `0xCarbon/DKLs23` `v0.6.2` (pinned exact commit `beb6d3b066f870421e1707a22bd400b735e300d7`, dual `Apache-2.0 OR MIT`)  
**Release Capability Gate:** `PRODUCTION_FUNDS_CAPABILITIES.nonExportableSigner` **remains `false`** (owner-side persistent infrastructure, mTLS certificates, key ceremony, recovery drill, and external audit pending).

---

## 1. Delivered Components

### A. Isolated Rust 2-of-3 Threshold ECDSA Service (`services/custody-signer/`)
- **`Cargo.toml` & `Cargo.lock`**: Pinned `dkls23-core` and `dkls23-secp256k1` to Git revision `beb6d3b066f870421e1707a22bd400b735e300d7` (`v0.6.2`), bundled SQLite WAL (`rusqlite 0.32`), pure-Rust `rustls 0.23` + `ring` mTLS, `bitcoin 0.32`, `alloy-rlp 0.3`, `aes-gcm 0.10`, `zeroize 1`.
- **`src/mpc/mod.rs`**:
  - Zero-trusted-dealer 2-of-3 `DkgSession` (`run_dkg_ceremony`)
  - Proactive complete share refresh (`run_complete_share_refresh`) updating both shares and `PublicKeyPackage` verifying shares while preserving root `pk`, `chain_code`, and all derived deposit/hot-wallet addresses
  - Lost-peer repair + mandatory complete refresh (`run_lost_peer_repair_and_refresh`)
  - BIP-32 non-hardened child derivation (`derive_party_for_intent`, `derive_child_from_package`) + `export_account_extended_pubkey` (`xpub`/`zpub` matching WAYONES `src/lib/crypto/hd-derivation.ts`)
- **`src/share_store/mod.rs`**: AES-256-GCM + RFC-5869 HKDF-SHA256 at-rest sealing per `(party_index, key_id, pk_hex)` with separated `ShareKek` (`Zeroizing`), integrity SHA-256 binding, and atomic writes (`0600` on Unix).
- **`src/state/mod.rs`**: SQLite WAL durable gateway replay/idempotency/hash-chained append-only audit ledger (`verify_audit_chain`) plus per-peer `peer_seen_sessions` single-use phase enforcement (`0 -> 1 -> 2 -> 3 -> 4`).
- **`src/policy/mod.rs`**: Independent canonical `compute_canonical_signing_intent_digest` matching TypeScript byte-for-byte, `verify_signing_intent_policy` (20+ fail-closed checks including KYT `<= 15m`, `LTC` blocked, canonical USDT contracts, EVM EIP-1559/Legacy RLP, BTC BIP-143 P2WPKH + BIP-174 PSBT, TRON protobuf raw data & TaPoS), low-S ECDSA enforcement, and reconstructed transaction finalization.
- **`src/peer/mod.rs` & `src/transport/mod.rs`**: Interactive 4-round authenticated peer protocol where every peer independently validates `SigningIntentContract` and recomputes chain sighash locally before invoking `Party::sign_phase1..4`.
- **`src/api/mod.rs` & `src/config.rs`**: Gateway HTTP(S)/mTLS server compatible with WAYONES `RemoteKmsSignerAdapter`, automatic 2-of-3 peer quorum failover (`[1,2]`, `[1,3]`, `[2,3]`), and production fail-closed checks (`production_mode = true` requires TLS + mTLS CA).

### B. Durable Database & Application Integration
- **`supabase/migrations/20261219100000_custody_signer_durable_state.sql`**:
  - Extends `public.custody_signer_operations` with `signing_session_id`, `participating_peers`, `threshold_required`, `failure_reason`, `signed_envelope_sha256`, `updated_at`, and `'RESERVED'`/`'SIGNING'` lifecycle states.
  - Adds append-only `public.custody_signer_audit_events` (`FORCE ROW LEVEL SECURITY`, `REVOKE ALL FROM PUBLIC, anon, authenticated`, `trg_prevent_custody_signer_audit_mutation`).
  - Adds atomic SECURITY DEFINER RPCs (`reserve_custody_signer_operation`, `record_custody_signer_outcome`) with explicit `s.id::text` casts (`AGENTS.md` compliant) and quorum `< 2` + terminal-state locks.
- **`src/lib/custody/durable-signer-store.ts`**: `SupabaseCustodySignerDurableStore` and `resolveOptionalDurableSignerStore`.
- **`src/lib/custody/non-exportable-signer.ts`, `src/lib/custody/mpc-signer-service.ts`, `src/jobs/withdrawalWorker.ts`, `src/jobs/sweeperWorker.ts`**: Preserved existing interfaces cleanly while wiring optional durable store reservation/outcome auditing across worker remote signer resolution.
