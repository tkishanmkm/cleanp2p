# WAYONES release-readiness audit — 2026-12-16

## Decision

**NOT APPROVED FOR COMMERCIAL LAUNCH.** The current hardening branch compiles and its focused contract suites pass, but the custodial wallet system is not operationally provisioned, production and source deployment are out of sync, database-backed migration rehearsals and live provider tests remain incomplete, and final Didit provider configuration is intentionally pending.

This audit did not enable customer deposits, signing, sweeps, withdrawals, or asset transfers. No customer balance, wallet, address, ledger, or transaction record was created or changed.

## Production safeguards verified

Production Supabase project `eaiwgfxoiwxepinvcykg` remains healthy. The live migration ledger contains 338 migrations. The five 2026-12-15 worker/RLS, private-table deny, SECURITY DEFINER search-path, withdrawal identity/totals, and trade account-hold hardening migrations are present in production and their committed release-branch source was matched by Git blob SHA. The separate `cleanp2p-staging` project is healthy but has only five migrations, latest `20261129030108`; its schema is not a safe substitute for production and is 333 migration versions behind the production ledger.

The following production gates remain closed:

- `platform_settings.withdrawals_enabled = false`
- `platform_settings.global_kill_switch_active = true`
- `platform_settings.utxo_withdrawals_enabled = false`
- `system_settings.prevent_withdrawals = true`
- `system_settings.sell_ad_inventory_enabled = false`
- `system_settings.admin_dispute_split_settlement_enabled = false`

Custody inventory remains empty: `wallets = 0`, `user_deposit_addresses = 0`, and `hot_wallet_config = 0`. `deposit_addresses` has four legacy rows, all inactive, all without a matching Auth user and without an xpub fingerprint. No normalized duplicate address or cross-registry ownership collision was found. Keep these rows quarantined; do not activate or delete them, and do not add cascading ownership cleanup until late-deposit attribution and archival policy is reviewed.

Production Supabase Cron dispatch was made safer during this audit. Cron job 17 `wayones-production-deposit-sweeper-dispatch` and job 18 `wayones-production-withdrawal-worker-dispatch` are now inactive. Job 19 `wayones-deposit-confirmation-worker` was already inactive and remains inactive. Read-only reconciliation (job 14), market-price updates (job 15), and presence expiry (job 16) remain active. These are scheduler interlocks, not proof of worker readiness.

## Code hardening and validation

The release working tree includes changes addressing these reviewed boundaries:

- EVM provider selection, network aliases, USDT contract lookup, canonical custody secret-name mapping and confirmation thresholds now use explicit own-key allowlists. Unsupported network names no longer fall through to Ethereum RPC.
- Sweeper/confirmation RPC selection uses explicit Ethereum, BSC and Tron routing; unsupported chains fail closed. Sweep price lookup no longer constructs a fallback ticker or falls back to an unrelated price asset.
- UTXO remote raw-transaction responses are streamed with byte caps; hex and signed transaction inputs are bounded and byte-aligned.
- Financial amount parsing in EVM, TRON, BTC/LTC and transfer-evidence helpers is length/precision bounded, preserving canonical base-unit conversion and specific TRON precision errors.
- Didit approval validation checks `session_kind` whether it is on the webhook envelope or decision object; a business/organization session cannot qualify as an individual user KYC approval.
- Runtime `semver` dependency resolution was moved to patched 6.3.2/7.8.6 releases. Production-only dependency audit reports zero vulnerabilities. Five moderate advisories remain in the development-only ESLint/glob/rimraf dependency chain; a forced remediation would perform a breaking ESLint major upgrade and was not applied.

Verified tests and build gates in this audit:

| Gate | Result |
|---|---:|
| TypeScript `bun run typecheck` after final Didit decision change | PASS |
| Didit configuration, decision, initiation, migration/security contracts | 32 passed |
| Didit webhook signature, event, persistence and retry contracts | 20 passed |
| Production hardening contracts | 51 passed |
| Wallet migration candidate contracts | 10 passed |
| Deposit-confirmation safety contracts | 22 passed |
| Financial amount and chain-evidence tests | 41 passed |
| API amount-boundary contracts | 6 passed |
| RPC routing / bounded response / amount parser tests | 7 passed |
| Custody-vault and worker-config tests | 19 passed |
| Confirmation-worker approval/dispatch/health contracts | 19 passed |
| Additional P2P/API security contracts | 46 passed |
| Typed JSON/media validation contracts | 23 passed |
| Playwright browser suite (local mocked Supabase) | 15 passed |
| Worker bundle build | PASS (latest observed bundle approximately 482 KB) |
| Optimized Next.js build on exact final source | PASS: exit code 0; 32/32 static pages generated; API routes compiled; build traces completed |
| PostgreSQL 17 disposable migration rehearsals | NOT RUN: Windows administrator context could not start the disposable database |
| Database-backed P2P/financial integration suites | BLOCKED: no dedicated schema-matched test database configured; test guards correctly refuse production credentials |

