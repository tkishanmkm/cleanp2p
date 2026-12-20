# WAYONES — Automated Test & Quality Gate Evidence (Phase 13)

*All automated verification commands below were executed locally against TypeScript, ESLint, Next.js build, `esbuild`, mocked unit/API/custody/Didit/PublicAML harnesses, Chromium Playwright against a local Next.js server, and isolated local PostgreSQL `17.12` clusters.*

## Verification Scope Notes (Non-Negotiable Honest Labeling)
- **Mocked Provider / Signer Suites:** Unit, API route, Didit, PublicAML, and `worker-non-exportable-signer-boundary.test.ts` execute real production code against mocked Supabase clients, mocked blockchain explorers/JSON-RPC, and ephemeral in-memory test keys/signers. They do **not** verify live external HSM/KMS, Didit live webhooks, or paid PublicAML SLA.
- **Local PostgreSQL `17.12` Rehearsals:** All `16` `tests/rehearsal-*.pg17.mjs` files initialize fresh disposable PG `17.12` clusters via `initdb.exe` + `postgres.exe` with local roles and schemas. They validate PostgreSQL 17 SQL, triggers, locks, and RLS semantics, **not** hosted Supabase Auth/PostgREST/Storage/pg_cron runtime.
- **Hosted Supabase Integration Skip:** Inside `bun run test:all`, `scripts/run-financial-integration-tests.mjs` checks for `PAXONES_TEST_SUPABASE_URL`, `PAXONES_TEST_SUPABASE_SERVICE_ROLE_KEY`, and `PAXONES_TEST_DB_ALLOW_MUTATIONS`. Because no separate disposable hosted Supabase project is configured (preventing any mutation to production/staging), this script skips explicitly (`[SKIPPED]`).
- **Playwright E2E (`npm run test:e2e`):** Executes `10` spec files in Chromium against `npm run dev` with isolated placeholder Supabase env vars (`http://127.0.0.1:54321`) and no live hosted database writes.

## Observed Verification Results

| Command | Exit Code | Pass / Fail / Skip | Environment / Notes |
|---|---:|---|---|
| `powershell -ExecutionPolicy Bypass -File .\scripts\agentic-quality-gate.ps1` | `0` | `5/5` gate checks PASS (`typecheck` PASS, `lint` PASS [0 errors, object-injection warnings], `test:e2e` `23 passed` in `7.0m`, `build` `31/31` static pages PASS, `npm audit --audit-level=high` PASS) | Local `next dev` + isolated env; full log stored under ignored `local-audit-logs/` |
| `bun run test:all` | `0` | `340` `node --test` / `tsx --test` assertions PASS (`0` fail), `7` `bun test` assertions PASS (`0` fail), `11/11` `test:pg17` rehearsals PASS, plus standalone TS/TSX scripts exited `0`; `1` script explicitly `[SKIPPED]` (`run-financial-integration-tests.mjs`) | Mocked unit/API/custody harnesses + live local PG `17.12` (`114.2s` for `test:pg17`); duration `2m42s` |
| `bun run test:didit` | `0` | `22` PASS, `0` fail, `0` skipped | Contract & initiation guards using mocked provider/DB |
| `bun run test:didit-webhook` | `0` | `15` PASS, `0` fail, `0` skipped | Webhook HMAC & DB migration contract checks (mocked webhook fixtures) |
| `bun run test:wallet-migration-candidates` | `0` | `10` PASS, `0` fail, `0` skipped | Static/migration SQL contract assertions |
| `bun run test:deposit-confirmation-safety` | `0` | `22` PASS, `0` fail, `0` skipped | Static/contract route & worker lease checks |
| Extra 5 `.pg17.mjs` suites (`rehearsal-internal-rls`, `rehearsal-legacy-postgres-only-secdef-search-path`, `rehearsal-private-service-table-deny-policy`, `rehearsal-trade-admin-identity-account-hold`, `rehearsal-withdrawal-admin-review-forward-hardening`) | `0` | `5` PASS, `0` fail, `0` skipped (`62.1s`) | Live disposable PG `17.12` clusters |
| `npm run build:worker` | `0` | `dist\worker.js` (`587.1kb`) built in `51ms` | Standalone Node worker `esbuild` bundle |
| `node scripts/check-migration-versions.mjs` | `0` | `641` scanned, `641` unique valid version prefixes (`PREFLIGHT PASSED`) | Local `supabase/migrations/` check |
| `npm audit --omit=dev` | `0` | `found 0 vulnerabilities` | Production dependency graph (full dev audit: 0 high/critical, 1 dev `glob` moderate advisory) |
| `git diff --check` | `0` | `0` whitespace/conflict issues | Repository hygiene check |

