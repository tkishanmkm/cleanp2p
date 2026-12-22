# WAYONES Production Engineering Worklog and Release Blockers

Updated: 2026-12-17 (Asia/Kolkata)
Repository: tkishanmkm/cleanp2p
Worktree: C:\Users\theki\wayones-release-audit-20261215
Branch: wayones/production-hardening-20261215
Starting base: 9fcdaa118dbc187b44c4e7e8b3755d56805fdd11

## Current disposition

TECHNICALLY VERIFIED PRODUCTION CANDIDATE — EXTERNAL RELEASE CONDITIONS REMAIN.
This is not commercial approval for customer funds. The production source-controlled financial release gates remain closed:
- nonExportableSigner = false
- onchainScreening = false

No production database migrations, financial setting changes, customer-fund operations, production deployment, PR merge or live provider activation were performed in this work session.

## Current worktree changes

Code and test changes in this worktree are uncommitted at the time of this log:
- Non-exportable signer support expanded for BNB/TRX and TRON resource delegation operations, derivation context, low-S UTXO signature checks and request-ID replay protection.
- Withdrawal worker uses the shared signer boundary and canonical signing intents across the supported network dispatch paths.
- Sweeper worker uses the shared signer boundary for EVM/TRON gas funding, TRON resource delegation/undelegation, and TRON/BTC/LTC/EVM sweeps and recovery.
- UTXO Mempool tip-height regex corrected.
- API error handling redacted in selected routes; username/CAPTCHA rate limit and username validation hardened.
- Trade file access strengthened with UUID, account-restriction and canonical-admin checks.
- P2P order creation resolves canonical ads safely and fails closed on lookup failure.
- Added worker signer-boundary and API-route regression tests.
- Hardened 14 PostgreSQL 17 rehearsal scripts to avoid Windows elevated-token detection false positives.

No new SQL migration was added in this work batch.

## Verification evidence

### Current rerun in this session
- `bun run test:all`: exit code 0.
- The configured run's 9 PostgreSQL 17 rehearsal tests were skipped because this connected Windows process is running with an administrator identity. These skips are not passes.
- Financial integration sub-suite was skipped because a separate disposable Supabase project and mutation opt-in were not configured.
- The configured production-hardening suite executed as part of `test:all`; its tests passed, including the new worker signer-boundary test (mocked provider/RPC; no real vendor endpoint).
- Current `scripts/agentic-quality-gate.ps1` rerun: TypeScript PASS; ESLint PASS. Playwright, build and npm audit are still running at time of writing; final results to be appended.

### Previous isolated PG17 evidence in local audit logs
- `local-audit-logs/pg17-final-suite-20261217-132048.log`: 8 PG17 rehearsal files passed, exit code 0.
- `local-audit-logs/integrated-test-all-20261217-132512.log`: 8 PG17 rehearsal files passed, exit code 0; integrated test batch exit 0.
- An earlier rehearsal attempt had a transient SQL syntax error (`local-audit-logs/pg17-p2p-release-gate-20261217-131915.log`) and an earlier direct Node invocation had an alias-resolution failure. Later final PG17 logs show the 8-file final suite passing.
- The uploaded audit reports 14/14 PG17 rehearsal files passing on disposable local PostgreSQL 17.12. The 9 files in the current `bun run test:pg17` invocation skip under the currently elevated Windows token, so do not represent the current invocation as 14/14.

### Earlier quality-gate evidence in uploaded audit
The attached 2026-12-17 audit reports a previous local agentic quality gate with typecheck, ESLint, Playwright 23/23, Next.js production build and npm high/critical audit passing. This previous result is distinct from the current rerun, whose Playwright/build/audit completion is pending.

## Production and external release blockers

