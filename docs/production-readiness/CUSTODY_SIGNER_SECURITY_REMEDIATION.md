# CUSTODY SIGNER SECURITY REMEDIATION — EXECUTIVE SUMMARY

**Repository:** `tkishanmkm/cleanp2p`  
**Base Commit:** `0a0d5ff0a834175e669f0cbea153f014fdeae495` (`wayones/mainnet-custody-signer`)  
**Remediation Branch:** `wayones/mainnet-custody-signer-security-fixes`  
**Previous Verified Remediation Checkpoint:** `d8cb9640e0029dcf78506a089470d8e7ba99d45a`  
**Mandatory Release Gates Preserved Closed:**
- `PRODUCTION_FUNDS_CAPABILITIES.nonExportableSigner = false` (`src/lib/security/production-funds-readiness.ts`)
- `PRODUCTION_FUNDS_CAPABILITIES.onchainScreening = false` (`src/lib/security/production-funds-readiness.ts`)
- Live Litecoin (`LTC`) signing & screening remain disabled.

---

## 1. Remediation Summary Across Closed Code-Level Defects

| Area | Defect Remediated | Primary Files Modified / Added | Verification Scope |
|---|---|---|---|
| **Priority 1 — Authoritative DB Approval Trust Boundary** | Eliminated caller-supplied `verifiedApprovals` and `approvalsRequired` from `issueServerVerifiedPolicyAuthorization`; added DB table `public.custody_operation_approvals` (`FORCE RLS`, `service_role` only, anti-self-approval constraint, immutable core fields) and RPCs (`record_authoritative_custody_approval`, `revoke_authoritative_custody_approval`, `consume_authoritative_custody_approvals`) deriving threshold from `public.platform_settings.withdrawal_approval_threshold_usd` (`>= 1` always, `>= 2` at/above threshold) with active non-support admin + AAL2 verification; added `src/app/api/admin/custody/approvals/route.ts`; Rust `verify_signed_policy_authorization` rejects `approvals_required < 1`. | `supabase/migrations/20261219120000_custody_authoritative_approvals.sql`, `src/app/api/admin/custody/approvals/route.ts`, `src/lib/custody/policy-authorization-attestor.ts`, `services/custody-signer/src/policy/mod.rs`, `tests/custody-policy-attestor-kyt-adversarial.test.ts` | **PASS** (PG17 rehearsal + adversarial TS & Rust suites) |
| **Priority 2 — Strict 24-Field KYT Transaction Binding** | Bound `onchain_kyt_screenings` across all 24 evidence columns (`operation_type`, `operation_id`, `user_id`, `direction`, `network_code`, `asset_code`, `token_contract`, chain-normalized `counterparty_addresses` & `transaction_focus_address`, `tx_hash`/pre-broadcast validation, `canonical_outcome`, `transaction_decision`, `partial_evidence`, `deprecated_endpoint_detected`, `risk_path_status`, `expires_at`, persisted 64-hex `raw_response_sha256` with synthetic SHA-256 fallback removed); updated `resolveApprovedWithdrawalKytId` in `withdrawalWorker.ts` and exact `kyt_screening_id` verification in Rust. Preserves honest `kytVerificationMode = 'SERVER_DB_VERIFIED'`. | `src/lib/custody/policy-authorization-attestor.ts`, `src/jobs/withdrawalWorker.ts`, `services/custody-signer/src/policy/mod.rs`, `tests/custody-policy-attestor-kyt-adversarial.test.ts` | **PASS** (every mismatch case fails closed) |
| **Priority 3 — Production mTLS & Peer/Ceremony Identity Enforcement** | Rejected empty `expected_client_sans` in `process_gateway_sign` (`503 CUSTODY_GATEWAY_CLIENT_SANS_NOT_CONFIGURED`) and `GatewayConfig::validate`; implemented `SanPinningServerCertVerifier` in `HttpPeerTransport::new` wrapping `WebPkiServerVerifier` + `extract_verified_cert_sans` (with `rustls::crypto::ring::default_provider().install_default()`) to pin `expected_tls_san` inside the TLS handshake; enforced Peer CA + client identity in `production_mode`, endpoint host consistency with `expected_tls_san`, duplicate peer index/key/SAN rejection across Gateway/Peer/CLI (`validate_peer_endpoint_set`, `parse_kv_map`, `parse_peer_endpoints`), and `validate_ceremony_environment` on `distributed-dkg`/`distributed-refresh`/`distributed-repair`. | `services/custody-signer/src/config.rs`, `services/custody-signer/src/transport/mod.rs`, `services/custody-signer/src/api/mod.rs`, `services/custody-signer/src/peer/mod.rs`, `services/custody-signer/src/main.rs`, `services/custody-signer/tests/custody_signer_tests.rs` | **PASS** (11/11 Rust release tests + cross-language E2E) |
| **Priority 4 — Mandatory Durable Recovery & Clean Rollback** | Removed wildcard constraint-drop loops in `20261219110000` (explicit named drops), pinned `SET search_path = pg_catalog, public` on `SECURITY DEFINER` RPCs, enforced non-null/non-blank `attestation_id`/`attestor_key_id` & future `expires_at` via `trg_guard_custody_signer_ops_attestation_required` + `reserve_custody_signer_operation_v2`, revoked v1 `reserve_custody_signer_operation` from `service_role`, expanded `check_custody_signer_durable_state_ready()`, wired `retireInterruptedOperations(operationId)` preflight into `reserveOperation`, and added + tested transactional rollback (`supabase/rollbacks/20261219110000_120000_custody_rollback.sql`) on populated PG17 tables. | `supabase/migrations/20261219110000_custody_signer_strict_recovery.sql`, `supabase/rollbacks/20261219110000_120000_custody_rollback.sql`, `src/lib/custody/durable-signer-store.ts`, `src/lib/custody/non-exportable-signer.ts`, `tests/rehearsal-mainnet-custody-signer.pg17.mjs`, `tests/custody-durable-store-and-worker-failover.test.ts` | **PASS** (PG17 migration, rollback, clean re-apply, & failover tests) |
| **Priority 5 — Share KEK Production Honesty & 4-Domain Spec** | Added `ShareKeyProtectionMode` (`LocalTestFileOrEnv` vs `ExternalKmsOrHsmUnprovisioned`); `PeerDaemonConfig::validate()` rejects `LocalTestFileOrEnv` in `production_mode` (`CUSTODY_PRODUCTION_FILE_OR_ENV_KEK_FORBIDDEN`) and fails closed (`CUSTODY_PRODUCTION_HSM_KMS_UNPROVISIONED`) until external HSM/KMS key wrapping exists. Published `CUSTODY_SIGNER_FOUR_DOMAIN_DEPLOYMENT_SPEC.md`. | `services/custody-signer/src/share_store/mod.rs`, `services/custody-signer/src/config.rs`, `docs/production-readiness/CUSTODY_SIGNER_FOUR_DOMAIN_DEPLOYMENT_SPEC.md` | **PASS** (fail-closed behavior verified) |
| **Priority 6 & 7 — Distributed DKG + Adversarial Testing + CI** | Preserved DKLs23 `v0.6.2` per-peer distributed DKG/refresh/repair with `SealedPeerMessage` E2E encryption across independent local OS daemons and added independent `.github/workflows/custody-security.yml` workflow covering Rust release tests, cross-language E2E, adversarial attestor/durable tests, and PG17 migration+rollback rehearsal. | `.github/workflows/custody-security.yml`, `package.json`, `services/custody-signer/tests/custody_signer_tests.rs`, `tests/custody-mainnet-signer-rust-e2e.test.ts` | **PASS** locally; CI runs on push |