Lint completes with exit code 0 but has a substantial warning backlog, including security-plugin object-injection and regex warnings. It must not be represented as a warning-free security review.

## Didit — intentionally last provider setup

Source-level integration checks pass. Configuration is designed to fail closed for missing/invalid API key, application/workflow UUIDs, webhook secret, callback origin, environment or API URL. The canonical webhook validates bounded UTF-8 bodies, V1 raw-body and V2 canonical HMAC signatures, timestamp freshness, application/workflow/environment, registered session ownership and durable idempotency; state mutation is performed through the atomic KYC RPC. Approval also requires all configured identity/liveness/face-match/AML/IP-analysis result arrays to be approved and a valid adult date of birth.

No Didit credential values were read, printed, written or changed. No provider session or billable request was created. Workflow publication, provider billing/quota, live webhook delivery, exact live credentials and production callback reachability remain unverified and are intentionally left for the user's final Didit configuration step.

## Deployment and source-control blockers

Render service `wayones` at `https://wayones.onrender.com` is still live from `main` commit `445458fd1e053df2b6eb1213ad93d636576ac539` (2026-12-12). Render auto-deploy is enabled. The production database has the five 2026-12-15 hardening migrations, while deployed application code is older; production source and app are therefore not yet release-aligned.

The working branch is `wayones/production-hardening-20261215`, 22 commits ahead of `origin/main` and zero behind. The release worktree has 120 tracked modified files and 24 untracked files, including pre-existing unrelated work. It was not reset, stashed, staged, committed, pushed, merged, or deployed. Promoting this dirty worktree directly would risk including unrelated changes and triggering an automatic production deployment. A curated clean release commit and controlled merge/deploy are still required.

## Remaining launch gates

1. Complete a clean, schema-faithful PostgreSQL 17 replay of all unapplied migration candidates and validate live RPC signatures/grants against the exact release commit.
2. Provision and attest the real non-exportable custody signer/key service and secure provisioning path. Current wallet/hot-wallet registries are empty; no production signing or broadcast test has been performed.
3. Complete KYT/sanctions/wallet-screening provider integration and operational policy tests before enabling customer deposits, sweeps or withdrawals.
4. Reconcile the four orphaned legacy deposit-address records under a reviewed late-deposit policy.
5. Complete safe staging-backed, end-to-end financial integration tests and chain-provider quorum/timeout/reorg/finality tests across ETH/ERC20, BSC/BEP20, Tron/TRC20, BTC and LTC. Do not use production credentials for test mutations.
6. Finish ESLint/security warning triage and review the remaining development dependency advisories.
7. Complete the user's final Didit environment/key/workflow setup, provider-side publication/quota check, and live signed-webhook verification. Keep Didit last; do not store secrets in this report.
8. Prepare a clean, reviewed release commit, verify GitHub `main`, then deliberately deploy and verify the new Render deployment before any financial switch is reconsidered.

**Release rule:** keep the financial flags and all three money-moving Cron dispatchers disabled until every applicable gate above is evidenced and signed off. A successful build or contract test is not evidence that funds are safe to move.



## Perimeter, load, and API security hardening — 16 December 2026

See docs/production/37-perimeter-load-abuse-security-audit-20261216.md for the full Render/Supabase perimeter and 24-hour capacity review. This pass also patches Next.js 15.5.31, removes the unauthenticated/unbounded P2P assistant, changes payment-method lookup to own-property checks, and replaces direct unbounded JSON/raw-text body reads in 31 legacy endpoints with streamed byte caps. The release branch's global WAF/rate-limit and horizontal-scaling gaps remain open; no deployment or paid plan change occurred.



## Final perimeter/security verification ? 16 December 2026