## Controlled PG `17.12` Load & Recovery Benchmark Output (`rehearsal-load-recovery-adversarial.pg17.mjs`)
- Hardware/pool: `hardwareCpus=8`, `poolMax=15`.
- `concurrentDebits`: `80` ops in `159.6ms` (`p50=2.46ms`, `p95=19.46ms`).
- `distributedRateLimit`: `200` ops in `202.6ms` (`p50=8.56ms`, `p95=52.69ms`).
- `escrowRace`: `40` concurrent release/cancel ops (`10` trades settled once) in `14.1ms` (`p50=3.32ms`, `p95=11.91ms`).
- `serializableOrderedRetry`: `16` concurrent bidirectional `SERIALIZABLE` transfers in `191.5ms` (`45` serialization retries, zero SQL `40P01` deadlocks).

---

## Stage 2 Security Hardening Addendum — Suite Additions & Runtime Compatibility

- **New Suites Registered in `package.json`:**
  - Under `test:production-hardening`: `tests/rate-limit-proxy-and-gcra-hardening.test.ts`, `tests/crypto-envelope-and-post-quantum.test.ts`, `tests/ai-assisted-attack-resistance.test.ts`.
  - Under `test:pg17` (now `12` suites in script + `5` standalone `.pg17.mjs` = `17` total PG 17 rehearsal suites): `tests/rehearsal-gcra-rate-limit.pg17.mjs`.
- **Runtime Compatibility Verified:**
  - **Node `v24.20.0` (OpenSSL `3.5.7`):** Supports `crypto.encapsulate`, `crypto.decapsulate`, `ml-kem-768`, `ml-dsa-65`, and `slh-dsa-sha2-128s`. Production Next.js (`next start`) and worker (`node dist/worker.js`) run under Node.
  - **Bun `1.4.4` (CLI script runner only):** Lacks `crypto.encapsulate` / `crypto.decapsulate` (`undefined`) and rejects `slh-dsa-sha2-128s`. `post-quantum.ts` fails closed (`PQ_RUNTIME_UNSUPPORTED`) if called under Bun, and `tsx --test` runs all PQ tests directly under Node `v24.20.0`.
- **Stage 2 Pre-Commit Suite Checkpoint (`npm audit --omit=dev` clean, ESLint zero warnings on new files):** `test:production-hardening` + `test:pg17` (`12/12`) exited `0`. Complete post-final-commit suite re-run outputs are reported in the final commit verification summary.

---

## Stage 3 Verification Addendum

- Added `tests/rehearsal-advisors-policy-consolidation.pg17.mjs` to `test:pg17` (`13` tests inside `test:pg17` + `5` standalone `.pg17.mjs` suites = **`18` total local PG `17.12` rehearsals**).
- Note on Hosted Integration Gate (`scripts/run-financial-integration-tests.mjs`): Because provisioning a new Supabase branch incurs recurring paid charges (`$0.01344/hour`) without explicit billing approval and `eaiwgfxoiwxepinvcykg`/`tazvjyrdondcrdrkggqe` must not be modified, `test:financial-integration` (`PAXONES_TEST_SUPABASE_*`) remains explicitly `[SKIPPED]` (`0` hidden skips; documented transparently as an unexecuted hosted integration gate).

---

## Stage 5 Verification Addendum (2026-12-18)