---

## 2. Exact Observed Local Verification Outputs

| Check / Suite | Exact Command | Observed Result |
|---|---|---|
| Rust Unit, Integration, mTLS & Adversarial Custody Suite | `cargo test --release --manifest-path services\custody-signer\Cargo.toml` | **11 passed, 0 failed, 0 ignored** (11.35s) |
| Rust Release Binary Build | `cargo build --release --bin wayones-custody-signer --manifest-path services\custody-signer\Cargo.toml` | **Exit 0** (0.57s) |
| Cross-Language E2E + Policy Attestor/KYT Adversarial + Durable Store Suites | `npx tsx --test tests\custody-mainnet-signer-rust-e2e.test.ts tests\custody-policy-attestor-kyt-adversarial.test.ts tests\custody-durable-store-and-worker-failover.test.ts` | **4 passed, 0 failed, 0 skipped** (25.18s) |
| Full Production Hardening Suite | `bun run test:production-hardening` | **133 passed across all 13 sub-commands** (`1+9+21+5+6+11+14+4+19+11+3+18+5+6`), **0 failed, 0 skipped** |
| Disposable PostgreSQL 17 Rehearsals (incl. `rehearsal-mainnet-custody-signer.pg17.mjs`) | `bun run test:pg17` | **17 passed, 0 failed, 0 skipped** (140.26s) |
| Standalone Worker Bundle | `npm run build:worker` | **Exit 0** (`dist\worker.js` `652.9kb`, 24ms) |
| Migration Prefix Uniqueness Preflight | `node scripts/check-migration-versions.mjs` | **Exit 0** (`652` scanned, `652` unique) |
| Agentic Quality Gate (`typecheck`, `lint`, Playwright `test:e2e`, `next build`, `npm audit --audit-level=high`) | `powershell -NoProfile -ExecutionPolicy Bypass -File scripts\agentic-quality-gate.ps1` | **Passed: 5; Failed: 0** (23/23 Playwright tests passed; log: `local-audit-logs/agentic-quality-gate-20261219-081743.md`) |
| Secret Scan Across Custody & Migration Files | `rg -n "BEGIN .*PRIVATE KEY|AKIA[0-9A-Z]{16}|eyJhbGciOi|sk_live_|rk_live_|CUSTODY_SIGNER_HMAC_SECRET=.+" ...` | **Clean** (`RG_EXIT=1`, zero secret matches) |