- Patched Next.js to 15.5.31 and matching eslint-config-next; no push/deploy has occurred.
- Removed unauthenticated/unbounded P2P assistant access; added streamed body caps to 31 legacy JSON handlers plus admin-alert and device-session raw-text handlers; fixed inherited payment-method property resolution; disabled X-Powered-By and added the permitted-cross-domain policy header; added a public responsible-disclosure security.txt file.
- Verified zero direct unbounded JSON/text/arrayBuffer/blob reads remain in API route source.
- Next optimized build: PASS, 31/31 pages; worker build ~483.3 KB; typecheck and frozen lockfile pass; production npm audit reports 0 vulnerabilities. Five moderate dev-only ESLint dependency advisories remain.
- New security suite 25/25; bounded JSON helper 5/5; consolidated production-hardening 51/51; additional financial-entrypoint suite 25/25; exact-source Playwright 15/15 with mocked local backend.
- Render Free plan remains a single 0.15 CPU / 512 MiB instance; last 24h memory ~340?351 MB (64?65% of limit), CPU low. Render returned no HTTP request/latency series and there is no configurable global per-IP app rate limiter/WAF. Current infrastructure has no redundant app instance or horizontal scale.
- Supabase advisor: health clean; 10 authenticated SECURITY DEFINER warnings (all rechecked: postgres owner, empty search_path, no anon grants, no dynamic SQL, identity-bound intended operations); 2 Auth warnings (leaked-password protection off, insufficient MFA options); performance warnings for 108 unused indexes and 14 multiple-permissive policies. Policy definitions reviewed: owner/public-active/admin/service-role branches; no blind ACL or index changes made.
- Live money-moving switches and Cron dispatch remain closed. No wallets, active owned deposit addresses or hot-wallet config are provisioned.
- Global WAF/shared IP limiter, paid multi-instance scaling/health checks, CSP rollout, live non-exportable signer, on-chain screening, Didit provider completion, schema-matched financial test environment, Auth factor/plan settings and commercial backup/incident operations remain launch blockers.
- Final worktree inventory: 120 tracked modified files and 24 untracked files, branch 22 ahead / 0 behind. No stage/commit/push/merge/deploy. The existing PR head still does not include the latest local perimeter fixes.

**Decision remains NOT APPROVED FOR COMMERCIAL CUSTOMER-FUNDS LAUNCH.**


## Additional live platform-control warning

Read-only production settings show prevent_withdrawals=true, but prevent_transfers=false, prevent_new_trades=false and emergency_mode=false. The currently deployed main commit predates the release-branch interlocks for internal transfers and new P2P trade/escrow creation. Therefore the current live system must not be treated as fully paused for all customer-facing financial actions. Do not use internal transfers or P2P trading until the safer release and authenticated operational pause controls are live. No direct SQL impersonation or bypass of administrator control was used.

The GitHub security workflow is manual-only (workflow_dispatch); push/PR/schedule checks are absent. GitHub ruleset reads are plan-restricted for this private repository, so branch protection could not be verified.


## 2026-12-16 follow-up ? canonical-domain and environment sequencing

- Added `src/lib/site-origin.ts` as the single allowlisted canonical-origin resolver, preserving `https://wayones.onrender.com` as the fallback. Production requires HTTPS and rejects credentials, query, fragments, paths and nonstandard ports. HTTP localhost is allowed only outside production. The resolver never reflects the incoming `Host` header.
- Unified both `src/utils/get-url.ts` (Google/Discord auth UI) and `src/lib/utils.ts` (auth/email callbacks) with that resolver. Layout metadata, Open Graph URL, sitemap, robots, trade-email links and email logo now resolve from the same build-time public URL. Source scan found the old Render host only in the deliberate resolver fallback.
- Added four canonical-origin tests; `bun test tests/site-origin.test.ts` passes 4/4. Latest combined focused suite passes 29/29; production-hardening contract suite passes 51/51. `bun run typecheck` passed. The final `bun run build` after the latest URL-helper changes completed exit code 0 and generated all 31 static pages. `git diff --check` passed; only Git's line-ending conversion notices were printed.
- Updated `docs/environment-configuration.md` and added `docs/production/38-domain-cutover-and-environment-sequencing-20261216.md`, including the cutover steps, build-time `NEXT_PUBLIC_*` requirement, `/api/health` liveness vs `/api/ready` configuration-readiness distinction, phased env configuration, and direct Render environment key-name snapshot.
- Render environment inspection returned key names only; values were not read. Core Supabase/site/hCaptcha/xpub key names were present in the direct service listing; no `DIDIT_*` keys appeared, consistent with KYC remaining disabled. The list API omits linked environment-group variables and cannot validate values. Do not rotate or invent 2FA/KYC/B2 encryption keys without checking encrypted-data dependencies and recovery.
- No domain was purchased/attached, no environment values were changed, and no source was committed, pushed, merged or deployed. The production service remains on Free/one instance with no health-check path; use `/api/health` for future Render liveness, not `/api/ready`.
- This follow-up does not clear the release blockers documented above: financial flows remain not approved for commercial use; production signer/HSM/KMS/MPC and KYT are absent, production DB test/staging parity and chain provider test vectors remain incomplete, app-level shared rate limiting/WAF/load monitoring and backup/recovery are not signed off, Didit remains disabled, and GitHub main protection/automatic CI are not established. Do not enable customer funds.


