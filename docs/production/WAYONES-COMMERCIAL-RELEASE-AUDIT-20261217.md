# WAYONES — Commercial Release Audit and Release Gate Record

**Audit date:** 17 December 2026  
**Repository:** `tkishanmkm/cleanp2p`  
**Local branch:** `wayones/production-hardening-20261215`  
**Local base SHA:** `eae5364a386d05e268852275137c367a04660da5`  
**Production SHA observed:** `445458fd1e053df2b6eb1213ad93d636576ac539`

## Release decision

**NOT READY FOR COMMERCIAL REAL-FUNDS LAUNCH.**

The local candidate contains substantial P2P hardening, Didit webhook security and identity-data minimisation, and source-controlled production funds interlocks. Automated source-level verification is strong. It is not a live financial integration certification: no non-exportable signer/HSM/MPC service, independent on-chain KYT service, restored disposable Supabase integration target, or full live Didit webhook test is evidenced.

The current release is held on the candidate branch and remains unmerged and undeployed. No production deployment or production migration was performed by this audit.

## Safe production lock posture

The live Supabase database was placed in a fail-closed prelaunch posture and the values were read back:
- `system_settings.prevent_new_trades=true`
- `system_settings.prevent_new_ads=true`
- `system_settings.prevent_transfers=true`
- `system_settings.prevent_withdrawals=true`
- `platform_settings.withdrawals_enabled=false`
- `platform_settings.utxo_withdrawals_enabled=false`
- `platform_settings.global_kill_switch_active=true`
- `system_settings.emergency_mode=false` (normal authentication is not globally shut down)

The maintenance action is recorded in `public.user_security_audit_logs` as `PLATFORM_PRELAUNCH_FINANCIAL_LOCKDOWN` with a system-maintenance actor and null user ID. No application administrator was impersonated.

The current database has zero rows in the main wallet, wallet asset, on-chain deposit, ledger, trade, P2P order, withdrawal, and advertisement stores queried during the audit. This is a current-state observation, not a proof of safety.

## Candidate code additions and fixes

### Didit and KYC
- Canonical webhook route validates signature/HMAC, timestamp freshness, application, workflow and environment before processing.
- A validly signed `X-Didit-Test-Webhook: true` event is acknowledged with KYC disabled, after authentication checks and before KYC session ownership/event-claim/state mutation; malformed or invalid signatures are rejected and ordinary provider events return 410 before KYC DB lookups.
- Runtime regression tests for this split pass 9/9; Didit config/decision tests 22/22 and webhook security/persistence contracts 15/15.
- HMAC-SHA256 keyed document fingerprint support is in `src/lib/security/kyc-fingerprint.ts` with forward-only migration `20261217100000_kyc_identity_fingerprint_minimisation.sql`.
- Raw government document identifiers and street address are excluded from the new webhook profile patch and vendor-data persistence path.
- KYC remains disabled. The Didit live webhook remains disabled pending deployment and signed test delivery.
- A cryptographically generated `KYC_DOCUMENT_FINGERPRINT_SECRET` was saved to Render without deployment. The value is intentionally not stored in this repository or report.

### P2P and fraud protection
- Three-active-trade policy, capacity ad auto-hide/restore, responsibility strikes, cancellation attribution, 30-day advertiser reputation, appeals, advertisement spam controls and payment-reference deduplication are implemented in new code/migrations.
- Bounded chat scam detection now caps scanned input at 4,096 characters and uses literal phrase matching rather than the earlier complex regular expressions.
- Applied to production and recorded by Supabase as migration version `20261217080216` (`database_p2p_production_release_interlocks`). Live verification confirms the private gate row is default-false, RLS is enabled, anon/authenticated/service_role cannot use the private schema, read the gate, or execute its helper, and BEFORE INSERT trade plus BEFORE INSERT/UPDATE active-ad triggers are enabled on `trades`, `ads` and `p2p_ads`. The isolated PG17 direct-insert/republication rehearsal passed 1/1; the integrated eight-migration PG17 batch passed 8/8. Live financial controls remain separately locked.

### Render
The following were saved with `deploy=false` so no new build was started:
- `WAYONES_DISABLE_DIDIT_KYC=true`
- worker, address provisioning, xpub public derivation, deposit credit, sweeper/broadcast, withdrawal, and P2P settlement enable/approval flags are explicitly false
- `KYC_DOCUMENT_FINGERPRINT_SECRET` is present as a private environment variable

The current Render process has not loaded these environment changes. Render still tracks `main`, uses the Free plan, one instance and no health-check path. A deployment attempt through the connected Render operation returned a GitHub API 404; no deployment was triggered.

## Verification performed on local candidate

