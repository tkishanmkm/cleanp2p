# WAYONES — Stage 7 Automated Verification & Test Evidence

**Date:** 2026-12-18
**Branch:** `wayones/production-hardening-20261215`
**Verified Stage 7 Code Commit SHA:** `7cfead2f1f64c167edd2650cf3f928f9b8454251`
**Production `main` Verified Unchanged:** `445458fd1e053df2b6eb1213ad93d636576ac539`
**Runtimes Executed:** Node `v24.20.0` (OpenSSL `3.5.7`), Bun `1.4.4`, Local PostgreSQL `17` (`psql`/`initdb`/`pg_dump`/`pg_restore`)

---

## 1. Test Scope Disclosure (Simulated Local vs Hosted/Live)

- **Custody Signer & MPC Tests:** Executed locally with ephemeral test-only keys and in-process gateway mocks (`threshold-mpc-poc.ts`, `custody-stage6-adversarial.test.ts`). Do **not** attest real multi-host hardware/MPC custody.
- **KYT Screening Tests:** Executed locally with HTTP `Response` mocks matching saved OpenAPI `3.1.0` contracts (`publicaml-openapi-2026-12-18.json`) and an isolated Stage 7 test asserting default `Deprecation: true` escalation (`REVIEW`). Live commercial KYT SLA remains unverified.
- **PostgreSQL 17 Suites (`21/21`):** Executed locally on fresh disposable PostgreSQL `17` clusters (`initdb` -> migrations -> `pg_dump -Fc` -> `pg_restore` -> SQL/RLS/trigger assertions -> cleanup). Local PostgreSQL `17` does **not** replace hosted Supabase migration and backup execution.
- **Skipped Integration Check (`1` explicit skip):** `scripts/run-financial-integration-tests.mjs` exited `[SKIPPED]` inside `bun run test:all` because no separate disposable hosted Supabase project (`PAXONES_TEST_SUPABASE_URL`, `PAXONES_TEST_SUPABASE_SERVICE_ROLE_KEY`, `PAXONES_TEST_DB_ALLOW_MUTATIONS`) is configured.

---

## 2. Exact Executed Suites & Observed Outcomes (Code State `7cfead2f`)

| Command / Suite | Exit Code | Exact Observed Results |
|---|---:|---|
| `node scripts/check-migration-versions.mjs` | `0` | **`645` migration files scanned, `645` unique valid version prefixes** (`PREFLIGHT PASSED`). |
| `npm run typecheck` | `0` | TypeScript `tsc --noEmit`: **`0` errors**. |
| `npm run lint` | `0` | Next.js ESLint: **`0` errors** (pre-existing `security/detect-object-injection`, `@next/next/no-img-element`, `react-hooks/exhaustive-deps` warnings remain). |
| `npm run build:worker` | `0` | `esbuild` bundled `dist\worker.js` (**`640.9kb`** in `50ms`). |
| `npm audit --omit=dev` | `0` | **`0` vulnerabilities** in production runtime dependencies. |
| `bun run test:production-hardening` | `0` | **`14` runner blocks: `130` assertions passed, `0` failed, `0` skipped** (includes **`6/6` Stage 7 tests** in `tests/stage7-app-security-and-worker-hardening.test.ts` + `18` custody POC/adversarial + `14` KYT + `11` GCRA/PQ/AI/AAL2 + `19` vault/worker + `18` P2P gates + `9` UTXO + `5` signer boundary + `6` API regression + `5` provisioning gate + `4` KYT deposit trigger + `3` readiness + `1` Node pin). |
| `bun run test:all` | `0` | Combined run: **`374` Node/TSX test-runner assertions passed, `0` failed** (`test:i18n` `62` + core hardening `166` + `test:production-hardening` `130` + `test:pg17` `16` suites); **`7` `bun test` specs passed** (`4 + 3`); **`5` standalone console-PASS TSX scripts passed**; **`1` explicit `[SKIPPED]`** (`run-financial-integration-tests.mjs`). |
| `npm run test:didit` | `0` | **`22` passed, `0` failed**. |
| `npm run test:didit-webhook` | `0` | **`15` assertions + `didit-webhook-persistence-contract.test.mjs` PASS (`0` failed)**. |
| `npm run test:deposit-confirmation-safety` | `0` | **`22` passed, `0` failed**. |
| `npm run test:wallet-migration-candidates` | `0` | **`10` passed, `0` failed**. |
| `5` Standalone `.pg17.mjs` Rehearsals | `0` | **`5/5` passed** (`rehearsal-internal-rls`, `rehearsal-legacy-postgres-only-secdef-search-path`, `rehearsal-private-service-table-deny-policy`, `rehearsal-trade-admin-identity-account-hold`, `rehearsal-withdrawal-admin-review-forward-hardening`). **Total Local PG 17 Suites: `21/21` PASS** (including `tests/rehearsal-stage7-backup-restore-and-ledger.pg17.mjs` real `pg_dump -Fc -> pg_restore` rehearsal). |
| `powershell -ExecutionPolicy Bypass -File .\scripts\agentic-quality-gate.ps1` | `0` | **`5/5` checks PASS** ([agentic-quality-gate-20261218-144218.md](file:///C:/Users/theki/wayones-release-audit-20261215/local-audit-logs/agentic-quality-gate-20261218-144218.md)): TypeScript PASS, ESLint PASS, **Playwright E2E `23 passed (6.2m)`**, **Next.js `15.5.31` build PASS (`31/31` static pages, `103 kB` shared First Load JS)**, Dependency audit `--audit-level=high` PASS (`5` moderate severity advisories in full dev tree). |

---

## 3. Read-Only Production Integrity Confirmed After Code Edits (`eaiwgfxoiwxepinvcykg`)

- `applied_migrations`: `339` (unchanged)
- `wallets`, `wallet_assets`, `onchain_deposits`, `ledger_entries`: all `0`
- Missing candidate tables in production: `asset_networks`, `onchain_kyt_screenings`, `api_rate_limit_buckets`, `custody_signer_operations` all `null`
- Safety locks: `global_kill_switch_active = true`, `withdrawals_enabled = false`, `prevent_new_ads = true`, `prevent_new_trades = true`, `prevent_transfers = true`, `prevent_withdrawals = true`, cron jobs `17`, `18`, `19` `active = false`.