## 2026-12-16 follow-up - staging schema security reconciliation

- Supabase staging `cleanp2p-staging` (`tazvjyrdondcrdrkggqe`) was inspected separately from production. The staging project previously had RLS disabled on `platform_settings` and `hot_wallet_nonces`, a legacy SECURITY DEFINER `user_wallets` view, publicly callable legacy balance-credit/deposit/escrow RPCs, broad public access to base profiles, and no `public_profiles` projection.
- Applied four versioned migrations to staging only: `20261216071932_staging_schema_security_hardening`, `20261216072056_tighten_user_wallets_view_grants`, `20261216072249_consolidate_profile_read_policy`, and `20261216072848_optimize_wallet_rls_initplans`. Their local SQL files and migration contract tests are included in this working tree. No production DDL or data write was performed.
- Post-apply verification: all 30/30 staging public base tables have RLS enabled; there is no public base table with RLS disabled; the legacy `user_wallets` view is `security_invoker=true` and grants SELECT only to authenticated/service_role; `hot_wallet_nonces` has no Data API table grants and restrictive deny-all RLS; `app_admins` is service_role-only; `profiles` owner/admin read and owner update rules are explicit; public trader data uses a narrow `public_profiles` table/trigger projection with no email, DOB, postal address, KYC, 2FA, admin-security or wallet material.
- Legacy `credit_user_deposit`, `process_confirmed_deposit`, `ingest_and_credit_deposit`, `complete_trade` and related legacy financial SECURITY DEFINER RPCs are owner-only in staging. The old unleased `allocate_hot_wallet_nonce(text,text,bigint)` is owner-only; the new production lease-based nonce allocators are not altered by these migrations.
- Effective privilege probes: anon cannot read profile base fields or `user_wallets`; authenticated cannot read `is_banned`, update `is_banned`, access `app_admins`, or insert/update/delete through `user_wallets`; anon/authenticated cannot execute legacy direct financial credit RPCs. `user_wallets` is read-only to authenticated/service_role.
- Staging data preservation: `platform_settings` remains one row; `hot_wallet_nonces` remains four rows; profiles and public_profiles remain zero rows. No user, wallet, balance, deposit, trade, withdrawal or chain transaction was created.
- Post-apply Supabase security advisor no longer reports public RLS-disabled tables, a SECURITY DEFINER view or anon-executable SECURITY DEFINER financial RPCs. Remaining security WARNs are the public `pg_net` extension (not moved because existing `net` callers may depend on its schema) and two authenticated SECURITY DEFINER helpers (`is_admin()` and `set_my_presence(boolean)`); both have empty search_path and their bodies bind to `auth.uid()`. The 18 RLS-initplan performance WARNs and 29 unindexed-FK / 29 unused-index INFO findings remain; no unused index was dropped.
- Migration history now contains 9 staging records versus 338 production records, with zero version overlap. The local repository has 631 standard production migration files; all 338 production-applied versions exist in the standard production migration folder, but the other local migrations are not automatically safe to replay. Staging is still a standalone, schema-drifted database, not a production-faithful integration-test environment. A controlled fresh branch/rebuild would be required for full schema parity; no paid branch or new project was created.
- The staging migration contract suite passes 8/8. Combined focused security suites pass 37/37; production-hardening contracts pass 51/51; TypeScript passes; `git diff --check` passes (Git reports only CRLF conversion notices).
- Production read-only isolation recheck after staging work: 0 public base tables without RLS, 0 wallets, 0 canonical user deposit addresses, 0 hot-wallet config rows and 1 platform-settings row. No production settings, balances, addresses, migrations, functions or policies were written in this pass.
- Current branch remains `wayones/production-hardening-20261215`, 22 commits ahead and zero behind `origin/main`. Current worktree has 151 tracked modified paths and 47 untracked paths (196 changed/untracked path entries). No staging or production SQL file has been committed/pushed/merged/deployed to the app; do not promote this full dirty worktree as a single release commit.