---

## 3. Six-Tier Production Readiness Verdict

1. **Code-Side Implementation & Local Unit/Adversarial Verification:** **COMPLETE (PASS)** — Authoritative approval persistence, 24-field KYT binding, mTLS/SAN pinning, durable state/recovery, rollback scripts, and fail-closed `production_mode` checks implemented and verified.
2. **Multi-Process Local Loopback & mTLS Verification:** **COMPLETE (PASS)** — 3 independent OS peer daemons + gateway verified over loopback HTTP/mTLS + SQLite WAL restarts.
3. **Disposable PostgreSQL 17 Migration + Approvals + Rollback Verification:** **COMPLETE (PASS)** — `20261219100000`, `20261219110000`, `20261219120000`, and `20261219110000_120000_custody_rollback.sql` verified idempotently (`17/17`).
4. **Independent 4-Failure-Domain Physical Hosts:** **NOT COMPLETED** — Local loopback processes do not isolate cloud accounts, kernels, or operators; owner infrastructure deployment per [CUSTODY_SIGNER_FOUR_DOMAIN_DEPLOYMENT_SPEC.md](./CUSTODY_SIGNER_FOUR_DOMAIN_DEPLOYMENT_SPEC.md) is required.
5. **Hardware-Backed Non-Exportable KMS/HSM KEK & Live Isolated Attestor:** **NOT COMPLETED** — `PeerDaemonConfig::validate()` intentionally fails closed in `production_mode` (`CUSTODY_PRODUCTION_HSM_KMS_UNPROVISIONED`) until external KMS/HSM KEK unsealing and an isolated Policy Attestor service exist.
6. **Live Production Supabase Reconciliation, Commercial KYT & Independent External Audit:** **NOT COMPLETED** — Pending migrations are not applied to production (`eaiwgfxoiwxepinvcykg`), `nonExportableSigner` & `onchainScreening` remain `false`, and an independent third-party cryptographic/security audit has not been completed.

---

## 4. Companion Reports

1. [CUSTODY_SIGNER_DISTRIBUTED_DKG_VERIFICATION.md](./CUSTODY_SIGNER_DISTRIBUTED_DKG_VERIFICATION.md)
2. [CUSTODY_SIGNER_PEER_AUTHENTICATION_REVIEW.md](./CUSTODY_SIGNER_PEER_AUTHENTICATION_REVIEW.md)
3. [CUSTODY_SIGNER_AUTHORIZATION_ATTESTATION_REVIEW.md](./CUSTODY_SIGNER_AUTHORIZATION_ATTESTATION_REVIEW.md)
4. [CUSTODY_SIGNER_RECOVERY_AND_DURABILITY_REVIEW.md](./CUSTODY_SIGNER_RECOVERY_AND_DURABILITY_REVIEW.md)
5. [CUSTODY_SIGNER_FOUR_DOMAIN_DEPLOYMENT_SPEC.md](./CUSTODY_SIGNER_FOUR_DOMAIN_DEPLOYMENT_SPEC.md)
6. [CUSTODY_SIGNER_REMAINING_MAINNET_BLOCKERS.md](./CUSTODY_SIGNER_REMAINING_MAINNET_BLOCKERS.md)