1. Real non-exportable custody vendor: provision a genuine HSM/KMS/MPC provider, confirm documented request/response protocol, supported BIP-32/EVM/TRON/PSBT operations, authenticate, attest non-exportability and complete key ceremony, rotation and recovery drills. The code adapter and mocked test signer do not prove a vendor is deployed.
2. Commercial KYT: obtain contractual commercial permission, supported-chain coverage and adequate quota/SLA; validate live address and transaction screening responses including all supported networks. PublicAML adapter tests are mocked/contract tests, not live commercial acceptance. Litecoin support remains a known gap for the current PublicAML setup.
3. Production database: back up and test restore/PITR before schema changes. Apply reviewed forward migrations only after replaying them against a schema-matched disposable PostgreSQL 17/Supabase environment. Production schema previously lacked asset_networks and onchain_kyt_screenings. Staging project has historically been schema-incompatible with production.
4. Supabase Auth: configure and verify leaked-password protection and supported MFA options. Do not claim hosted Auth hardening based on source tests.
5. Didit: live app metadata, verified domain/redirects/terms/privacy, correct workflow/application IDs, privacy/data minimisation and compliance configuration need completion. The existing webhook must remain disabled until the exact live callback is configured and a signed test event is received. Do not guess legal jurisdiction/profile.
6. Independent TRON RPC quorum and backup UTXO providers need real provider configuration and endpoint independence verification.
7. Hosting/operations: commercial hosting plan/topology, health checks, worker topology, monitoring/alerting, capacity/load testing, incident response, backup/restore and recovery drills remain unverified. Current production URL previously served old main commit 445458fd1e053df2b6eb1213ad93d636576ac539.
8. Legal/compliance: qualified counsel must verify the operating entity, jurisdictions, applicable VDA/custody rules and actual licence/registration evidence. Owner's statement of a licence is not independent verification.

## Operating constraints

- Keep customer deposits/credits, withdrawals, sweeps, internal transfers and escrow/P2P settlement disabled until all required source-controlled and external release gates pass.
- Do not change production release constants to true simply to make a test or deployment pass.
- Do not apply migrations to production without verified backup and restore and a reviewed rehearsal.
- Do not enable Didit webhook or make legal/compliance assumptions.
- Do not expose or commit secrets, mnemonics, private keys, credentials or customer data.
- Tests with mock signers, mocked RPCs and mocked KYT do not count as live commercial-provider verification.


## Final local verification update — 2026-12-17 23:10 IST