**Commercial launch remains NOT APPROVED.** The staging security vulnerabilities found in this pass are corrected, but the staging schema is still incomplete, there is no schema-faithful financial E2E test database, non-exportable custody signing and KYT are not integrated, production app main is still not aligned to the reviewed source interlocks, Didit remains disabled, and operational/incident/backup readiness is not certified. Keep all customer-fund flows disabled.


## 2026-12-16 additional staging wallet policy hardening

- Added and applied `20261216072848_optimize_wallet_rls_initplans` to staging only. It consolidates legacy wallet and wallet-asset read policies into explicit authenticated owner/admin policies using statement-level `(SELECT auth.uid())` and `(SELECT public.is_admin())` evaluation, and adds explicit service_role ALL policies.
- Effective privilege verification after apply: anon SELECT on wallets and wallet_assets is false; authenticated SELECT is true subject to owner/admin RLS; authenticated INSERT is false; service_role INSERT remains true. No wallet rows were added.
- The staging Supabase performance advisor's `auth_rls_initplan` warning count dropped from 20 to 18. The 29 unindexed-FK INFO and 29 unused-index INFO findings remain unchanged.
- Staging migration history now contains 9 migrations, still zero overlap with production's 338. Local migration file `20261216072848_optimize_wallet_rls_initplans.sql` matches the server-recorded version. The staging security suite is now 8/8.


## 2026-12-16 follow-up - 2FA key parsing and final build verification

- Replaced nested/variable-length Base64 regular expressions in the admin/user TOTP encryption-key parsers, Node session-key parsers and Edge middleware verifier. A Base64 key is now accepted only at the canonical 44-character encoded length, round-trips exactly, and decodes to precisely 32 bytes. Existing 64-hex and 32-byte UTF-8 formats remain supported. No key was generated, changed, rotated or read from production.
- Replaced the admin/user versioned TOTP ciphertext's unbounded hex regex with a deterministic single scan requiring nonempty even-length hex and capping encrypted input at 268 hex characters. This is consistent with the 128-character Base32 TOTP input bound plus permitted padding.
- Removed the remaining dynamic-index object-injection heuristic in the Edge hex decoder by building a bounded numeric array and converting it to Uint8Array.
- Targeted ESLint across the five changed 2FA source modules and the session integration test passes with zero warnings. TypeScript passes. Node/Edge 2FA signing integration passes for hex and canonical Base64 key forms, wrong identity/rotated versions, and malformed Base64 rejection. TOTP lifecycle contract tests pass 9/9.
- Final combined focused security tests pass 37/37; staging migration contract tests pass 8/8; production-hardening contracts pass 51/51. Full Next.js production build passed (31/31 pages generated) on Next.js 15.5.31; worker bundle passed at 483.3 KB; frozen lockfile dry run passed; git diff --check passed. Full application build still prints nonfatal legacy ESLint warnings for object-injection heuristics, React hook dependencies and raw image performance. Those are tracked for review, not blanket-suppressed.
- The temporary server-only test marker used for a one-off cryptographic compatibility test was removed; the final worktree has no such test shim.
- Current worktree snapshot: 151 tracked modified paths and 47 untracked paths; branch wayones/production-hardening-20261215 remains 22 ahead / 0 behind origin/main. No staging/production secrets or environment values were read or changed. No commit, push, merge, application deploy or production database write was made.

**Commercial release remains NOT APPROVED.** The staging schema is still not equivalent to production (9 migration records vs 338, no version overlap), so authenticated financial end-to-end tests cannot yet provide complete release evidence. Non-exportable custody signing, independent on-chain screening, the production interlocks, Didit completion, full incident/backup readiness and a clean curated release commit remain outstanding. All customer-fund and settlement functions must remain disabled.


## 2026-12-16 follow-up - final request/parser and prototype-safety hardening

