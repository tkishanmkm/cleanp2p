# WAYONES — Stage 6 Custody, KYT & PostgreSQL 17 Test Evidence

**Date:** 2026-12-18  
**Branch:** `wayones/production-hardening-20261215` (Pull Request [#112](https://github.com/tkishanmkm/cleanp2p/pull/112))  
**Base Commit Reconciled:** `4c3d78f359a96a76b77c55a5fe570ead23b3efa7` (`origin/wayones/production-hardening-20261215` & `refs/pull/112/head` prior to Stage 6 commit)  
**Production `main` Verified Unchanged:** `445458fd1e053df2b6eb1213ad93d636576ac539` (`origin/main`)  
**Runtimes Verified:** Node `v24.20.0`, Bun `1.4.4`, Local PostgreSQL `17` binaries

---

## 1. Test Scope Disclosure (Simulated / Local vs Live External)

- **Custody Signer Tests (`tests/custody-stage6-adversarial.test.ts`, `tests/custody-threshold-mpc-poc.test.ts`):** Simulated using ephemeral test-only keys generated inside local Node `v24.20.0` processes and an in-process HTTP/HMAC gateway mock (`createInProcessRemoteGatewayFetch`). Does **not** prove multi-host network HSM/MPC operational custody.
- **PublicAML KYT Tests (`tests/publicaml-stage6-kyt-adversarial.test.ts`, `tests/publicaml-kyt-adapter.test.ts`):** Verified against deterministic local mock HTTP `Response` objects matching the saved live `OpenAPI 3.1.0` contract ([publicaml-openapi-2026-12-18.json](file:///C:/Users/theki/wayones-release-audit-20261215/docs/production-readiness/specs/publicaml-openapi-2026-12-18.json)). Live production API SLA, paid quota, and warning-free commercial TX screening remain unverified.
- **PostgreSQL 17 Tests (`test:pg17` + 5 standalone `.pg17.mjs`):** Executed against disposable local PostgreSQL 17 instances (`initdb` -> fresh cluster -> migrations -> SQL/RLS/trigger assertions -> cleanup). Local PostgreSQL 17 results do **not** replace hosted Supabase staging/production backup and migration drills.

---

## 2. Exact Executed Verification Commands & Observed Results (Post-Final Code Edit)

| Command / Suite | Result | Observed Counts & Details |
|---|---|---|
| `bun run test:production-hardening` | **PASS (`0`)** | `13` `node`/`tsx --test` blocks: **`124` passed, `0` failed, `0` skipped** (includes `custody-stage6-adversarial.test.ts` 3/3 scenarios covering 30 custody vectors & `publicaml-stage6-kyt-adversarial.test.ts` 3/3 scenarios covering 38 KYT/worker vectors). |
| `bun run test:all` | **PASS (`0`)** | **`40` `node`/`tsx` blocks: `367` passed, `0` failed, `0` internal skips**; `bun test`: **`4 + 3 = 7` passed, `0` failed**; `test:pg17`: **`15/15` PostgreSQL 17 suites passed, `0` failed, `0` skipped** (including `tests/rehearsal-stage6-custody-kyt-audit.pg17.mjs`); plus `13` standalone `tsx` script suites passed; **`1` explicit `[SKIPPED]`** (`scripts/run-financial-integration-tests.mjs` — separate disposable hosted Supabase project env vars `PAXONES_TEST_SUPABASE_URL`, `PAXONES_TEST_SUPABASE_SERVICE_ROLE_KEY`, `PAXONES_TEST_DB_ALLOW_MUTATIONS` absent). |
| 5 Standalone `.pg17.mjs` Rehearsals | **PASS (`0`)** | **`5/5` passed, `0` failed** (`rehearsal-internal-rls`, `rehearsal-legacy-postgres-only-secdef-search-path`, `rehearsal-private-service-table-deny-policy`, `rehearsal-trade-admin-identity-account-hold`, `rehearsal-withdrawal-admin-review-forward-hardening`). Combined local PG 17 total: **`20/20` suites passed**. |
| `powershell .\scripts\agentic-quality-gate.ps1` | **PASS (`0`)** | `5/5` gate checks passed (`local-audit-logs/agentic-quality-gate-20261218-134954.md`): **TypeScript `tsc --noEmit` PASS**, **ESLint PASS (0 errors)**, **Playwright E2E `23 passed (6.6m)`**, **Next.js `15.5.31` build PASS**, **`npm audit --audit-level=high` PASS**. |
| `npm run build:worker` | **PASS (`0`)** | Bundled `dist\worker.js` (`633.6kb`) cleanly in `32ms`. |
| `npm audit --omit=dev` | **PASS (`0`)** | `found 0 vulnerabilities` across runtime dependencies. |
| `node scripts/check-migration-versions.mjs` | **PASS (`0`)** | `645` migration `.sql` files scanned, `645` unique valid version prefixes (includes `20261218130000_kyt_evidence_audit_and_signer_intent_binding.sql`). |
| Stage 6 Targeted ESLint (`custody/*` & `compliance/*`) | **PASS (`0`)** | `0` ESLint errors across all Stage 6 custody and KYT modules (`27` pre-existing-pattern `security/detect-object-injection` warnings). |

---

## 3. Read-Only Production Supabase Integrity Confirmation (`eaiwgfxoiwxepinvcykg`)

Executed read-only SQL check after all Stage 6 code edits:
- `applied_migrations`: **`339`** (unchanged)
- `asset_networks`: `null` (not applied)
- `onchain_kyt_screenings`: `null` (not applied)
- `custody_signer_operations`: `null` (not applied)
- Customer/financial rows: `wallets = 0`, `onchain_deposits = 0`, `ledger_entries = 0`
- Cron jobs `17`, `18`, `19`: all `active = false`
- Interlocks: `global_kill_switch_active = true`, `withdrawals_enabled = false`, `prevent_new_ads = true`, `prevent_new_trades = true`, `prevent_transfers = true`, `prevent_withdrawals = true`.
