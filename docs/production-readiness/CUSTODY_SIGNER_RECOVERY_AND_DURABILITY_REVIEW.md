# CUSTODY SIGNER RECOVERY AND DURABILITY REVIEW

**Branch:** `wayones/mainnet-custody-signer-security-fixes`  
**Release Capability Gate:** `PRODUCTION_FUNDS_CAPABILITIES.nonExportableSigner = false`

---

## 1. Defect Identified & Remediation

| Item | Detail |
|---|---|
| **Source Files** | `supabase/migrations/20261219110000_custody_signer_strict_recovery.sql`, `src/lib/custody/durable-signer-store.ts`, `src/lib/custody/non-exportable-signer.ts`, `src/lib/custody/mpc-signer-service.ts`, `src/jobs/withdrawalWorker.ts`, `src/jobs/sweeperWorker.ts`, `services/custody-signer/src/state/mod.rs`, `services/custody-signer/src/config.rs`, `services/custody-signer/src/peer/mod.rs` |
| **Defect** | Previously: (1) `resolveOptionalDurableSignerStore` / `RemoteKmsSignerAdapter` could silently fall back to in-memory tracking (`seenOperationKeys` / `seenIdempotencyKeys`) if `durableStore` was absent or migration RPCs were missing; (2) `CustodySignerGatewayService` allowed `NODE_ENV=production` without a durable store; (3) Rust peer SQLite `peer_seen_sessions` and PostgreSQL `custody_signer_operations` lacked startup retirement rules separating interrupted in-flight protocol sessions (`RESERVED`/`SIGNING` or DKLs23 round `1..3`) from completed `SIGNED` envelopes needed for exact-byte recovery; and (4) `production_mode` configs needed explicit rejection of `:memory:` SQLite paths. |
| **Fix** | Implemented fail-closed durability at every layer: (1) `check_custody_signer_durable_state_ready()` SQL RPC (`SECURITY DEFINER`, `service_role` execute only) verifying `custody_signer_operations` & `custody_signer_audit_events` tables, `FORCE ROW LEVEL SECURITY`, KYT trigger, and audit immutability trigger, invoked via `SupabaseCustodySignerDurableStore.verifyReady()` before any remote signing call when `NODE_ENV=production` or `CUSTODY_REQUIRE_DURABLE_STORE=true`; (2) `assertNonExportableSignerAvailable` + `resolveNonExportableSigner` wired with `durableSignerStore` across `withdrawalWorker.ts` and every EVM/TRON/BTC sweep/gas/resource path in `sweeperWorker.ts`, throwing `CUSTODY_SIGNER_DURABLE_STORE_REQUIRED` if absent; (3) `reserve_custody_signer_operation_v2` adding `attestation_id`/`attestor_key_id` unique enforcement + `ATTESTATION_VERIFIED` audit log + advisory locks (`custody_signer_idem`, `custody_signer_op`, `custody_signer_att`); (4) `retire_interrupted_custody_signer_operations()` safely expiring timed-out `RESERVED`/`SIGNING` rows (`'EXPIRED'`) while preserving `'SIGNED'`/`'BROADCASTED'`/`'CONFIRMED'` rows untouched for exact-byte recovery; (5) Rust `DurableState::open()` rejecting empty/`:memory:` paths (`CUSTODY_STATE_FILE_PATH_REQUIRED`), enabling `PRAGMA journal_mode = WAL` + `PRAGMA synchronous = FULL`, and executing `retire_interrupted_sessions_on_startup()` to mark incomplete `peer_seen_sessions` and `peer_ceremony_sessions` (`phase_completed BETWEEN 1 AND 3`) as `-1` (`CUSTODY_PEER_SESSION_INTERRUPTED_RETIRED`); and (6) `GatewayConfig::validate()` / `PeerDaemonConfig::validate()` rejecting `:memory:` DB paths in `production_mode`. |
| **Implementation Scope** | **Locally implemented**, verified in disposable **PostgreSQL 17** (`rehearsal-mainnet-custody-signer.pg17.mjs`), Rust WAL restart tests, and multi-process Gateway restart E2E; **NOT applied to live Supabase production/staging**. |

---

## 2. Exact-Byte Recovery vs. Interrupted Session Retirement