- **New Suites Registered in `package.json`:**
  - Under `test:production-hardening`: `tests/custody-threshold-mpc-poc.test.ts` (`4` assertions) and `tests/supabase-totp-mfa-aal2.test.ts` (`3` assertions), plus expanded `tests/publicaml-kyt-adapter.test.ts` (`11` total assertions).
  - Under `test:pg17`: `tests/rehearsal-supabase-mfa-aal2.pg17.mjs` (`14` suites inside `test:pg17` + `5` standalone `.pg17.mjs` suites = **`19` total local PostgreSQL `17.12` rehearsals**).
- **Verified Command Results (`wayones/production-hardening-20261215`):**
  - `bun run test:i18n`: PASS (`62` assertions across `test:i18n` — `34` + `18` + `8` + `2`, zero fail/skip).
  - `bun run test:all`: exit `0` — `41` `node`/`tsx` test blocks (`365` PASS, `0` fail, `0` internal test skips), `7` `bun test` assertions PASS, **`14/14`** `test:pg17` suites PASS (`137.4s`), standalone TSX scripts exit `0`; `1` explicit `[SKIPPED]` (`scripts/run-financial-integration-tests.mjs` missing `PAXONES_TEST_SUPABASE_*`).
  - Standalone `5` `.pg17.mjs` suites (`rehearsal-internal-rls`, `rehearsal-legacy-postgres-only-secdef-search-path`, `rehearsal-private-service-table-deny-policy`, `rehearsal-trade-admin-identity-account-hold`, `rehearsal-withdrawal-admin-review-forward-hardening`): **`5/5` PASS** (`51.4s`).
  - `bun run test:didit`: `22/22` PASS; `bun run test:didit-webhook`: `15/15` PASS; `bun run test:wallet-migration-candidates`: `10/10` PASS; `bun run test:deposit-confirmation-safety`: `22/22` PASS.
  - `npm run build:worker`: exit `0` (`dist\worker.js` `592.4kb` in `34ms`).
  - `node scripts/check-migration-versions.mjs`: exit `0` (`644` unique valid prefixes).
  - `npm audit --omit=dev`: exit `0` (`found 0 vulnerabilities`).
  - `powershell -ExecutionPolicy Bypass -File .\scripts\agentic-quality-gate.ps1`: re-run as final gate on candidate SHA (logged in `STAGE5_FINAL_LOCAL_REHEARSAL.md`).


## Candidate e98d3eeb final continuation checkpoint — 2026-12-20

Exact candidate SHA: e98d3eebff2bf6763dc5357cd9b448a53416bc93.

- TypeScript npm run typecheck: PASS.
- Next.js production build: PASS; 31/31 static pages generated.
- Worker bundle: PASS; dist/worker.js 687.2 kB.
- Runtime dependency audit: npm audit --omit=dev --audit-level=high PASS; 0 production vulnerabilities.
- Full lint exits successfully without errors; a broad warning backlog remains (object-injection heuristics, React Hook dependencies, legacy img use, and next lint deprecation). Warning-free lint is not claimed.
- npm run test:production-hardening: PASS, exit 0. Includes KYT, custody signer/attestor/mTLS, worker auth, funds-release controls, deposits, withdrawals, P2P, MFA and account cleanup contract checks.
- Didit suites: decision/contracts 25/25; webhook contracts 15/15.
- P2P safety suites: anti-spam/fraud 16/16; helper least-privilege 3/3.
- Deposit confirmation safety 22/22; wallet migration candidates 10/10.
- Internationalization/layout/presence groups: 34/34, 18/18, 8/8, and 2/2.
- Financial decimal arithmetic/parser: 4/4.
- Browser E2E: 23/23 passed in 409.48 seconds, as detailed in UI_E2E_ACCESSIBILITY_AUDIT_20261220.md.
- Hosted GitHub Actions runs #65 and #66 on this exact SHA both completed successfully. Each run reports migration prefix preflight 686/686, custody approval/lock-order 14/14, dedicated custody signer migration rehearsal 1/1, custody Vault export-control rehearsal 1/1, and full disposable PostgreSQL 17 release matrix **35/35, zero failures, zero skipped tests**. The matrix contains rollback isolation, the 12-migration December sequence, deposit/KYT gates, P2P safety/interlocks, backup/restore and ledger conservation, controlled load/recovery, MFA/RLS and worker/withdrawal authorization rehearsals. This is disposable CI evidence, not production migration execution or a backup of the live Supabase project.
- Hosted Supabase financial integration npm run test:financial-integration remains unexecuted because no separate schema-matched hosted test project/environment is provisioned; production and incompatible staging remain off-limits for mutation.

