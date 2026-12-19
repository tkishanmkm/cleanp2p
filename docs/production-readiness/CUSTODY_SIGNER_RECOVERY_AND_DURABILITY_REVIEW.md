# CUSTODY SIGNER RECOVERY AND DURABILITY REVIEW

**Branch:** `wayones/mainnet-custody-signer-security-fixes`  
**Release Capability Gate:** `PRODUCTION_FUNDS_CAPABILITIES.nonExportableSigner = false`

---

## 1. Defects Identified & Closures Applied

| Item | Detail |
|---|---|
| **Source Files** | `supabase/migrations/20261219110000_custody_signer_strict_recovery.sql`, `supabase/migrations/20261219120000_custody_authoritative_approvals.sql`, `supabase/rollbacks/20261219110000_120000_custody_rollback.sql`, `src/lib/custody/durable-signer-store.ts`, `src/lib/custody/non-exportable-signer.ts`, `src/jobs/withdrawalWorker.ts`, `src/jobs/sweeperWorker.ts`, `services/custody-signer/src/state/mod.rs`, `services/custody-signer/src/share_store/mod.rs`, `services/custody-signer/src/config.rs`, `services/custody-signer/src/peer/mod.rs` |
| **Closure Defects Fixed** | (1) `20261219110000` used wildcard constraint-drop loops, lacked explicit `SET search_path = pg_catalog, public` / schema qualification on `SECURITY DEFINER` RPCs, left legacy `reserve_custody_signer_operation` granted to `service_role`, and did not enforce non-null `attestation_id`/`attestor_key_id` + future `expires_at` at the trigger boundary. (2) `retire_interrupted_custody_signer_operations` was not wired into `SupabaseCustodySignerDurableStore` execution. (3) No tested transactional rollback script existed for `20261219110000`/`20261219120000` on populated tables. (4) `ShareKeyProtectionMode` needed fail-closed rejection of local file/env KEKs in `production_mode`. |
| **Remediation** | (1) Updated `20261219110000` with explicit named constraint drops (`custody_signer_operations_status_check`, `custody_signer_audit_events_event_type_check`), `SET search_path = pg_catalog, public` and schema-qualified objects on all `SECURITY DEFINER` functions, `trg_guard_custody_signer_ops_attestation_required` requiring non-null/non-blank `attestation_id` & `attestor_key_id` + future `expires_at`, revoked legacy v1 `reserve_custody_signer_operation` from `service_role`, and expanded `check_custody_signer_durable_state_ready()` to check tables, columns, indexes, constraints, `FORCE RLS`, triggers, and `service_role`-only grants. (2) Added `retireInterruptedOperations(operationId)` in `durable-signer-store.ts` wired as a controlled reservation preflight in `reserveOperation`, plus mandatory non-null `attestationId`/`attestorKeyId` checks. (3) Created `supabase/rollbacks/20261219110000_120000_custody_rollback.sql`, normalizing `EXPIRED`/`RETIRED` statuses to `'FAILED'` before restoring prior constraints so rollback succeeds cleanly on populated tables. (4) Preserved SQLite WAL (`PRAGMA synchronous = FULL`), `retire_interrupted_sessions_on_startup()`, `:memory:` rejection, and added `ShareKeyProtectionMode` failing closed in `production_mode` (`CUSTODY_PRODUCTION_FILE_OR_ENV_KEK_FORBIDDEN`, `CUSTODY_PRODUCTION_HSM_KMS_UNPROVISIONED`). |
| **Verification Scope** | **Locally implemented** and verified across **disposable PostgreSQL 17**, Rust SQLite WAL crash tests, TS failover tests, and cross-language E2E restarts; **NOT applied to live Supabase production/staging**. |

---

## 2. Exact-Byte Recovery vs. Interrupted Session Retirement

| Scenario | State Before Crash/Restart | Behavior After Restart | Why Safe |
|---|---|---|---|
| **Interrupted Peer Protocol Round (`1..3`)** | Peer completed DKLs23 round `1..3` in WAL DB; ephemeral round memory state is lost | `retire_interrupted_sessions_on_startup()` marks `phase_completed = -1`; subsequent RPC returns `CUSTODY_PEER_SESSION_INTERRUPTED_RETIRED` | Prevents unsafe/impossible resumption of mid-protocol multiplication state; forces fresh session ID & valid attestation. |
| **Interrupted Worker/Gateway Reservation (`RESERVED`/`SIGNING`)** | PostgreSQL `status IN ('RESERVED', 'SIGNING')` | Returns `CUSTODY_SIGNER_IN_FLIGHT` until expired; `retireInterruptedOperations(operationId)` (calling `retire_interrupted_custody_signer_operations`) transitions expired rows to `'EXPIRED'` | Allows controlled reauthorization after expiry without permitting concurrent duplicate broadcasts. |
| **Gateway Crash After Returning Signed Envelope (`SIGNED`)** | Gateway SQLite + PostgreSQL record `status = 'SIGNED'` | Restarted Gateway + fresh `RemoteKmsSignerAdapter` return exact stored `rawSignedTxHex` + `txHash` (`IDEMPOTENT_REPLAY`), untouched by retirement | Prevents minting a second transaction/nonce after network loss between Gateway response and worker persistence. |

---

## 3. Observed Test & Verification Results

| Test / Suite | Environment | Observed Outcome |
|---|---|---|
| `rehearsal-mainnet-custody-signer.pg17.mjs` | Disposable local **PostgreSQL 17** | **PASS (1/1 within 17/17 `bun run test:pg17`)** — Verifies `20261219100000`, `20261219110000`, `20261219120000`, `check_custody_signer_durable_state_ready()`, `anon`/`authenticated` denial, `reserve_custody_signer_operation_v2`, revoked v1 RPC, immutable audit triggers, `retire_interrupted_custody_signer_operations()`, **populated-table transactional rollback (`20261219110000_120000_custody_rollback.sql`), and clean re-apply**. |
| `tests/custody-durable-store-and-worker-failover.test.ts` | TS Node with RPC mocks | **PASS** — Verifies missing `durableStore`, unready schema, preflight `retireInterruptedOperations` invocation, exact-byte `IDEMPOTENT_REPLAY`, and `CUSTODY_SIGNER_IDEMPOTENCY_CONFLICT`. |
| `tests/custody-mainnet-signer-rust-e2e.test.ts` | Independent local OS processes | **PASS** — Kills & restarts live `gateway` daemon on `gateway-state.db` and confirms exact-byte `rawSignedTxHex` + `txHash` replay. |
| `test_peer_restart_retires_interrupted_signing_and_ceremony_sessions` | Rust SQLite WAL (`cargo test --release`) | **PASS** (within 11/11 Rust release suite) — Verifies SQLite startup retirement of interrupted signing & DKG sessions. |

---

## 4. Database Drift Caveat

- `node scripts/check-migration-versions.mjs` verified `652` local migration files with `652` unique prefixes. None of the custody migrations (`20261219100000`, `20261219110000`, `20261219120000`) have been applied to live Supabase (`eaiwgfxoiwxepinvcykg`). Reconcile existing production schema drift after verified backup/restore drills before applying them.