- `bun run test:didit`: 22/22 PASS
- `bun run test:didit-webhook`: 15/15 PASS
- Didit webhook runtime + P2P safety unit tests: 19/19 PASS in the earlier targeted batch
- P2P anti-spam and fraud controls after bounded detector fix: 11/11 PASS
- New database P2P release-gate contract: 5/5 PASS
- Migration prefix validation: 640 files, 640 unique valid prefixes
- `bun run test:all`: PASS on the integrated run with `bun run test:pg17` now included; the isolated Supabase financial-integration sub-gate explicitly SKIPPED because a separate disposable Supabase URL, service-role key and mutation opt-in are not configured; the PG17 sub-suite passed 8/8
- `bun run test:production-hardening`: PASS, including custody-vault, worker flag, funds interlock and legacy financial-entrypoint checks
- `bun run build:worker`: PASS
- `bun run build`: PASS
- `git diff --check`: PASS (Git reports CRLF-normalisation warnings only)
- Latest full release verification: `bun run test:all` PASS (financial-integration sub-gate SKIPPED for lack of a separate disposable Supabase target); `bun run test:production-hardening` PASS; `bun run build:worker` PASS; `.\scripts\agentic-quality-gate.ps1` PASS 5/5 (TypeScript, ESLint, Playwright 23/23, Next.js production build, High/Critical dependency audit); `git diff --check` PASS. The new P2P database-gate contract test is 5/5, P2P safety tests 11/11, and migration version scan 640/640. The final disposable PG17 batch passed 8/8 (see `bun run test:pg17`); isolated Supabase/PostgREST/Auth financial integration and full replay of all 640 migrations remain outstanding.

**Still skipped / not claimed as passing:** the remote financial integration suite remains skipped without a separately configured disposable Supabase target and explicit mutation opt-in. Local browser tests are UI/mocked-API coverage; their test server logged missing service-role configuration and platform emergency-control fetch errors. The 8/8 PG17 rehearsals used disposable local clusters, not production Supabase, and do not constitute a full replay of all 640 production migrations. No billable Didit session or real-chain transaction was sent.

## Live provider / database blockers

### Didit
- Live application and published KYC + AML workflow exist.
- Application legal/website/redirect metadata remains blank.
- Compliance profile is missing and requires truthful business information and end-user jurisdictions.
- Workflow returned-data configuration remains unrestricted (`response_attributes=null`); the connected Didit tools expose no update operation for this privacy allow-list.
- Live transaction-monitoring rule list is empty; the available connector exposes listing but no rule-creation operation.
- Webhook is disabled and has zero deliveries.
- Production route on the deployed main build remains the retired handler until the candidate is deployed.

### Custody and on-chain screening
- Source-controlled production capabilities for non-exportable signing and on-chain screening remain false.
- Code adapters and chain-signing tests do not constitute a provisioned HSM/KMS/MPC signer.
- No independent production on-chain sanctions/exposure screening provider is verified.
- Do not enable deposit credits, sweeps, withdrawals, P2P escrow or transfers until those services are independently provisioned and tested.

### Supabase and recovery
- Latest observed production migration: `20261217080216` (`database_p2p_production_release_interlocks`). Other Dec 16/17 candidate migrations remain unapplied; a full replay of the complete 640-migration history and PostgREST/Auth integration is still required.
- `asset_networks` was absent in the live schema audit.
- Deposit sweeper, withdrawal dispatch and deposit confirmation Cron jobs remain inactive.
- Auth warnings remain for insufficient MFA options and leaked-password protection.
- Security advisors still report callable SECURITY DEFINER functions and overlapping permissive RLS policies requiring function-by-function review.
- Paid backup/PITR and verified restore drill are not evidenced.
- Eight targeted migration/financial-safety PG17 rehearsals pass, but a full replay of the complete 640-migration production history and isolated Supabase/PostgREST/Auth integration tests remain outstanding.

## Release sequencing

1. Complete the current local quality gate and review every changed file.
2. The eight targeted PG17 rehearsals now pass. Complete a full replay of the complete migration history on a schema-matched disposable database, verify RLS/PostgREST/Auth integration, backup/restore and rollback, then obtain independent migration review before production application.
3. Review and push the complete candidate to the existing release branch; run GitHub CI and obtain independent financial/security review.
4. Provision and test the non-exportable signer and separate on-chain KYT provider.
5. Complete Didit compliance, legal metadata and returned-data minimisation; deploy the correct webhook route to an isolated/staging target and receive a valid signed test event.
6. Move Supabase to an appropriate commercial tier, create backup/PITR and prove restore.
7. Only after all gates are independently approved, apply reviewed production migrations and deploy the release candidate; maintain fail-closed controls until post-deploy tests pass.

No production financial-control flag, cron dispatch, Didit KYC/webhook activation, or funds-movement approval should be enabled merely to make a readiness dashboard green.


## Final post-commit verification — 17 December 2026

**Pushed candidate:** `7c16cee0c10d07fb0714a5e730aa8da99d5c85a2` (PR #112 remains open/draft, unmerged). Production Render remains on `445458fd1e053df2b6eb1213ad93d636576ac539`.

- Didit config/decision: 22/22 PASS.
- Didit webhook security/persistence contracts: 15/15 PASS.
- Didit runtime HMAC, disabled-mode test delivery and KYC data-minimisation suite: 9/9 PASS.
- TypeScript: PASS; ESLint: PASS.
- Playwright: 23/23 PASS.
- Next.js production build: PASS.
- High/critical dependency audit: PASS.
- Agentic quality gate: 5/5 PASS; exit code 0.

This verifies the local pushed candidate, not a live production rollout. The Render service has not deployed the branch; the webhook test path has not received a real Didit signed delivery. Supabase database P2P interlock remains applied and default closed. All production financial controls remain locked. Release verdict remains **NOT READY for commercial real customer funds** until the signer, KYT, Didit profile/legal/privacy/provider verification, Auth hardening, commercial backup/restore, full migration replay, isolated Supabase/PostgREST/Auth financial integration and load/recovery requirements are independently satisfied.
