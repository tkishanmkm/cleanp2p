# CUSTODY SIGNER SECURITY REMEDIATION — EXECUTIVE SUMMARY

**Repository:** `tkishanmkm/cleanp2p`  
**Base Commit:** `0a0d5ff0a834175e669f0cbea153f014fdeae495` (`wayones/mainnet-custody-signer`)  
**Remediation Branch:** `wayones/mainnet-custody-signer-security-fixes`  
**Mandatory Release Gates Preserved Closed:**
- `PRODUCTION_FUNDS_CAPABILITIES.nonExportableSigner = false` (`src/lib/security/production-funds-readiness.ts`)
- `PRODUCTION_FUNDS_CAPABILITIES.onchainScreening = false` (`src/lib/security/production-funds-readiness.ts`)
- Live Litecoin (`LTC`) signing & screening remain disabled.

---

## 1. Remediation Summary Across the Four Priorities

| Priority | Defect Remediated | Primary Files Modified / Added | Status Classification |
|---|---|---|---|
| **Priority 1 — Real Distributed Key Generation, Refresh & Repair** | Eliminated single-process `ceremony-dkg`/`ceremony-refresh`/`ceremony-repair` and CLI KEK arguments; implemented per-peer distributed DKLs23 `v0.6.2` ceremonies over HTTP/mTLS with `SealedPeerMessage` E2E encryption (`k256` ECDH + HKDF-SHA256 + AES-256-GCM + Ed25519) so neither Gateway nor coordinator handles private shares or KEKs; preserved BIP-32 `xpub`/`zpub` and child address derivation parity. | `services/custody-signer/src/main.rs`, `services/custody-signer/src/mpc/mod.rs`, `services/custody-signer/src/peer/mod.rs`, `services/custody-signer/src/transport/mod.rs`, `services/custody-signer/docs/KEY-CEREMONY.md`, `RECOVERY.md` | **Locally implemented** & **Tested across independent local OS processes** |
| **Priority 2 — Independent Peer Authentication** | Removed shared symmetric `CUSTODY_PEER_AUTH_SECRET`; added unique per-service Ed25519 RPC keys (`ed25519-dalek` `verify_strict`), mTLS X.509 SAN extraction & role-scoped authorization (`x509-parser` + `tokio-rustls` -> `Extension<VerifiedClientCert>`), `gateway` role enforcement, SQLite caller nonce replay table (`peer_seen_nonces`), and bounded payload limit (`4 * 1024 * 1024`). | `services/custody-signer/Cargo.toml`, `Cargo.lock`, `src/config.rs`, `src/transport/mod.rs`, `src/peer/mod.rs`, `src/api/mod.rs`, `src/state/mod.rs`, `docs/OPERATIONS.md` | **Locally implemented** & **Tested across independent local mTLS sockets** |
| **Priority 3 — Cryptographically Trusted Transaction Authorization** | Replaced trust in caller-supplied `kytDecision="APPROVED"` and `totpVerified=true` booleans with mandatory Ed25519 `SignedPolicyAuthorization` (`wayones-policy-attestation-v1`) verified independently by both Gateway and every Peer Daemon against `trusted_attestor_pubkeys`, revocation lists, and replay-locked `attestationId` tables (`gateway_seen_attestations`, `peer_seen_attestations`, PostgreSQL `custody_signer_operations.attestation_id`). Added DB-backed server attestor `issueServerVerifiedPolicyAuthorization`. | `src/lib/custody/policy-authorization-attestor.ts`, `src/lib/custody/non-exportable-signer.ts`, `src/lib/custody/mpc-signer-service.ts`, `services/custody-signer/src/policy/mod.rs`, `src/api/mod.rs`, `src/peer/mod.rs`, `src/state/mod.rs` | **Locally implemented** & **Tested locally** (**Owner provisioning required** for isolated live Policy Attestor service) |
| **Priority 4 — Mandatory Durable Signing State & Safe Recovery** | Eliminated silent in-memory fallback in `production` / `CUSTODY_REQUIRE_DURABLE_STORE=true`; added `check_custody_signer_durable_state_ready()` preflight (`verifyReady()`), `reserve_custody_signer_operation_v2`, `retire_interrupted_custody_signer_operations()` (preserves `SIGNED` rows for exact-byte recovery), wired `durableSignerStore` across `withdrawalWorker.ts` and all signing paths in `sweeperWorker.ts`, and added SQLite startup retirement (`retire_interrupted_sessions_on_startup()`) plus `:memory:` rejection. | `supabase/migrations/20261219110000_custody_signer_strict_recovery.sql`, `src/lib/custody/durable-signer-store.ts`, `src/lib/custody/non-exportable-signer.ts`, `src/lib/custody/mpc-signer-service.ts`, `src/jobs/withdrawalWorker.ts`, `src/jobs/sweeperWorker.ts`, `services/custody-signer/src/state/mod.rs` | **Locally implemented** & **Tested in disposable PostgreSQL 17 and local restart drills** (**Not applied to production Supabase**) |