No test enabled a live Didit session, deposit, withdrawal, signing operation, sweep, broadcast, or customer-fund movement.


## Migration crosswalk recovered-source classification test — 2026-12-20

- scripts/rebuild-migration-crosswalk.mjs accepts the optional recovered-source crosswalk as a distinct input. It imports only rows marked production_only_unmapped_source_recovered, verifies the archive is present under the repository root, and preserves those rows without assigning a local migration version or filename.
- Four production ledger sources are recovered in supabase/recovered-production-migrations/, but they remain semantically unmapped and prohibited from replay.
- The expanded tests/migration-crosswalk-rebuild.test.mjs passes **5/5**. node scripts/check-migration-versions.mjs passes **686/686**.


## PostgreSQL 17 financial-table MAINTAIN privilege remediation candidate

- Live production catalog exposed effective MAINTAIN to anon/authenticated on ads, p2p_ads and transfers, and anon SELECT on transfers.
- Added forward-only migration 20261220171000_revoke_browser_maintain_financial_table_privileges.sql with owner/RLS/policy/grant preflight, limited revokes, preserved ad/participant/service grants and explicit postflight checks.
- Added static migration tests: 3/3 pass. Added disposable PG17 role-switched rehearsal to test:pg17 (idempotent reapply, anon ad reads, denied anon transfer reads, authenticated participant reads, service_role write/maintenance preservation). Local PG17 was skipped because the connected Windows identity is an administrator; no guard bypass was attempted. Await hosted PG17 validation before any production application.
- Migration has not been applied to live Supabase; live privileges remain unchanged until the hosted integration gate passes.


## Live financial-table privilege remediation — final evidence (2026-12-20)

- Hosted PG17 push run #70 on candidate 6f138565 completed successfully. Dedicated custody signer migration rehearsal 1/1; custody Vault export-control rehearsal 1/1; full PostgreSQL 17 release matrix **36/36, 0 failures, 0 skips**. The newly added financial-table MAINTAIN rehearsal passed: it seeded inherited/direct browser MAINTAIN and PUBLIC/anon transfer SELECT, applied the new migration twice, then proved browser MAINTAIN/anon transfer read were denied while public ad SELECT, authenticated participant transfer SELECT, service-role SELECT/INSERT/UPDATE and service-role MAINTAIN remained intact.
- Hosted PR signer run #157 on candidate 6f138565 completed successfully: 17 Rust tests, cargo fmt and Clippy with warnings denied all passed.
- Production security migration 20261220120556 was then applied and independently postflighted as described in DATABASE_MIGRATION_RECONCILIATION.md.
- Local static security + crosswalk contracts: 8/8. TypeScript, node syntax check, git diff --check and migration version preflight 687/687 passed. The local PG17 runner is intentionally skipped under this Windows administrator identity; the hosted Linux PG17 test is the integration proof.
- Current production migration count 378; crosswalk 687/378 with 347 exact, 25 timestamp/name aliases, 2 semantic matches, 107 baseline, 4 empty placeholders, 202 local-only unclassified and 4 recovered production-only unclassified statements.

No funds-moving flag was enabled, no Render deployment was performed, and no Didit session, signer operation, sweep or broadcast was executed.


## Custody signer interim direct-write lock — local verification (2026-12-20)

