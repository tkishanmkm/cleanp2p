# WAYONES — Stage 7 Final Commercial Release Decision

**Date:** 2026-12-18
**Repository:** `tkishanmkm/cleanp2p`
**Candidate Branch:** `wayones/production-hardening-20261215` (Pull Request [#112](https://github.com/tkishanmkm/cleanp2p/pull/112))
**Code Hardening SHA:** `7cfead2f1f64c167edd2650cf3f928f9b8454251`
**Live Production `main` (Unchanged):** `445458fd1e053df2b6eb1213ad93d636576ac539` (`https://wayones.onrender.com`)
**Production Supabase (`eaiwgfxoiwxepinvcykg`):** PostgreSQL `17.6.1.166`, `339` applied migrations, all kill switches locked

---

## Final Overall Verdict

> **Selected Verdict Option (`1–4`):**
> **`3. READY FOR PRODUCTION REVIEW, REAL FUNDS STILL DISABLED.`**

### Interpretation & Hard Guardrail
- The WAYONES candidate codebase (`wayones/production-hardening-20261215`) passes complete local typechecking, linting, builds (`next build` + `dist/worker.js`), `374` automated test-runner specs (`+ 7 bun test + 5 TSX scripts`), `21/21` local PostgreSQL 17 database/migration/`pg_dump`-`pg_restore` rehearsals, and `23/23` Playwright browser E2E tests, with every Stage 1–7 application security vulnerability fixed and fail-closed financial release interlocks intact.
- Therefore, PR `#112` IS ready for engineering/owner review and controlled post-migration deployment rehearsal **with customer funds, P2P trades, deposits, withdrawals, sweeps, Didit KYC (`WAYONES_DISABLE_DIDIT_KYC=true`), and Litecoin strictly disabled**.
- **Verdict `4. READY FOR LIVE COMMERCIAL FUNDS` is EXPLICITLY WITHHELD** because external hardware custody, commercial non-deprecated KYT, hosted database migration + PITR backups, persistent worker hosting, Didit live profile/billing/webhook verification, legal/compliance approvals, and independent third-party security/custody audits remain unfinished.

---

## Formal 13-Gate Commercial Release Matrix (`A–M`)

*Allowed statuses strictly enforced: `PASS` | `FAIL` | `BLOCKED` | `NOT VERIFIED`.*

| Gate | Assessment Area | Status | Evidence & Exact External Dependency / Reason |
|---|---|---|---|
| **A** | **Production custody signer** | **`BLOCKED`** | **`NON-EXPORTABLE SIGNER NOT PRODUCTION ATTESTED`**. Code fail-closed boundaries, `RemoteKmsSignerAdapter`, BIP-174 PSBT/EVM/TRON intent checks, worker lease hygiene (`7cfead2f`), and `2-of-3` PoC simulation tests pass (`nonExportableSigner = false`; legacy keys blocked in prod). **Blocked externally:** no 3-host independent HSM/MPC infrastructure, KMS KEK wrapping, `CUSTODY_SIGNER_*` Render secrets, formal key ceremony, or recovery drill provisioned. |
| **B** | **Transaction-level KYT** | **`BLOCKED`** | **`KYT NOT PRODUCTION VERIFIED`**. Stage 7 defaults `strictNonDeprecatedTxApproval = true` so PublicAML's live `Deprecation: true` on `/v1/tx-enrich` fails closed (`REVIEW`), and `LTC` stays disabled (`onchainScreening = false`). **Blocked externally:** `KYT_SCREENING_API_KEY` absent, commercial vendor SLA & non-deprecated TX screening endpoints across `BTC`/`ETH`/`BSC`/`TRON` not contracted or verified live. |
| **C** | **Database migration readiness** | **`BLOCKED`** | All `645` local migration files pass uniqueness checks (`check-migration-versions`), `306` version delta vs `339` live prod is reconciled, and `21/21` local PG 17 rehearsals pass. **Blocked externally:** production `eaiwgfxoiwxepinvcykg` stays on Free tier (`no PITR`), `tazvjyrdondcrdrkggqe` staging is schema-incompatible, and candidate Nov + `16` Dec forward migrations remain unapplied on hosted Supabase. |
| **D** | **Deposit and ledger safety** | **`BLOCKED`** | Code & local PG 17 invariants verified (non-crediting ingestion with `10s` timeouts & `50,000`-row cap, DB KYT+block-hash+confirmation trigger, double-entry conservation & negative checks). **Blocked externally:** `onchain_kyt_screenings` not in production DB, `TRON_SECONDARY_RPC_URL` absent at service level, and hosted `test:financial-integration` (`PAXONES_TEST_SUPABASE_*`) `[SKIPPED]`. |
| **E** | **Withdrawal and sweep safety** | **`BLOCKED`** | Code & local PG 17 invariants verified (row-scoped leases, durable pre-broadcast bytes, UTXO/nonce locks, Stage 7 `finally` heartbeat/provider cleanup). **Blocked externally:** depends on `Gate A` (external signer) and `Gate B` (commercial KYT). |
| **F** | **Persistent worker infrastructure** | **`BLOCKED`** | `src/worker.ts` + `src/jobs/worker-runtime.ts` implement cron overlap lock, bounded async shutdown drain, `/healthz` + `/readyz` HTTP probe, and cleanly bundle `dist/worker.js` (`640.9kb`). **Blocked externally:** live Render runs Free tier web (`512 MiB` / `0.15 vCPU`), zero dedicated always-on worker dyno provisioned, cron `17`/`18`/`19` inactive. |
| **G** | **Didit KYC** | **`BLOCKED`** | Read-only callback/sync + HMAC V2/V1 webhook lease + PII fingerprint minimization verified (`test:didit` `22/22`, `test:didit-webhook` `15/15` + script). **Blocked externally:** live `Gogoanim` app website/terms/privacy/redirect blank, `response_attributes` unfiltered, compliance profile missing, billing limited, webhook `cf2358b5` disabled, `WAYONES_DISABLE_DIDIT_KYC=true`. |
| **H** | **Web application security** | **`PASS`** | Complete Stage 1–7 application security verification passed (`stage7-app-security-and-worker-hardening.test.ts`, `api-route-regression-hardening.test.ts`, GCRA rate limiting, `AAL2` MFA, `SameSite=None` middleware CSRF, `/auth/2fa` redirect sanitizer, moderator bypass removal, URL SSRF, PG `LIKE` escape, CSV escape, Playwright `23/23`, `npm audit --omit=dev` `0` vulns). *(Accepted policy disclosure: Supabase Dashboard leaked-password protection intentionally disabled; live `wayones.onrender.com` remains on older `main` until merge/deploy.)* |
| **I** | **Backup and disaster recovery** | **`BLOCKED`** | Local PG 17 `pg_dump -Fc` -> `pg_restore` drill verified row/balance/RLS/trigger/constraint parity (`rehearsal-stage7-backup-restore-and-ledger.pg17.mjs`). **Blocked externally:** hosted `eaiwgfxoiwxepinvcykg` is on `tier_free` without managed PITR/automated backup-restore attestation; HSM/MPC share recovery drill unexecuted. |
| **J** | **Operational monitoring** | **`BLOCKED`** | `/api/health`, `/api/ready`, `/healthz`/`/readyz` probes, reconciliation, and integrity workers implemented. **Blocked externally:** Render health check path unconfigured, external pager alerting/log drain absent, `TRON_SECONDARY_RPC_URL` absent at service level. |
| **K** | **Regulatory and legal readiness** | **`BLOCKED`** | Owner compliance/legal checklist documented without fabricating facts. Live entity registration, jurisdictional scope, licensing/counsel sign-off, finalized Terms/Privacy/AML policy, and Didit Compliance Profile do not exist yet. |
| **L** | **Independent security review** | **`NOT VERIFIED`** | No independent external third-party penetration test, cryptographic/MPC implementation audit, or custody infrastructure security review has been performed. |
| **M** | **CI and release verification** | **`BLOCKED`** | Expanded `workflow_dispatch` CI workflow (`.github/workflows/quality-security.yml`), local `agentic-quality-gate.ps1` (`5/5` PASS), `test:all` (`0` fail), and `21/21` local PG 17 pass cleanly. **Blocked externally:** `test:financial-integration` (`PAXONES_TEST_SUPABASE_*`) remains `[SKIPPED]`, remote GitHub Actions run unexecuted to avoid free-tier quota use, and PR `#112` remains open awaiting human merge review. |

---

## Supporting Stage 7 Documentation Index

- [STAGE7_FINAL_AUDIT.md](file:///C:/Users/theki/wayones-release-audit-20261215/docs/production-readiness/STAGE7_FINAL_AUDIT.md)
- [STAGE7_CUSTODY_SIGNER_FINAL.md](file:///C:/Users/theki/wayones-release-audit-20261215/docs/production-readiness/STAGE7_CUSTODY_SIGNER_FINAL.md)
- [STAGE7_KYT_FINAL.md](file:///C:/Users/theki/wayones-release-audit-20261215/docs/production-readiness/STAGE7_KYT_FINAL.md)
- [STAGE7_DATABASE_ROLLOUT.md](file:///C:/Users/theki/wayones-release-audit-20261215/docs/production-readiness/STAGE7_DATABASE_ROLLOUT.md)
- [STAGE7_WORKER_INFRASTRUCTURE.md](file:///C:/Users/theki/wayones-release-audit-20261215/docs/production-readiness/STAGE7_WORKER_INFRASTRUCTURE.md)
- [STAGE7_DIDIT_FINAL.md](file:///C:/Users/theki/wayones-release-audit-20261215/docs/production-readiness/STAGE7_DIDIT_FINAL.md)
- [STAGE7_SECURITY_REVIEW.md](file:///C:/Users/theki/wayones-release-audit-20261215/docs/production-readiness/STAGE7_SECURITY_REVIEW.md)
- [STAGE7_EXTERNAL_OWNER_ACTIONS.md](file:///C:/Users/theki/wayones-release-audit-20261215/docs/production-readiness/STAGE7_EXTERNAL_OWNER_ACTIONS.md)
- [STAGE7_TEST_EVIDENCE.md](file:///C:/Users/theki/wayones-release-audit-20261215/docs/production-readiness/STAGE7_TEST_EVIDENCE.md)


## Current release-state correction — 2026-12-20, candidate e98d3eeb

This section supersedes the older December 18 migration counts, PR #112 reference, and earlier local-only PostgreSQL test descriptions above.

- Current source candidate: e98d3eebff2bf6763dc5357cd9b448a53416bc93 on wayones/full-app-production-closure-reconciled-20261220 and PR #113 head. PR #113 remains draft and unmerged. Live Render remains on main SHA 445458fd1e053df2b6eb1213ad93d636576ac539. No candidate deploy occurred.
- Production Supabase currently records 377 migrations through 20261220074816. The latest seven December 20 migrations are present in the production ledger and have exact local filenames. The current 686/377 crosswalk is documented in DATABASE_MIGRATION_RECONCILIATION.md and docs/release/migration-reconciliation-20261220.csv. There remain 202 local-only files requiring individual classification and 4 production-only ledger rows; no bulk migration push is safe.
- Production release controls remain locked: global kill switch true; new ads, new trades, transfers and withdrawals prevented; withdrawals and UTXO withdrawals disabled; financial cron jobs 17, 18, 19 inactive. No user wallet, wallet asset, ledger-entry or on-chain deposit rows were found in the latest read-only snapshot.
- The three P2P helper RPCs are now postgres-owned, empty-search-path SECURITY DEFINER, and service-role-only; the MFA AAL2 helpers use empty search paths and retain only the application grants required for the restrictive RLS policy contract.
- Hosted GitHub Actions runs #65 and #66 on candidate e98d3eeb both passed the disposable PostgreSQL 17 release matrix 35/35 with zero failures/skips, including custody migration and Vault export-control rehearsals, rollback isolation, P2P and KYT gates, backup/restore and ledger conservation. These are isolated rehearsal results and do not represent live production schema rollout or live database backup.
- The candidate production build generates all 31 static pages; worker bundle 687.2 kB; TypeScript passes; runtime npm audit reports 0 vulnerabilities. Full lint exits 0 but still emits a warning backlog. Browser E2E 23/23 is local/mock evidence only.
- Production custody is still not deployable: direct service_role mutation of custody_signer_operations remains granted, custody audit/approval/attestor tables are absent, signer status default remains SIGNED, and non-exportable external HSM/KMS signer peers, mTLS identities, operator key ceremony, address reconciliation and recovery drill are not proven.
- Commercial KYT remains blocked: no commercial SLA/quota and complete chain/address graph coverage has been proven for actual runtime use; Litecoin remains unsupported and disabled. Source-control release capability onchainScreening remains false.
- Didit remains live-but-unready: live KYC workflow costs $0.65/session, ongoing AML monitoring is enabled at an additional $0.07 per monitored entity/year, returned_data.response_attributes is null (all feature outputs returned), no compliance profile exists, no transaction-monitoring rules exist, and the V3 webhook is disabled with zero deliveries. No verification session was created.
- Free-tier hosted backup/PITR/restore, independent always-on custody peer infrastructure, legal entity/jurisdiction, AML operating program, terms/privacy, external security review and commercial scale remain unverified.

**Release verdict: NOT MAINNET OR COMMERCIAL READY.** Keep PR #113 draft. Do not merge/deploy or unlock ads, trading, deposits, transfers, withdrawals, sweeps or broadcast until external and operational gates are independently verified.


## Recovered production-only migration sources — current classification

Four production-only migration statements have exact archived SQL sources in supabase/recovered-production-migrations/. The current crosswalk calls them production_only_unmapped_source_recovered. This is source recovery only, not semantic equivalence with any local migration. The recovered SQL remains outside supabase/migrations/ and must never be replayed. The other 202 local-only migrations remain individually unclassified. The crosswalk builder's 5 regression tests pass.


## New security release blocker — PostgreSQL MAINTAIN permissions

The live database grants MAINTAIN to anon and authenticated on ads, p2p_ads and transfers, and anon has table-level SELECT on transfers. A source-controlled forward-only remediation is prepared at 20261220171000_revoke_browser_maintain_financial_table_privileges.sql with exact preflight/postflight and a disposable PG17 rehearsal. It preserves public-active ad reads, authenticated participant transfer reads and service-role writes. Static contract 3/3 is green; the actual PG17 rehearsal must pass on hosted Linux before the migration is applied. Production remains unmodified at this checkpoint.


## Resolved production database permission finding — 2026-12-20

The PostgreSQL 17 MAINTAIN and anonymous transfer SELECT issue has been corrected in live Supabase by migration 20261220120556 and independently verified. Public active-ad reads, authenticated participant transfer reads and service-role writes remain preserved. The migration crosswalk is refreshed to 687 local / 378 production entries, with 202 local-only records still requiring individual review. This targeted security remediation does not change the overall verdict: **NOT MAINNET OR COMMERCIAL READY**. Keep PR #113 draft and keep signer, on-chain screening, deposits, transfers, withdrawals, sweeps and broadcasts locked.


## Additional custody signer release blocker — direct table write ACL

Production custody_signer_operations still grants service_role direct INSERT/UPDATE because the durable signer RPC/audit schema is absent. A narrowly scoped interim migration and disposable PostgreSQL 17 role-switched rehearsal have been added, but the interim migration is not yet applied. It must pass hosted PG17 before the privilege is removed; service_role diagnostic SELECT is preserved. Do not activate signer functionality in this interim state.


## Current custody status correction — 2026-12-20

The interim custody signer direct-write lock has now been applied in production as migration 20261220122213 and independently verified. The earlier interim-candidate sections in this report are superseded: service_role is now SELECT-only on the empty pre-RPC operations table. The secure durable reservation/outcome/recovery RPCs and immutable audit schema remain missing, so custody is still unavailable and the signer must remain disabled. Current migration crosswalk is 688 local / 379 production with 348 exact matches and 202 local-only migrations still unclassified.


## Latest security/performance hardening candidate — 2026-12-20

Candidate 20261220134929_index_custody_approval_actor_foreign_keys.sql addresses the three Supabase-reported unindexed custody approval actor foreign keys. Local full production-hardening and TypeScript pass; static contract passes 9/9; migration prefix preflight 690/690. Await exact hosted PostgreSQL 17 release-matrix proof before any production application. Production remains unchanged by this candidate; financial controls and cron jobs remain closed.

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