The current rerun of `scripts/agentic-quality-gate.ps1` completed with exit code 0 and 5/5 PASS:
- TypeScript typecheck: PASS.
- ESLint: PASS (warnings remain; command did not fail).
- Playwright browser tests: 23 passed, 0 failed.
- Next.js production build: PASS.
- `npm audit --audit-level=high`: PASS (no high/critical findings; lower-severity findings, if any, are below this command's threshold and must not be described as zero total vulnerabilities).

Additional current-run checks:
- `bun run test:didit`: 22 passed, 0 failed, 0 skipped (contract/unit tests; no live Didit API call).
- `bun run test:didit-webhook`: 15 passed, 0 failed, 0 skipped (signature/persistence contract tests; no live webhook delivery).
- `bun run build:worker`: PASS; `dist/worker.js` built at 587.1 KB.
- `git diff --check`: PASS.
- `bun run test:all`: exit 0, but the nine PostgreSQL 17 rehearsals within this invocation skipped under the current elevated Windows identity; the financial integration sub-suite also skipped because a separate disposable Supabase test project and explicit mutation opt-in are absent.
- The attached audit and prior local logs report PG17 rehearsals passing (including the final 8-file suite 8/8 and the full 14-file audit claim). This is separate earlier evidence, not a pass count for the current `test:all` invocation.

Test limitations:
- Playwright uses an isolated local development server and dummy frontend Supabase configuration. Several server log lines reported failure to fetch platform emergency-control state; the 23 browser tests passed but this is not a live Supabase integration result.
- Signer positive-path coverage uses injected/mock signer and RPC/chain providers; no real HSM/KMS/MPC vendor endpoint or attestation was exercised.
- Didit suites use contracts/fixtures; no live provider session or signed production webhook delivery occurred.

- `npm audit --omit=dev --audit-level=moderate`: PASS; 0 production dependency vulnerabilities.
- Full dev-inclusive audit reports 5 moderate findings in the ESLint/file-entry-cache/flat-cache/rimraf/glob chain; no high/critical findings. npm's suggested automatic remediation would force a breaking ESLint 10 upgrade. That major toolchain change was not applied automatically; schedule a separate controlled lint-toolchain upgrade.


## Fresh live production recheck — 2026-12-17

### Supabase production: read-only recheck
- Project `eaiwgfxoiwxepinvcykg` is `ACTIVE_HEALTHY`, PostgreSQL `17.6.1.166`.
- Production migration history: 339 rows, latest version `20261217080216`.
- Local `supabase/migrations`: 641 timestamped files. Exact version-set comparison: 302 local versions are absent from production; 0 production-applied versions are missing locally. Do NOT blindly apply these 302 migrations. The production baseline is significantly behind the local codebase; create a migration-by-migration rollout/reconciliation plan and rehearse the complete path against schema-matched disposable PG17 before any production DDL.
- Local release migrations not applied to production include:
  `20261216090000`, `20261216091000`, `20261216092000`, `20261216100000`, `20261216101000`, `20261216102000`, `20261216103000`, `20261217090000`, `20261217091000`, `20261217092000`, `20261217100000`, `20261217130000`.
- Production lacks `public.asset_networks` and `public.onchain_kyt_screenings`.
- Financial row counts are zero in `wallets`, `wallet_assets`, `onchain_deposits`, `ledger_entries`, and `gas_funding_operations`; `user_deposit_addresses`, `user_wallets`, `wallet_balances`, and `hot_wallet_config` also have zero rows.
- `deposit_addresses` contains four rows; distribution only was inspected (no addresses or user IDs): one each BTC, ETH, LTC and TRC20 USDT; all are `status=orphaned`, `is_active=false`. These are quarantined and must not be used as deposit instructions.
- Supabase cron jobs 17/18/19 remain inactive.
- Financial controls remain closed: `withdrawals_enabled=false`, `utxo_withdrawals_enabled=false`, `global_kill_switch_active=true`; system settings `prevent_transfers`, `prevent_withdrawals`, `prevent_new_trades`, `prevent_new_ads` are all true.
- Supabase security advisor currently reports warnings for insufficient MFA options, leaked-password protection disabled, 10 authenticated-callable SECURITY DEFINER functions and 14 multiple permissive SELECT policy groups. The 10 flagged functions were inspected read-only: all have empty search_path and reference auth.uid(); the grants appear to support deliberate authenticated APIs such as ad creation, admin checks, dispute initiation and session/presence functions. The 14 SELECT policy groups consist of owner/admin or public-active ads read combinations. Do not blanket-revoke or collapse these policies without a targeted authorization and PG17 regression test.

### Render production: read-only recheck
- Service `wayones` still tracks `main`, auto-deploy enabled, plan `free`, one instance, region Singapore, no configured health-check path.
- Latest live deployment is still SHA `445458fd1e053df2b6eb1213ad93d636576ac539` (2026-12-12). Candidate `be1a343d` is not deployed.
- Render workspace service inventory currently shows WAYONES as a web service only; no separate WAYONES background worker or cron service appears in the listing.
- Render environment inspection returned variable NAMES only. It includes legacy exportable-key material variable names for BTC/EVM/LTC/TRON hot-wallet private keys and a deposit HD mnemonic, plus xpubs; it does not include `CUSTODY_SIGNER_ENDPOINT`, `CUSTODY_SIGNER_HMAC_SECRET`, or `CUSTODY_SIGNER_KEY_ID`. It also lacks `KYT_SCREENING_API_KEY` and `TRON_SECONDARY_RPC_URL`. No variable values were accessed.
- Treat legacy secret presence as a high-priority key-migration risk. Do not delete or rotate the legacy variables until all assets are inventoried, moved/secured under the approved signer, on-chain balances and sweep/recovery states reconciled, and a tested rollback/recovery plan is complete. Removing a key without this sequence could strand assets.

### DIDIT live KYC: read-only recheck
- Organization and live application remain named `Gogoanim`; app UUID `fe1fdfcb-38fb-4e8b-8798-db32206225dc`.
- Website URL, login URI, redirect URIs, Terms URL and Privacy URL remain empty.
- Live identity and transaction products are enabled at vendor level; WAYONES must continue to use DIDIT only for identity verification/KYC and its own KYT provider for on-chain risk screening. Do not treat DIDIT transactions/Travel Rule product as a replacement for required KYT.
- Existing WAYONES webhook UUID `cf2358b5-58df-4b31-a346-fb79b750803a` remains disabled, configured for `status.updated` and `data.updated`, with zero deliveries and zero failures.
- Compliance profile lookup returns `no_profile`. Do not create one by guessing the operating jurisdiction or legal entity.

### Current release disposition
- Candidate commit `be1a343dae5bec01e5a889a90e30128852736d4b` is pushed to PR #112.
- Local technical quality gate 5/5 PASS; Didit contract suites 22/22 and webhook suites 15/15; worker build PASS; production npm dependency audit reports zero vulnerabilities.
- Current `bun run test:all` still skips 9 PG17 rehearsals under the elevated Windows token and skips the separate Supabase financial integration suite. Separate prior PG17 log evidence exists but is not a live production migration rollout.
- No production migrations, deployment, webhook changes, Render env changes, Supabase financial setting changes or customer-fund operations were performed.
- Source release capabilities remain `nonExportableSigner=false` and `onchainScreening=false`.
- Status remains: TECHNICALLY VERIFIED PRODUCTION CANDIDATE — EXTERNAL RELEASE CONDITIONS REMAIN. Not approved for commercial customer-fund handling.

- DIDIT workflow read-only verification: stable workflow `5558747f-8c69-4ade-8313-79de853de022` remains live/published (version 5, UUID `8b367c38-5d67-4839-9f54-b724bb45ec64`), default for the Gogoanim live app, KYC workflow, OCR + LIVENESS + FACE_MATCH + AML + IP_ANALYSIS, listed price USD 0.65, sessions in last 30 days = 0. This does not resolve empty application metadata, missing compliance profile or disabled webhook.

## Migration rollout review artifact — 2026-12-17

Added `docs/release/migration-drift-review-2026-12-17.md` and the machine-readable `docs/release/migration-drift-302.csv`. The report documents the exact 302-version migration drift, the 12 December-only release migrations, dependencies among canonical asset registry/address quarantine/rate limiting/KYC minimisation/KYT gate, data effects, and a safe rollout sequence. The static SQL keyword scan is explicitly labelled heuristic/overlapping and not a destructive-operation classification. No SQL was executed against either Supabase project.

## Additional custody hardening — 2026-12-18

A new call-site audit found legacy exported helper APIs which still constructed signers from exportable keys directly, separate from the main worker's non-exportable signer adapter. Added `assertLegacyExportableSigningDisabled` in `src/lib/security/production-funds-readiness.ts` and applied it at the entry of:
- `getEvmHotWalletSigner` (legacy EVM private-key signer helper),
- `getTronWeb(true)` and `prepareSignedTrc20Transfer` (legacy TRON local-key signing),
- `signUtxoWithdrawalPlan` (legacy UTXO local-key PSBT signer),
- `getDerivedEVMWallet` (exported HD child-key helper).

The guard is production-only, leaves test/development flows available, and is intentionally independent of the remote signer release flag: these legacy helper APIs do not themselves implement the remote signer boundary and must never become a fallback after a future signer release. Added `tests/legacy-exportable-signing-disabled.test.ts` and included it in `test:production-hardening`.

Verification on 2026-12-18:
- `bun run test:production-hardening`: PASS, 93 tests in grouped suites (9 + 11 + 5 + 3 + 10 + 4 + 19 + 11 + 3 + 18); all executed tests passed.
- `bun run typecheck`: PASS.
- `bun run build:worker`: PASS (587.7 KB).
- `bun run build`: PASS, Next.js 15.5.31 compiled and generated 31/31 static pages. Existing ESLint warnings remain; build is not warning-free.
- `git diff --check`: PASS.
- PostgreSQL 17 is installed locally and the Windows service is running, but the current elevated Administrator token causes disposable-cluster rehearsal scripts to skip. Docker CLI is unavailable. No attempt was made to bypass the test's non-admin safeguard or mutate the existing PostgreSQL service/data directory.

No production migration, deploy, secret change, webhook change, financial flag change or customer-fund operation was performed. The release gates remain closed and production funds handling remains unapproved.

## Vault exportable-secret fallback permanently blocked — 2026-12-18

A follow-up review found the custody Vault read guard previously depended on `isProductionCapabilityReleased('nonExportableSigner')`. That meant flipping the source release attestation in a future release could permit the legacy decrypted mnemonic/private-key secrets to be loaded into the production process, even though the approved signer architecture is non-exportable.

Changed `src/lib/security/custody-vault.ts` so all exportable signer secrets (deposit HD mnemonic and EVM/TRON/BTC/LTC private keys) remain blocked whenever `NODE_ENV=production`, regardless of the non-exportable signer capability flag. The existing error contract remains stable. Address-only and provider API-key secrets remain separate allowlisted entries. Extended `tests/legacy-exportable-signing-disabled.test.ts` to assert that the Vault guard is independent of the release flag.

Latest verification after this change:
- `bun run test:production-hardening`: PASS, 93 tests/assertions across grouped suites, no failures/skips.
- `bun run typecheck`: PASS.
- `bun run build:worker`: PASS, 587.1 KB.
- `bun run build`: PASS, Next.js 15.5.31, 31/31 static pages generated; existing lint warnings remain.
- `git diff --check`: PASS.

This is defence-in-depth only. The actual remote HSM/KMS/MPC signer is still not provisioned; the production release capability remains false and customer-fund processing remains disabled.

## PublicAML provider verification — 2026-12-18

Current official documentation was rechecked and the API was exercised live using only the provider's own public sample data. PublicAML explicitly states production use is permitted for wallets/exchanges/OTC desks and the public API is free/no paid tier. Its current docs describe anonymous quotas of 100 standard units/hour and 20 heavy units/hour; a free read-only key via Telegram `/api` has 2,000 units/hour. Basic calls do not require a key, but a key is recommended for worker-pool throughput. The transaction endpoint `/v1/tx-enrich` remains documented but is a legacy/deprecated v1 endpoint. Provider output is a risk signal, not a legal verdict or replacement for the operator's own compliance program.

Live test results (no customer addresses or transactions):
- `POST /v2/enrich`, two provider-published ETH sample addresses, no key: HTTP 200. The published OFAC/Lazarus example returned score 100 / CRITICAL / sanctioned / issuer-freeze; the published Binance example returned score 0 / LOW / scored=true.
- `POST /v1/tx-enrich`, provider-published ETH transaction sample: HTTP 200, `found=true`, exact tx hash/chain/block matched, score 100 / HIGH, focus wallet matched, one transfer and two participants. Response contained one warning; WAYONES adapter rejects any non-empty warnings as partial, so this sample is deliberately not counted as a clean/approved transaction. A complete warning-free known-clean transaction response is still required for production acceptance.
- Added `docs/security/PUBLICAML-PRODUCTION-VERIFICATION-2026-12-18.md`.

This supersedes the earlier assumption that PublicAML production permission/live connectivity had not been verified. It does NOT remove the KYT release gate: no production API key/quota is configured, the transaction endpoint is legacy, one live sample was partial, Litecoin is unsupported, and PublicAML is not a full regulated compliance program. No production env, secrets, DDL, webhook, financial settings or customer funds were changed.

- Additional PublicAML graph diagnostic: a read-only `/v1/address-transactions` query for the provider's high-activity Binance ETH sample address (direction=out, limit=1) exceeded the 25-second client timeout and returned no result. This is a single observation, not a provider-wide outage conclusion, but it reinforces that heavy graph queries can exceed bounded latency. Recorded in the provider verification report; no aggressive retries were made.

## Final custody call-site pass and current Render recheck — 2026-12-18

A repository-wide scan found one additional exported legacy helper, `deriveUserKeys(mnemonic, index)` in `src/lib/crypto/hd-engine.ts`, which returns private keys for EVM, BTC, TRON and LTC. No production call sites were found, but it could be invoked directly. Added the same production-only legacy-exportable-signing guard before it validates/derives keys, and extended `tests/legacy-exportable-signing-disabled.test.ts` to cover this helper. Public-only xpub address derivation remains the production provisioning design; the production provisioning path requires the xpub mode and all four account xpubs, and is separately gated by funds release and explicit provisioning approval.

Latest verification after the additional helper guard:
- `bun run test:production-hardening`: PASS, 93 tests/assertions across grouped suites, no failures/skips.
- `bun run typecheck`: PASS.
- `bun run build:worker`: PASS, 587.1 KB.
- `bun run build`: PASS, Next.js 15.5.31, 31/31 static pages generated. Build still reports numerous existing ESLint warnings (object-injection, React hook dependencies and raw img use); it is not warning-free.
- `git diff --check`: PASS.

Fresh Render recheck:
- `wayones` still tracks `main`, Free plan, one instance, Singapore, no health-check path; latest live deployment remains `445458fd1e053df2b6eb1213ad93d636576ac539`.
- `/api/ready` returns HTTP 200 `{"status":"ready"}`; this is only the route's declared readiness response and is not proof of custody, KYT, DB schema or transaction readiness.
- Render environment names include the four public account xpubs and xpub/provisioning control names. Names for `CUSTODY_SIGNER_ENDPOINT`, `CUSTODY_SIGNER_HMAC_SECRET`, `CUSTODY_SIGNER_KEY_ID`, `KYT_SCREENING_API_KEY` and `TRON_SECONDARY_RPC_URL` remain absent. Legacy private-key and deposit mnemonic variable names remain present. No values were read, no secrets changed.
- The new production Vault guard now refuses those legacy private-key/mnemonic reads regardless of release-flag state, so they cannot become an exportable fallback.

No production deployment, environment change, DDL, cron activation, Didit change or customer-fund operation was performed.

## Full repository test run — 2026-12-18

Ran `bun run test:all` on the current branch after the final legacy-key guard:
- Exit code 0; all executed test groups passed, including i18n, readiness, auth/2FA, admin/support, P2P, escrow, wallet xpub, worker, reconciliation, KYT, custody, API regression and production-hardening suites.
- The financial integration suite explicitly skipped because a separate disposable Supabase test project and mutation opt-in are not configured. No financial data was mutated.
- All 9 PostgreSQL 17 disposable-cluster rehearsals skipped because the current Windows process token is elevated Administrator; the scripts explicitly require a standard non-admin Windows identity. No bypass was attempted.
- This is a green test command with known skipped database suites, not a claim that PG17 SQL or live financial integration passed.
