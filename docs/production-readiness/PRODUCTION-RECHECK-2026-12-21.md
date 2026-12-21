# Production Recheck — 2026-12-21

**Application:** WAYONES / CleanP2P

**Repository:** `tkishanmkm/cleanp2p`

**Candidate branch:** `wayones/production-hardening-20261215`

**Current candidate HEAD:** `aca559d0d0fe0c5dad1d3b8e6b94c7e76b1f6fb3`

**PR:** [#112](https://github.com/tkishanmkm/cleanp2p/pull/112) — open, draft, unmerged

**Production URL:** `https://wayones.onrender.com`

**Production Render SHA:** `445458fd1e053df2b6eb1213ad93d636576ac539`

**Production Supabase:** `eaiwgfxoiwxepinvcykg`, PostgreSQL `17.6.1.166`

## 1. Release decision

**NOT APPROVED FOR COMMERCIAL CUSTOMER FUNDS.**

The source candidate has current local security-hardening, test, typecheck and production-build evidence. It is not deployed. The real non-exportable signing provider is not provisioned or attested; strict non-deprecated transaction-level KYT is unavailable; Didit live data minimisation/webhook configuration is unfinished; the hosted Auth configuration retains two warnings; database backup/restore and full schema-matched rollout are unverified; hosting remains Render Free; and legal/regulatory approval is not evidenced.

Production source-controlled capabilities remain:
- `PRODUCTION_FUNDS_CAPABILITIES.nonExportableSigner = false`
- `PRODUCTION_FUNDS_CAPABILITIES.onchainScreening = false`

No deposit credit, withdrawal, sweep, transfer, P2P escrow settlement, trade or ad release was enabled.

## 2. Candidate changes pushed

| Commit | Change | Production effect |
|---|---|---|
| `d100d23b` | KYC service-only RLS predicates use statement-level auth-role initplans. | Applied to production; roles and commands preserved. |
| `217b19aa` | PublicAML deprecated `/v1/tx-enrich` strict review gate no longer depends on an optional response header. | Candidate code only; not deployed. |
| `aca559d0` | Free HIBP Pwned Passwords k-anonymity screen wired into signup, recovery reset, and password changes. | Candidate code only; not deployed. |

### Password-breach screening detail

- Password hash is computed locally; only the first five SHA-1 hexadecimal characters are sent to the HIBP range endpoint.
- Uses `Add-Padding: true`; zero-count padding rows are ignored.
- Response is read as a bounded stream (256 KB cap), not fully buffered before checking the cap.
- Breached password returns 422; malformed/provider failure/timeout returns 503 and the credential mutation does not continue.
- Same-origin API route has bounded body parsing, distributed rate limiting and no-store responses.
- Tests verify the five-character prefix, no full digest/password transmission, padding, positive matches, malformed provider output, provider failure and oversized chunked responses.
- **Limitation:** this is an application-layer mitigation, not a replacement for Supabase's hosted Auth leaked-password enforcement. A caller who bypasses the WayOnes app and calls Supabase Auth directly can bypass this check. The hosted Supabase warning remains unresolved on the Free project.

See [PASSWORD-BREACH-SCREENING.md](../security/PASSWORD-BREACH-SCREENING.md).

### KYT strictness detail

PublicAML currently uses the deprecated `/v1/tx-enrich` endpoint for transaction verdicts. A clean-looking response cannot approve a transaction in strict mode, even when the response omits `Deprecation: true`. Production cannot opt out. This prevents unsafe clearance, but it also means transaction-level KYT remains a release blocker until a non-deprecated complete verdict source is independently validated. Litecoin remains unsupported and fail-closed.

### KYC RLS detail

The production KYC policy rewrite retained service-role-only scope:
- `kyc_regulatory_declarations_service_only`: command remains `ALL`.
- `kyc_verifications_service_read_only`: command remains `SELECT`.
- `anon` and `authenticated` have no table grants for those two tables.
- Supabase performance advisor no longer reports the two KYC `auth_rls_initplan` findings.

## 3. Fresh production observations

### Render

- Service `wayones` still tracks `main`, Free plan, one instance, no configured health-check path, auto-deploy on commit.
- Current live deploy remains `445458fd1e053df2b6eb1213ad93d636576ac539`.
- `/api/health`: HTTP 200.
- `/api/ready`: HTTP 200, but this endpoint is not a financial integration attestation.
- New candidate `/api/auth/check-password`: HTTP 404 on live service, confirming the candidate is not deployed.
- Environment names only were inspected; secret values were not read. The Render service has no `CUSTODY_SIGNER_ENDPOINT`, `CUSTODY_SIGNER_HMAC_SECRET`, `CUSTODY_SIGNER_KEY_ID`, `KYT_SCREENING_API_KEY`, or `TRON_SECONDARY_RPC_URL`. Legacy exportable key and mnemonic environment-variable names remain.
- No plan, deploy, environment variable or secret was changed.

### Supabase

- Project is `ACTIVE_HEALTHY`, PostgreSQL `17.6.1.166`.
- Hosted migration ledger reports **397 applied migrations**. Local preflight reports **647 files / 647 unique version prefixes**. This is a count comparison only; it is not a completed version-by-version migration reconciliation.
- Financial rows remain zero: `wallets`, `wallet_assets`, `onchain_deposits`, `ledger_entries`.
- Cron jobs 17 (deposit sweeper), 18 (withdrawal dispatcher), and 19 (deposit confirmation) remain inactive.
- `platform_settings`: withdrawals false, UTXO withdrawals false, global kill switch true.
- `system_settings`: prevent transfers, withdrawals, new trades and new ads all true.
- All public tables inspected by the current catalogue query have RLS enabled.
- Supabase Storage: `storage.objects` has RLS enabled; `trade-attachments` is private with zero object policies (default denied for browser roles); `public-assets` is a public bucket with zero object policies. No broad storage policies were added. Repository search found no current source reference to the `trade-attachments` bucket.
- No customer record or financial row was modified.

## 4. Supabase advisor state

- Security advisor: **zero critical findings**.
- Remaining warnings:
  - MFA options insufficient.
  - Hosted leaked-password protection disabled.
  - 17 authenticated-callable `SECURITY DEFINER` functions.
- The 17 callable functions were catalogued. All 17 deny `anon` execution; their function-level configurations use `search_path = ''`. The reviewed functions bind user operations to `auth.uid()`, and admin/custody functions enforce active-admin and, where required, AAL2 checks. They were not indiscriminately revoked because they implement intended authenticated operations.
- Performance advisor: 144 unused-index INFO notices. These are not proof an index is safe to remove; several correspond to financial, custody, rate-limit and currently unused/inactive worker paths. **No indexes were dropped.**
- Health advisor returned no lints.

## 5. Verification on current candidate HEAD

| Check | Result |
|---|---|
| `bun run test:production-hardening` | PASS, exit 0; includes new password, KYT deprecation and KYC policy tests. |
| Password breach suite | 7/7 PASS. |
| OAuth recovery + distributed rate-limit contracts | 8/8 PASS. |
| `bun run typecheck` | PASS, exit 0. |
| `bun run build:worker` | PASS; `dist/worker.js` 641.3 KB. |
| `bun run build` | PASS, exit 0; Next.js 15.5.31; 31/31 static pages generated. |
| `npm audit --omit=dev --audit-level=high` | 0 vulnerabilities. |
| Migration prefix preflight | 647 files; 647 unique valid version prefixes. |
| `git diff --check` | PASS. |
| `bun run test:all` | Exit 0 for executed test groups. |
| Disposable PostgreSQL 17 rehearsals in `test:all` | **17/17 skipped** because the current Windows process is elevated and the test harness requires a standard non-admin token. |
| Hosted financial integration suite | **Skipped** because no separate disposable Supabase project and mutation opt-in credentials are configured. |
| GitHub Actions | No workflow run returned for current push SHA. |

The 17 PostgreSQL skips and hosted financial integration skip are explicit validation gaps, not passes. No guard was bypassed.

## 6. Remaining release gates

1. **Custody:** provision and independently attest a genuine non-exportable HSM/KMS/MPC signer; authenticated endpoint, key ID, HMAC, KMS KEK wrapping, multi-party key ceremony, rotation, revocation, recovery, and end-to-end mainnet tests remain absent. Legacy exportable-key variable names must not be deleted until assets/addresses are inventoried and migrated with reconciliation and recovery evidence.
2. **KYT:** replace the deprecated transaction verdict endpoint with a supported, complete, independently validated transaction-level source and adequate free-tier quota; obtain a non-deprecated clean sample across supported chains. LTC remains disabled.
3. **Database:** perform exact version-by-version migration reconciliation (647 local unique prefixes vs 397 hosted ledger entries), create/verify backup and restore capability, run all migrations in a schema-matched disposable PostgreSQL 17/Supabase environment, and independently run the hosted financial integration suite. Do not batch-apply the unreconciled delta.
4. **Didit:** set proper application identity/domain/terms/privacy and jurisdiction metadata, minimise returned attributes, configure the webhook and verify a signed live delivery. The provider graph response-attributes control was not exposed by the connected integration; null output configuration remains a privacy blocker.
5. **Hosted Auth:** free-tier HIBP app screening is additional protection, not hosted enforcement. MFA-options warning remains; TOTP is implemented. Do not enable paid phone MFA or claim Supabase hosted leaked-password protection is resolved.
6. **Infrastructure:** move off Render Free for persistent workers and production capacity; configure health checks, observability, alerting, backups and disaster-recovery drills; configure independent RPC quorum providers.
7. **Legal/compliance:** obtain jurisdiction-specific legal advice and confirm the operating entity, custodial/VDA obligations, licensing/registration and AML program before operating with customer funds.

## 7. Safety statement

This recheck was read-only against production except for the previously applied KYC policy optimization. No live deploy, merge, customer-fund operation, new provider activation, secret-value access, secret change, Auth setting change, storage policy change, or financial-control change occurred.


## 8. Didit webhook denial-of-service and response-data minimisation — current

A final source audit found that the webhook recursively canonicalised parsed provider JSON for HMAC verification before signature authentication. The existing 2 MiB request cap did not independently bound nested JSON shape. This allowed an unauthenticated sender to make the server do recursive work on untrusted deeply nested or wide data before the HMAC check.

**Fixed in the current working candidate:**
- Added an iterative, non-recursive JSON complexity validator before any recursive canonicalisation.
- Rejects nesting deeper than 64 and inputs exceeding 50,000 JSON nodes with HTTP 400 before database access.
- Kept the streamed 2 MiB body bound and all HMAC, timestamp, application, workflow and environment checks.
- Adversarial tests cover a 70-level nested array and a 50,001-node array; both return 400 with zero database calls.
- Expanded KYC persistence tests to assert that full raw document/image/video data is not written to profile fields, decision JSON, vendor metadata, or `data.updated` persistence calls.
- Added all runtime/security/persistence contracts to `test:didit-webhook` and made `test:production-hardening` run that suite.

**Fresh live Didit workflow observation:** stable workflow `5558747f-8c69-4ade-8313-79de853de022`, published version `8b367c38-5d67-4839-9f54-b724bb45ec64`, `response_attributes=null`. Per provider semantics, null means all produced fields are included in API/webhook response, including document output and selfie/liveness media when those checks run. The connected Didit tooling exposes workflow reads/graph edits but no response-attribute setter, and this workflow is marked non-editable. No provider workflow or webhook settings were changed. The webhook destination `cf2358b5-58df-4b31-a346-fb79b750803a` remains disabled with zero deliveries.

The app-side webhook is data-minimising after receipt: `data.updated` is acknowledged without status mutation; `status.updated` persists a bounded status/warning summary, a strict profile patch, and a separate keyed document fingerprint; raw document numbers, street addresses, selfie images, liveness videos and full provider decisions are not persisted. This does not remove the provider-side transfer/privacy exposure caused by `response_attributes=null`; the KYC privacy release gate remains blocked.

### Updated candidate verification
- `bun run test:production-hardening`: exit 0, now includes `bun run test:didit-webhook`.
- Didit runtime tests: 10/10; Didit security contract: 16/16; persistence/HMAC compatibility contracts passed.
- `bun run typecheck`: exit 0.
- `bun run build:worker`: exit 0, 641.3 KB.
- `bun run build`: exit 0; Next.js 15.5.31; 31/31 static pages.
- `npm audit --omit=dev --audit-level=high`: 0 vulnerabilities.
- Migration preflight: 647 local migration files / 647 unique version prefixes.
- `git diff --check`: pass.
- No remote GitHub Actions run was returned for the previous push SHA; these checks were executed locally.


## 9. Deposit webhook RPC response minimisation — current

A cross-provider scan found that Alchemy, generic EVM deposit, BlockCypher BTC and Litecoin handlers returned the full `register_pending_deposit` service-role RPC result to the provider caller. Some routes also forwarded internal RPC error messages/codes, and Alchemy/Litecoin logged raw exception contents.

**Fixed in the current working candidate:**
- Removed every `parsedResult.raw` field from all four webhook responses.
- Replaced database-controlled rejection message/code forwarding with fixed public error labels.
- Alchemy and Litecoin top-level catch logging now uses `safeErrorLabel`, not raw exception objects or messages.
- Kept only minimal pending/already-processed result indicators and already-public transaction references.
- Added an all-provider regression contract and wired it into `test:production-hardening`.

Focused deposit webhook identity/disclosure suite: **6/6 PASS**. Full integrated gate and final build results are recorded in the PR update after this change-set's verification. No ledger-credit behavior, chain verification, worker flags, cron schedule, or production database state was changed.


### Updated verification — cross-chain deposit webhook response minimisation

The 2026-12-21 Alchemy/generic EVM/BlockCypher/Litecoin webhook disclosure patch is covered by a 6/6 focused contract suite and integrated in `test:production-hardening`.

Final current-tree checks: production-hardening exit 0; TypeScript exit 0; worker bundle 641.3 KB; `npm audit --omit=dev --audit-level=high` 0 vulnerabilities; local migration preflight 647/647 unique prefixes; `git diff --check` pass; Next.js 15.5.31 production build exit 0 with all 31/31 static pages generated. These remain local candidate checks; no GitHub Actions run has been recorded for the last pushed head.


## 10. Privileged server error/log redaction — current

A focused service-layer review found privileged PostgREST errors being logged as complete objects or returned verbatim from escrow/bulk-admin helpers. The fixes now cover platform control reads/admin checks, active-trade lookup, escrow RPC failures, bulk admin ad/user mutations, and chain fee estimation.

- Uses `safeErrorLabel` in server logs; raw database/provider exception objects/messages are not logged.
- Platform-control reads clear the local cache and throw only a static error, preserving fail-closed platform actions.
- Escrow and bulk-admin failure results return stable static text rather than database-generated error messages.
- New contract test 4/4 PASS; existing platform fail-closed and escrow identity suites 9/9 PASS; included in `test:production-hardening`.
- Current verification: production-hardening exit 0, TypeScript exit 0, worker bundle 641.3 KB, production dependency audit 0 vulnerabilities, migration prefix preflight 647/647, diff check PASS, Next.js 15.5.31 production build exit 0 with 31/31 static pages.

The change does not alter service-role authority, actor binding, platform kill switches, escrow settlement gates, or worker release capabilities.


## 11. Internal transfer and P2P trade-action RPC error redaction — current

The internal transfer route no longer returns database-controlled `error` or unrecognised `code` fields. It maps only exact reviewed SQL-domain codes to static messages; unknown codes receive a generic rejection. RPC/fee/notification/outer exception logs now use `safeErrorLabel`.

The P2P trade action route no longer logs raw `mark_p2p_trade_paid`/legacy expiry messages or returns database-supplied success text for escrow release/cancel/expiry. System-message, notification and outer exception logs are sanitised. The legacy expiry call remains behind an unconditional 503 guard until atomic refund accounting is verified.

Verification: financial error contract 2/2; isolated internal-transfer/escrow contract suite 25/25; production-hardening exit 0; typecheck exit 0; worker build 641.3 KB; prod dependency audit 0 vulnerabilities; local migration preflight 647/647; diff check pass; Next.js 15.5.31 build exit 0, 31/31 static pages.

The full hosted financial integration suite was not run because no dedicated disposable Supabase project/mutation opt-in is configured. An attempted isolated flow correctly stopped at its explicit test-only environment guard before database activity. This remains a release validation gap, not a passing integration test.

## 12. Wallet deposit API, history and sweeper recovery error redaction — current

- POST /api/wallet/deposit now returns a minimal no-store receipt rather than a raw service-role register_pending_deposit row. It preserves credited from the canonical RPC parser and separately reports alreadyProcessed; rejected results use fixed public text. No credit decision or chain verification is performed by this registration route.
- Wallet transfer/withdrawal history, canonical wallet balance and deposit-address routes use safe error labels rather than raw exception objects/messages in logs.
- Sweeper/gas-funding/recovery state no longer persists arbitrary RPC/provider exception messages. Bounded operation context plus safe labels are stored; strict custody/envelope machine codes are retained for diagnosis.
- Added and wired wallet/sweeper regression contracts: 14/14 privileged/financial/wallet/sweeper error-redaction assertions, 7/7 deposit-ingress/API assertions, and 5/5 worker custody boundary assertions.
- Full integrated test:production-hardening: exit 0; bun run typecheck: exit 0; bun run build:worker: 643.0 KB; npm audit --omit=dev --audit-level=high: zero vulnerabilities; migration preflight 647/647; git diff --check: pass; Next.js 15.5.31 production build: exit 0, 31/31 static pages.
- The separate hosted financial integration test remains skipped/blocked by its test-only guard because no disposable Supabase environment and mutation opt-in are configured. The latest full run did not use production database credentials for tests.


## 13. Admin user detail/action error-log redaction — current

The full-admin user detail and user action endpoints now log only safe error labels for unhandled exceptions; their client responses remain static HTTP 500. The admin balance-adjustment route was reviewed and retains only typed, fixed domain errors from its service, with PostgREST errors masked before reaching the route.

The 2/2 admin user error-redaction contract is wired into the standard release gate. Current integrated verification: production-hardening exit 0, TypeScript exit 0, worker build 643.0 KB, production dependency audit zero vulnerabilities, 647/647 migration prefixes, diff check clean, Next.js build exit 0 with 31/31 pages.


## 14. Auth/2FA and hot-wallet reserve reconciliation log redaction — current

Unexpected exceptions in the admin 2FA challenge/enroll/recover/enable endpoints, user login-verify/verify endpoints, and registration identity validator now log only `safeErrorLabel`, never full exception objects. Client response bodies, TOTP challenge/session signing, lockout counters, persistent rate limits and recovery flow behaviour are unchanged.

TRON/EVM reserve reconciliation results no longer carry raw node/provider exception messages. Two auth/reconciliation contract assertions pass and are wired into the production-hardening suite.

Current verification: auth hardening source suite passed; 2FA session signing passed; admin persistent rate-limit/MFA and AAL2 checks 9/9; OAuth/recovery 7/7; full `test:production-hardening` exit 0; typecheck exit 0; worker build 643.0 KB; production audit 0 vulnerabilities; migration prefixes 647/647; diff check clean; Next.js 15.5.31 build exit 0, 31/31 pages.


## 15. OAuth callback and authentication redirect hardening — current

- The TOTP login continuation redirect now validates via `safeInternalRedirectTarget`: same-origin internal destination only; rejects absolute/protocol-relative URLs, backslashes, control characters, malformed encoding, encoded/double-encoded slash/backslash separators (including interior separators), and login/auth loops. Only the path/query/hash is returned.
- The client OAuth callback uses the configured canonical application origin, not `request.url` host origin; non-HTTPS configured origin is rejected outside localhost development.
- Provider `error_description` is not reflected into query strings or logs. Callback profile/session and wallet provisioning failures are logged via safe labels or strict short machine codes only.
- `tests/safe-internal-redirect.test.ts`: 4/4 PASS; `tests/auth-callback-redirect.test.mjs`: 3/3 PASS; both wired into production-hardening.
- Full integrated gate: exit 0; TypeScript exit 0; worker build 643.0 KB; production dependency audit zero vulnerabilities; migration preflight 647/647; diff check pass; Next.js 15.5.31 build exit 0, 31/31 pages.