---

## 2. Exact Observed Verification Results

| Check / Suite | Exact Command | Observed Result |
|---|---|---|
| Rust Unit, Integration, mTLS & Adversarial Custody Suite | `cargo test --release --manifest-path services\custody-signer\Cargo.toml` | **11/11 passed**, 0 failed, 0 skipped (9.95s) |
| Rust Release Binary Build | `cargo build --release --bin wayones-custody-signer --manifest-path services\custody-signer\Cargo.toml` | **Exit 0** (0.44s) |
| Cross-Language Node <-> 3 Peer OS Daemons + Gateway E2E + Durable & Boundary Custody Suites | `npx tsx --test tests\custody-durable-store-and-worker-failover.test.ts tests\custody-mainnet-signer-rust-e2e.test.ts tests\worker-non-exportable-signer-boundary.test.ts tests\custody-stage6-adversarial.test.ts` | **8/8 passed**, 0 failed, 0 skipped (35.43s) |
| Full Production Hardening Suite | `bun run test:production-hardening` | **131/131 passed** across all sub-runners, 0 failed, 0 skipped |
| Disposable PostgreSQL 17 Financial & Security Rehearsals (including `rehearsal-mainnet-custody-signer.pg17.mjs`) | `bun run test:pg17` | **17/17 passed**, 0 failed, 0 skipped (128.84s) |
| Standalone Worker Bundle | `npm run build:worker` | **Exit 0** (`dist\worker.js` 651.3 kb) |
| Migration Prefix Uniqueness Preflight | `node scripts/check-migration-versions.mjs` | **Exit 0** (651 scanned, 651 unique) |
| Agentic Quality Gate (`typecheck`, `lint`, Playwright `test:e2e`, `next build`, `npm audit --audit-level=high`) | `powershell -NoProfile -ExecutionPolicy Bypass -File scripts\agentic-quality-gate.ps1` | **5/5 PASSED, 0 failed** (log: `local-audit-logs/agentic-quality-gate-20261219-072907.md`) |

---

## 3. Companion Remediation Reports

1. [CUSTODY_SIGNER_DISTRIBUTED_DKG_VERIFICATION.md](./CUSTODY_SIGNER_DISTRIBUTED_DKG_VERIFICATION.md)
2. [CUSTODY_SIGNER_PEER_AUTHENTICATION_REVIEW.md](./CUSTODY_SIGNER_PEER_AUTHENTICATION_REVIEW.md)
3. [CUSTODY_SIGNER_AUTHORIZATION_ATTESTATION_REVIEW.md](./CUSTODY_SIGNER_AUTHORIZATION_ATTESTATION_REVIEW.md)
4. [CUSTODY_SIGNER_RECOVERY_AND_DURABILITY_REVIEW.md](./CUSTODY_SIGNER_RECOVERY_AND_DURABILITY_REVIEW.md)
5. [CUSTODY_SIGNER_REMAINING_MAINNET_BLOCKERS.md](./CUSTODY_SIGNER_REMAINING_MAINNET_BLOCKERS.md)

---

## 4. Production Separation Declaration

- **Locally implemented:** Complete code-side remediation across Rust (`wayones-custody-signer`), TypeScript (`src/lib/custody/*`, `src/jobs/*`), PostgreSQL (`20261219110000`), and automated tests.
- **Tested across independent local processes:** Verified live across 3 independent `peer` processes, CLI coordinator (`distributed-dkg`, `distributed-refresh`, `distributed-repair`), `gateway` process restarts, loopback mTLS sockets, and disposable local PostgreSQL 17.
- **Verified across independent physical hosts:** **NOT YET COMPLETED** (single-workstation verification only).
- **Owner-side provisioning & external audit required:** Refer to `CUSTODY_SIGNER_REMAINING_MAINNET_BLOCKERS.md`. Mainnet custody release interlocks remain intentionally closed (`nonExportableSigner = false`, `onchainScreening = false`).