- Removed the final two unsafe-regex findings in high-traffic trade code. Moderator-message prefix stripping now uses a bounded prefix/delimiter parser. Off-platform phone detection now uses a bounded linear scan rather than nested optional regex groups; it continues to block contiguous and formatted local/international phone numbers, respects token boundaries, rejects oversized chat messages, and does not flag embedded alphanumeric order IDs. Direct tests pass 4/4.
- Added getOwnRecordValue, which returns only own data properties and rejects inherited names/accessors. Production funds release capability selection and HD deposit asset/network/path allowlists now use it. This prevents prototype names such as constructor or __proto__ from being interpreted as configured values. Direct tests pass 3/3.
- Project-wide ESLint scan with security/detect-unsafe-regex:error returned no unsafe-regex errors. Broad build lint still reports non-fatal object-index heuristic warnings plus existing React-hook and raw-image performance warnings. These are not disabled globally; critical custody/chain/HD allowlist paths were individually reviewed. The source still has unresolved low-confidence linter warnings and is not represented as warning-free.
- The main test:all command completes with exit code 0. It includes the new trade parser and prototype-safety tests. Its three destructive financial integration suites are explicitly SKIPPED because no separate disposable, schema-matched Supabase database is configured; test:financial-integration remains a required fail-closed command and refuses production project IDs. No financial integration suite was redirected to production.
- The separate production-hardening suite passes 51/51, including custody/Vault, worker configuration, AML truthfulness, deposit confirmation, production funds interlocks and P2P settlement gates. The complete latest TypeScript check passes.
- Final web build on Next.js 15.5.31 passed and generated 31/31 static pages. Final worker bundle passed at 483.3 KB. bun install frozen-lockfile dry-run and git diff --check passed (Git emitted only LF/CRLF working-copy conversion notices).
- Latest worktree snapshot: 151 tracked modified paths and 47 untracked paths (198 changed/untracked paths total); branch wayones/production-hardening-20261215, HEAD eae5364a386d05e268852275137c367a04660da5, 22 commits ahead and 0 behind origin/main. The generated worker bundle and build output are ignored build artefacts; there is no temporary node_modules/server-only shim.
- No commit, push, merge, Render deploy, production DDL/data write, wallet provisioning, deposit credit, escrow settlement, withdrawal, sweep broadcast or chain transaction was performed in this pass. Four staging migrations remain applied only to cleanp2p-staging; production paxonesflow stayed read-only.

**Commercial release remains NOT APPROVED.** Production main still runs older code without the new source-controlled P2P/transfer interlocks while live prevent_transfers and prevent_new_trades settings are false; therefore customer transfers and P2P settlement must not be opened. Staging still has 9 migration records versus production's 338, with zero migration-version overlap, so real financial E2E evidence is unavailable. Non-exportable custody signing and independent on-chain screening/KYT are not integrated; production financial workers must stay disabled. Didit remains intentionally deferred. A curated clean release commit, deployment validation, production safety-control reconciliation through the authorized admin path, backups/restore rehearsal and incident runbooks are still required.


## 2026-12-16 follow-up - wallet status and aggregation hardening

- Replaced admin wallet-report dynamic currency aggregation object writes with Map for system balances, deposit totals, withdrawal totals and per-currency history counts. Values are converted with Object.fromEntries only at the JSON response boundary. Currency names are normalized to uppercase before aggregation; the prior __proto__ example was not a confirmed exploit because that normalization prevents the literal built-in property names, but Map removes the dynamic-object sink entirely.
- Wallet history status rendering now uses getOwnRecordValue for own-data-property lookup, so unexpected database statuses like constructor cannot return inherited functions and crash label rendering. Wallet dialog values are derived only for the app's supported crypto list.
- The two wallet dictionary contract tests pass 2/2. Targeted ESLint on the admin wallet API, customer wallet page and shared lookup helper passes with security/detect-object-injection:error; TypeScript passes. No wallet balances or rows were modified.
- Latest live production read-only safety settings were reconfirmed: prevent_withdrawals=true, withdrawals_enabled=false, utxo_withdrawals_enabled=false, global_kill_switch_active=true, but prevent_transfers=false, prevent_new_trades=false, emergency_mode=false. The currently deployed production main is still older than the source-controlled transfer/P2P interlocks; therefore transfer/P2P money movement is not certified blocked in the live deployment. Do not open customer fund flows until the curated interlock release is deployed and verified through the authorized control path.


## 2026-12-16 follow-up - final wallet aggregation changes and verification