- Candidate migration 20261220122213_revoke_direct_custody_signer_table_writes.sql is a narrow pre-RPC lock; it preserves service_role SELECT and removes all direct mutation rights, but only if the empty terminal-status schema and service-only RLS contract match exactly.
- Static migration contract tests: 3/3 PASS. Rehearsal JavaScript syntax check: PASS.
- Local npm run test:production-hardening: PASS, exit 0; new custody lock static tests 3/3, financial-table privilege tests 3/3, crosswalk tests 5/5, and all existing KYT/custody/P2P/deposit/withdrawal/MFA/account-cleanup suites passed.
- TypeScript typecheck: PASS. git diff --check: PASS. Local migration prefix preflight: 688/688.
- Disposable PostgreSQL 17 rehearsal: SKIPPED on Windows because the connected identity is in the local Administrators group. No bypass attempted. Candidate awaits hosted Linux PG17 proof.
- No live custody ACL, status default, table data, release flag or signer setting has been changed by this candidate.


## Interim custody signer direct-write lock — production application evidence (2026-12-20)

- Hosted GitHub Actions push run #74 on commit 25423b74 completed successfully. Migration prefix validation 688/688; dedicated signer migration 1/1; Vault export-control 1/1; full PostgreSQL 17 matrix **37/37, zero failures, zero skips**. The interim custody lock rehearsal explicitly proved service_role read-only SELECT, denied direct INSERT/UPDATE, denied authenticated access, and idempotent migration application.
- Production migration 20261220122213 was applied only after that hosted rehearsal passed.
- Independent live postflight: custody_signer_operations remains empty; postgres-owned, RLS/FORCE RLS, terminal-only status/default unchanged; existing RLS service-only policy unchanged; service_role SELECT true; service_role INSERT/UPDATE/DELETE/TRUNCATE/REFERENCES/TRIGGER false; anon/authenticated SELECT/INSERT false; no column-level write ACLs remain.
- Supabase migration ledger 379 entries, latest 20261220122213. Rebuilt crosswalk 688/379: 348 exact, 25 timestamp/name aliases, 2 semantic matches, 107 pre-bootstrap, 4 zero-byte, 202 local-only unclassified, 4 recovered production-only source archives still semantically unmapped.
- Local full production-hardening passed, typecheck passed, all static contracts passed 11/11, migration prefix 688/688, diff-check passed. Local PG17 skipped on the Windows administrator identity by design; hosted Linux PG17 is the actual database proof.
- The separate signer Rust quality workflow on the current code commit is still being checked; the database privilege remediation does not change Rust signer code.


## Custody approval FK indexing candidate — local verification (2026-12-20)

- Added forward-only candidate migration 20261220134929_index_custody_approval_actor_foreign_keys.sql.
- Static custody-schema-migration-preflight.test.mjs: 9/9 pass; authenticated custody approval search-path tests: 4/4 pass.
- Full npm run test:production-hardening: PASS, exit 0; TypeScript PASS; migration prefixes 690/690; git diff --check PASS.
- End-to-end custody PG17 harness syntax check passes and includes the migration in apply and reapply phases, with post-apply checks for all three indexes.
- Local PG17 rehearsal is SKIPPED (not passed) because the Windows identity is an administrator. Hosted Linux PG17 must pass before any production application.
- Supabase production ledger remains at 391 entries through 20261220134610. The new index migration is only a local candidate and is not recorded in production.

## Stage XCVI — 20 December account closure and KYC least-privilege production application

This section is the latest production snapshot and supersedes older migration counts and the earlier local-only status for the two migrations named below.