| Scenario | State Before Crash/Restart | Behavior After Restart | Why Safe |
|---|---|---|---|
| **Interrupted Peer Protocol Round (`1..3`)** | Peer completed round 1, 2, or 3 (`phase_completed IN (1, 2, 3)`), ephemeral DKLs23 round keep dropped in memory | `retire_interrupted_sessions_on_startup()` sets `phase_completed = -1`; subsequent RPC returns `CUSTODY_PEER_SESSION_INTERRUPTED_RETIRED` | Prevents impossible/unsafe attempt to resume half-signed DKLs23 multiplication state; forces fresh session ID under valid/fresh authorization. |
| **Interrupted Gateway/Worker Reservation Before Sign Completes** | Supabase `status IN ('RESERVED', 'SIGNING')` | Returns `CUSTODY_SIGNER_IN_FLIGHT` until expired, then `retire_interrupted_custody_signer_operations()` moves row to `'EXPIRED'` | Forces explicit reauthorization and prevents duplicate transaction broadcast race. |
| **Gateway Crash After Returning Signed Envelope (`SIGNED`)** | Gateway SQLite `gateway_idempotency.status = 'SIGNED'` + Supabase `status = 'SIGNED'` | Restarted Gateway process + fresh `RemoteKmsSignerAdapter` return exact stored `rawSignedTxHex` + `txHash` on retry with same `idempotencyKey` + `intentDigest` (`IDEMPOTENT_REPLAY`) | Prevents minting a second nonce/transaction after network drop between gateway response and caller persistence. |

---

## 3. Observed Test & Verification Results

| Test Case | Environment | Observed Outcome |
|---|---|---|
| `test_peer_restart_retires_interrupted_signing_and_ceremony_sessions` | Rust SQLite WAL (`TempDir`) | **PASS** — Verifies reopening `DurableState::open` retires in-flight signing phase 1 & DKG ceremony phase 2 (`CUSTODY_PEER_SESSION_INTERRUPTED_RETIRED` / `CUSTODY_PEER_CEREMONY_INTERRUPTED_RETIRED`). |
| `test_production_config_fails_closed_without_tls_mtls_and_unique_identities` | Rust config validation | **PASS** — Verifies `DurableState::open(":memory:")` fails with `CUSTODY_STATE_FILE_PATH_REQUIRED`. |
| `custody-durable-store-and-worker-failover.test.ts` | TS Node with RPC mocks | **PASS** — Verifies missing `durableStore` throws `CUSTODY_SIGNER_DURABLE_STORE_REQUIRED`, unready schema throws `CUSTODY_SIGNER_DURABLE_STATE_NOT_READY`, `RESERVED -> SIGNED -> IDEMPOTENT_REPLAY` lifecycle, and `CUSTODY_SIGNER_IDEMPOTENCY_CONFLICT`. |
| `custody-mainnet-signer-rust-e2e.test.ts` step 6 | Independent local OS processes | **PASS** — Kills & respawns live `gateway` daemon on persistent `gateway-state.db` and confirms exact-byte `rawSignedTxHex` + `txHash` idempotent replay. |
| `rehearsal-mainnet-custody-signer.pg17.mjs` assertions #1–#14 | Disposable local **PostgreSQL 17** | **PASS (1/1)** — Applies `20261219100000` & `20261219110000` idempotently; verifies `check_custody_signer_durable_state_ready()`, `anon`/`authenticated` `permission denied`, `reserve_custody_signer_operation_v2`, `CUSTODY_SIGNER_ATTESTATION_REPLAY_DETECTED`, immutable audit events, and `retire_interrupted_custody_signer_operations()` expiring only expired `RESERVED` while keeping `SIGNED` intact. |
| `bun run test:pg17` (all 17 suites) | Disposable local **PostgreSQL 17** | **PASS (17/17)** |

---

## 4. Database Drift Caveat

- Local disposable PostgreSQL 17 verification proves DDL syntax, triggers, RLS, and idempotency against a staged migration subset (`20261216100000`, `20261217130000`, `20261218130000`, `20261219100000`, `20261219110000`), and `node scripts/check-migration-versions.mjs` verified `651` unique local migration prefixes. **None of these pending migrations were applied to live Supabase production (`eaiwgfxoiwxepinvcykg`) or staging.**