- The admin wallet-report currency aggregations now use Map for system balances, deposit totals, withdrawal totals and deposit/withdrawal history counts. Map values are converted with Object.fromEntries only when producing the JSON response. The currency inputs were already uppercased before aggregation, so a literal __proto__ collision was not a confirmed exploit; the Map conversion removes dynamic object writes altogether as defense-in-depth.
- Customer wallet status labels now read translation keys using getOwnRecordValue, preventing inherited properties such as constructor from being mistaken for status labels. User wallet dialog data is now restricted to supported coin keys before object construction.
- Wallet dictionary tests pass 2/2; own-property/prototype tests 3/3; trade parser tests 4/4. Targeted ESLint with security/detect-object-injection:error on the admin wallet API and customer wallet page passes with zero findings. TypeScript passes.
- After these wallet changes, the latest full test:all command exited 0 (the three destructive financial integration suites were explicitly skipped by the disposable-database guard), the production-hardening suite passed 51/51, and the latest Next.js 15.5.31 build generated 31/31 pages. The worker bundle rebuilt successfully at 483.3 KB; frozen-lockfile dry run and git diff --check passed.
- Latest worktree inventory: 151 tracked modified paths and 47 untracked paths (196 total); branch is 22 ahead and 0 behind origin/main. There is still no commit, push, merge or application deployment.

**No commercial customer-funds launch approval is given.** The live production database still reports prevent_transfers=false and prevent_new_trades=false while deployed main has not yet received the source-controlled transfer/P2P interlocks. A schema-matched disposable Supabase project, financial integration runs, non-exportable custody signing, on-chain screening/KYT, authorized live safety-control reconciliation, Didit setup (deferred by request), operational recovery/incident evidence and a curated release commit remain outstanding.


## 2026-12-16 follow-up - isolate staging migrations from production CLI path

- Moved the four security migrations already applied to cleanp2p-staging from supabase/migrations into supabase/staging-migrations. They remain in the repository with their exact recorded versions and test coverage, but the default Supabase CLI production migration directory no longer contains them.
- The staging-migrations directory now contains seven staging/test-only scripts: three earlier staging support migrations and the four 2026-12-16 security fixes. Its README explicitly says not to move them into supabase/migrations or run them on paxonesflow.
- Re-checked production migration history: all 338 applied production versions are present in the standard supabase/migrations folder; no applied production version was lost. The standard folder now contains 631 unique migration files. The staging migration isolation regression checks all seven staging/test-only files remain outside that default folder.
- This is a local repository organization change only; it does not alter either Supabase project's migration history or database state.


## 2026-12-16 follow-up - raw request-body and upload scan

- A fresh source scan of src/app/api found no direct req/request JSON, text, arrayBuffer, blob or formData body reads. Existing raw-text handlers use the shared bounded readers; trade action and system-message routes use explicit 8 KiB and 64 KiB stream caps.
- Trade media and trade-file multipart routes stream the request body through 34 MiB caps before calling formData, treat Content-Length as an early-reject hint only, then enforce 32 MiB per-file limits before file processing. No unbounded raw request-body read was found in this pass.
- Current worktree count after moving staging scripts and adding the migration-isolation guard: 151 tracked modified paths and 47 untracked paths (198 total). HEAD remains eae5364a386d05e268852275137c367a04660da5, 22 commits ahead of origin/main. The four applied staging security SQL files are now outside the default production migration directory.


## 2026-12-16 follow-up - final local Playwright and admin-session checks

- Re-ran the complete local Playwright suite against the latest source after the wallet and migration-isolation changes: 15/15 passed. It covered login accessibility, public routes, responsive layouts, authenticated customer pages with mocked Supabase, non-admin access to admin routes/APIs, wallet and transfer UI, trade filtering, ad controls, Arabic RTL/Spanish LTR localization and legal-page wrapping. This suite does not connect to production financial services or prove deposit/withdrawal/escrow settlement.
- The connected browser inspection showed no signed-in WAYONES admin tab; only this chat and a new tab were open. The live production safety flags therefore remain unchanged. No SQL superuser impersonation, JWT claim spoofing, or direct system_settings write was used.
- The latest local main test command and production-hardening command both exited 0; the latter contains 51 passing custody/worker/AML/release-gate tests. The latest Playwright command exited 0 with all 15 passed.
- The staging migration isolation guard now covers all seven staging/test-only scripts. The standard supabase/migrations folder holds 631 migration files and contains every one of the 338 applied production versions. The seven staging/test scripts are kept in supabase/staging-migrations, outside the default production migration path.