- Supabase production ledger: **395 recorded migrations**. Local source tree: **692 versioned SQL files**.
- Rebuilt crosswalk: **352 exact version matches**, 36 timestamp/name aliases (not semantic proof), 2 verified semantic-effect matches, 107 pre-bootstrap baselines, 4 zero-byte placeholders, **191 local-only files still requiring individual classification**, 4 recovered production-only SQL sources remaining semantically unmapped and non-replayable, and 1 further production-only record without recovered source.
- Applied the exact Supabase-generated versions and renamed the local files to match: 20261220161923 account_deletion_public_anonymisation and 20261220162003 kyc_regulatory_declarations_and_access. Both have live postflight proof and are now exact-version rows in the migration crosswalk.
- Account deletion finalizer is postgres-owned SECURITY DEFINER with empty search_path and postgres-only EXECUTE. It now enforces the already-installed lease claim dependency, clears public profile identity fields and minimises optional Auth metadata only when invoked for a due DELETION_PENDING account.
- The durable B2 cleanup queue copies avatar/photo URL values before the profile is anonymised. The separate cron worker uses those copied values to delete validated user-scoped B2 avatar objects and marks the lease complete. Live queue state: 0 rows, 0 pending, 0 completed, 0 leased. No pg_cron job currently schedules the finalizer or cleanup worker; neither was invoked or activated.
- Live profile postflight: 2 total profiles, 0 pending deletions, 0 deleted profiles. No account or Auth row was changed by migration application.
- KYC regulatory declaration table is private, RLS+FORCE RLS, service-role SELECT/INSERT only, immutable and currently empty. Browser roles have no SELECT on kyc_verifications; service_role has SELECT only. The Didit webhook is the only runtime reader and uses service_role; KYC state writes remain through the postgres-owned RPC boundary.
- Hosted PostgreSQL 17 run #82 on commit b03004dcf3a29ec0dc81ab6466bebbcb586f3ccc passed the full matrix 37/37, zero failures and zero skips. It included both account closure/anonymisation and KYC minimisation rehearsals, the custody approval/lock-order 15/15 group, durable custody migration 1/1 and Vault export-control 1/1.
- Full local production-hardening on the filename-aligned tree passed, exit 0 in 60.14 seconds; TypeScript and edge-worker checks/build were included. Local PG17 remains skipped under the Windows Administrators-token guard; hosted Linux PG17 is the runtime database evidence.
- Do not apply the later 20261220290000 maintenance-scheduling migration yet. It would add maintenance schedules and could begin processing due account closures once Vault prerequisites are present. The finalizer remains unscheduled until the owner has reviewed Vault secrets, the retention decision and the B2 cleanup operating procedure.

**Overall release remains NOT MAINNET OR COMMERCIAL READY.** External custody HSM/KMS peer provisioning and ceremony, production mTLS/address reconciliation/recovery, commercial KYT coverage/SLA, Didit compliance profile/webhook/data minimisation, support-admin reauthentication after TOTP expiry, complete migration classification, backup/restore and legal/AML operating gates remain outstanding. Keep PR #113 draft, do not deploy the candidate and do not unlock financial capabilities.
## Stage XCVII — Support Admin signed-session reauthentication (2026-12-20)

- Added a dedicated /support-admin/reauth page outside the full-admin layout, plus a strictly scoped POST endpoint. It requires an authenticated identity, enabled support grant, unrestricted active profile, canonical exclusion of full-admin identities, enrolled TOTP and the persistent 2FA rate limit.
- Failed, rate-limited and successful attempts are written to support_admin_activity; no cookie is issued unless the TOTP is valid, rate-limit reset succeeds and the audit insert succeeds.
- Success issues only the ordinary signed administrator 2FA session cookie. It does not activate/extend a support emergency session and does not consume an emergency use. Emergency-session activation remains a separate, fresh-TOTP action after reauthentication.
- Middleware permits only the exact support reauthentication page and endpoint within the scoped support route gate. An expired signed TOTP session routes to the support reauthentication page; an expired/revoked emergency grant routes back to the read-only support dashboard. The route is no-indexed and excluded in robots.
- Focused support reauthentication contract tests: **5/5 pass**. Complete support-admin hardening contract group in the latest full suite: **11/11 pass**. Existing support scope and Superadmin-only route checks remain in force.
- Latest full npm run test:production-hardening after implementation and UX redirects: **PASS, exit 0, 67.04s**.
- Next.js build compiled and reached final lint/type validation; a final explicit build exit marker is being captured before commit.
- Limitation: no real support account/browser was used for a live TOTP reauthentication session. The browser E2E lifecycle remains an operational validation item; static contracts and compile/build evidence do not substitute for it.

**Release status remains NOT READY.** This change does not enable support financial controls, create emergency sessions automatically, change global financial gates or address the independent custody HSM/KMS, KYT, Didit compliance, migration-classification and legal/operational blockers.