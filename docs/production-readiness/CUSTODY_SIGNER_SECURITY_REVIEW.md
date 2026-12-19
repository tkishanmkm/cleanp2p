# WAYONES Production Custody Signer — Security Review

**Scope:** `services/custody-signer/`, `supabase/migrations/20261219100000_custody_signer_durable_state.sql`, `src/lib/custody/*`, `src/jobs/{withdrawalWorker,sweeperWorker}.ts`.  
**Disclaimer:** This engineering review and automated adversarial test evidence do not constitute a third-party independent external cryptography audit.

---

## 1. Threat Model & Implemented Controls

| Attack Vector | Control Implemented | Verified In |
|---|---|---|
| **Rogue Coordinator Substitutes Sighash** | Peers do not trust coordinator digest alone; each peer re-validates full `SigningIntentContract` and locally recomputes EVM RLP / TRON `sha256(raw_data)` / BTC BIP-143 sighash before signing. | `src/peer/mod.rs`, `src/policy/mod.rs` |
| **Canonical Intent JSON Serialization Drift** | `serde_json` `preserve_order` feature + exact array/null canonical schema + `serde_json::Number` preservation matches TypeScript `computeCanonicalSigningIntentDigest` byte-for-byte. | `tests/custody-mainnet-signer-rust-e2e.test.ts` |
| **Single-Host / Exportable Key Fallback** | `RemoteKmsSignerAdapter` fails closed when `nonExportableSigner = false`; gateway forbids `NON_PRODUCTION` signers when `NODE_ENV=production`; `GatewayConfig`/`PeerDaemonConfig` fail closed on `production_mode=true` without TLS+mTLS. | `worker-non-exportable-signer-boundary.test.ts`, `custody_signer_tests.rs` |
| **Replay / Idempotency Race / Duplicate Sign** | Atomic PostgreSQL advisory locks (`reserve_custody_signer_operation`) + Gateway SQLite WAL (`reserve_gateway_intent`) + Peer SQLite `peer_seen_sessions` state machine + single-use kept state `.take()`. | `rehearsal-mainnet-custody-signer.pg17.mjs`, `custody_signer_tests.rs` |
| **Audit Tampering** | PostgreSQL `trg_prevent_custody_signer_audit_mutation` (`BEFORE UPDATE OR DELETE` raises `CUSTODY_SIGNER_AUDIT_IMMUTABLE`) + Gateway hash-chained `gateway_audit_events` verified on `/healthz`. | `rehearsal-mainnet-custody-signer.pg17.mjs`, `src/state/mod.rs` |
| **Sealed Share Theft / Tampering** | Per-peer AES-256-GCM + HKDF-SHA256 with `aad = "wayones-dkls23-share-v1|party|key_id|pk_hex"` and SHA-256 envelope digest; raw share files exclude secret scalars from disk metadata; separate `ShareKek`. | `src/share_store/mod.rs`, `test_sealed_share_store_encryption_and_tamper_detection` |
| **ECDSA S-Malleability / Non-Low-S** | DKLs23 `sign_phase4(..., true)` + `verify_low_s_and_pubkey` checking `!sig.s().is_high()` + TypeScript `isCanonicalLowSEcdsa`. | `src/policy/mod.rs`, `non-exportable-signer.ts` |
| **KYT Bypass / Stale KYT / LTC Bypass** | Enforced at 3 layers: Worker/TS policy, Rust Gateway + Peers, and PostgreSQL trigger (`guard_custody_signer_operation_requires_fresh_approved_kyt`) blocking `LTC`, expired intents, stale (`>15m`), or unapproved KYT. | `rehearsal-mainnet-custody-signer.pg17.mjs`, `custody_signer_tests.rs` |
| **Post-Refresh Stale Recovery Bug (Fixed)** | Discovered during testing: `RefreshComplete` rotates `poly_point` so old `PublicKeyPackage` causes `ShareMismatch` during later repair. Fixed by atomically updating & saving `PublicKeyPackage` in `run_complete_share_refresh` and `ceremony-refresh`. | `test_dkg_2of3_quorums_refresh_and_repair_recovery` |

---

## 2. Residual Limitations Requiring External Assurance

1. **Upstream Cryptography Audit Currency:** `0xCarbon/DKLs23 v0.6.2` does not carry a recent third-party commercial security audit published against commit `beb6d3b066f870421e1707a22bd400b735e300d7`.
2. **Physical/OS Host Separation:** All tests in this run executed on a single developer workstation (`localhost` OS processes / in-process). True organizational & failure-domain separation across 3 independent peer hosts remains an owner infrastructure prerequisite.
3. **Host Secret Isolation:** In production, each peer's `KEK` should be sealed by an independent host KMS/TPM/YubiHSM/manual boot unseal rather than plaintext env files alongside share ciphertexts.
