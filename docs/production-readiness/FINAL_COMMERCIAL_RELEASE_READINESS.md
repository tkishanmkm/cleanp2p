# WAYONES — Final Commercial Production-Readiness Report

**Current recheck date:** 2026-12-21 (historical Stage 1–6 addenda below retain their original dates)

**Application:** WAYONES (`tkishanmkm/cleanp2p`)

**Candidate branch:** `wayones/production-hardening-20261215`, PR [#112](https://github.com/tkishanmkm/cleanp2p/pull/112)

**Current candidate HEAD:** `aca559d0d0fe0c5dad1d3b8e6b94c7e76b1f6fb3`

**Live Production URL:** `https://wayones.onrender.com` (still running older `main` SHA `445458fd1e053df2b6eb1213ad93d636576ac539`)

**Supabase Production Ref:** `eaiwgfxoiwxepinvcykg` (`paxonesflows`, PostgreSQL `17.6.1.166`)

---

## A. Executive Result — Current

**NOT APPROVED FOR COMMERCIAL CUSTOMER FUNDS.** The PR remains open/draft/unmerged and the candidate has not been deployed.

Current candidate verification includes production-hardening tests, TypeScript, worker bundle and Next.js production build. That is not a substitute for real HSM/KMS signer attestation, supported non-deprecated transaction-level KYT, full hosted database migration and backup/restore rehearsals, Didit live privacy/webhook verification, hosting/monitoring capacity, or jurisdiction-specific legal approval.

The production release interlocks remain closed: `nonExportableSigner: false`, `onchainScreening: false`, global kill switch active, withdrawals disabled, transfer/trade/ad controls blocked, and cron jobs 17/18/19 inactive.

The current source and independent production recheck are recorded in [PRODUCTION-RECHECK-2026-12-21.md](PRODUCTION-RECHECK-2026-12-21.md). This report supersedes older executive verdicts and infrastructure counts below; historical addenda remain as dated evidence only.

---

## B. Supporting Reports in `docs/production-readiness/`

- [CODEBASE_MODULE_MAP.md](file:///C:/Users/theki/wayones-release-audit-20261215/docs/production-readiness/CODEBASE_MODULE_MAP.md) — Complete 712-file module-to-DB-to-test trace map.
- [SECURITY_FINDINGS.md](file:///C:/Users/theki/wayones-release-audit-20261215/docs/production-readiness/SECURITY_FINDINGS.md) — All confirmed defects fixed with regression tests + classification of all dependency/lint/advisor warnings.
- [DATABASE_MIGRATION_RECONCILIATION.md](file:///C:/Users/theki/wayones-release-audit-20261215/docs/production-readiness/DATABASE_MIGRATION_RECONCILIATION.md) — Reconciliation of all 641 local vs 339 prod migrations, 302 local-only analysis, missing Nov/Dec RPCs/tables, and safe rollout order.
- [LOCAL_POSTGRES17_REHEARSAL.md](file:///C:/Users/theki/wayones-release-audit-20261215/docs/production-readiness/LOCAL_POSTGRES17_REHEARSAL.md) — All 16 local PG 17.12 rehearsals + controlled concurrency/load/recovery latency metrics.
- [AUTOMATED_TEST_RESULTS.md](file:///C:/Users/theki/wayones-release-audit-20261215/docs/production-readiness/AUTOMATED_TEST_RESULTS.md) — Automated suite coverage, mock vs live boundaries, and explicit skip accounting.
- [CUSTODY_SIGNER_READINESS.md](file:///C:/Users/theki/wayones-release-audit-20261215/docs/production-readiness/CUSTODY_SIGNER_READINESS.md) — Signer abstraction, worker path integration, and legacy private-key env variable retirement plan.
- [DEPOSIT_WITHDRAWAL_KYT_READINESS.md](file:///C:/Users/theki/wayones-release-audit-20261215/docs/production-readiness/DEPOSIT_WITHDRAWAL_KYT_READINESS.md) — Deposit credit gate, PublicAML limits/LTC exclusion, withdrawal/sweeper invariants, and double-entry ledger controls.
- [DIDIT_INTEGRATION_READINESS.md](file:///C:/Users/theki/wayones-release-audit-20261215/docs/production-readiness/DIDIT_INTEGRATION_READINESS.md) — Didit KYC-only contract status and live workspace/webhook prerequisites.
- [INFRASTRUCTURE_CAPACITY_READINESS.md](file:///C:/Users/theki/wayones-release-audit-20261215/docs/production-readiness/INFRASTRUCTURE_CAPACITY_READINESS.md) — Live Render/Supabase probe telemetry, Free-tier limits, and scaling upgrades.
- [EXTERNAL_RELEASE_REQUIREMENTS.md](file:///C:/Users/theki/wayones-release-audit-20261215/docs/production-readiness/EXTERNAL_RELEASE_REQUIREMENTS.md) — Actionable owner checklist using env variable names only.

---

## C. Summary of Work Completed in This Hardening Cycle

1. **Non-Exportable Signer & Custody Boundary (`be1a343d`–`d7c7915e` + current suite integration):**
   - Verified `NonExportableSignerProvider` / `RemoteKmsSignerAdapter` integration in `src/jobs/withdrawalWorker.ts` (`TRC20`, `BTC`, `LTC`, `ERC20`/`BEP20`) and all 8 signing entrypoints in `src/jobs/sweeperWorker.ts`, plus fail-closed `423` on `/api/wallets/provision-address`.
2. **Code Security Defect Remediation:**
   - **Moderator Spoofing (`SEC-01`):** Fixed `GET /api/trades/[tradeId]` (`src/app/api/trades/[tradeId]/route.ts`) so participant messages containing `"Moderator"` or `[MODERATOR]` cannot impersonate `Wayones Moderator` (`is_system: true`).
   - **Admin Open Redirect (`SEC-02`):** Sanitized `redirectTo` to strict relative `/adminnarayan*` paths in `src/app/adminnarayan/login/page.tsx` and `src/app/adminnarayan/login/challenge/page.tsx`.
   - **Opaque Didit Webhook Bypass in Maintenance (`SEC-03`):** Exempted `/${token}/webhook/didit` in `src/middleware.ts`.
   - **Pre-Auth Ad Enumeration (`SEC-04`):** Moved authentication (`401`) and `enforceApiRateLimit` ahead of `findAdById` in `PUT /api/ads/[adId]`.
   - **Missing Distributed Rate Limits & Admin Merchant Audit (`SEC-05`):** Added `enforceApiRateLimit` to `kyc/initiate`, `kyc/sync`, `wallet/resolve-deposit-recipient`, `auth/authorize-oauth`, `admin/merchant` (with UUID/tier/status validation + `admin_audit_logs` write), `user/block`, `user/delete-account`, and `internal/provision` (user path).
   - **Error Leak Scrubbing & External Timeouts (`SEC-06`):** Scrubbed raw error messages from `internal/gas-oracle`, `wallet/deposit-address`, and `internal/provision` 500 responses and added `AbortSignal.timeout(8s/10s)` to `src/lib/fees.ts`, `src/lib/gas-oracle.ts`, and `src/app/api/trades/[tradeId]/chat-limit-support/route.ts`.
3. **Database Reconciliation & Extended PG 17 Verification:**
   - Audited all 641 local migrations vs 339 prod rows, pinpointed missing Nov/Dec RPCs/tables, identified 4 zero-byte `20261118*` placeholders and the historical missing semicolon in `20261201105427`, and built two permanent PG 17 rehearsal suites: `tests/rehearsal-migration-reconciliation.pg17.mjs` and `tests/rehearsal-load-recovery-adversarial.pg17.mjs` (both wired into `package.json` `test:pg17`).

---

## D. Production Safety Status

- **Production Database Modified?** **No.** All interactions with `eaiwgfxoiwxepinvcykg` were strictly read-only SQL queries and security-advisor inspections.
- **Production Migrations Applied?** **No.**
- **Production Secrets Changed?** **No.** Zero secret values read or logged.
- **Production Deployment Performed?** **No.** Render remains at `445458fd1e053df2b6eb1213ad93d636576ac539`.
- **Real Funds / Transactions Used?** **No.** Synthetic fixtures and local PG 17 / mocked RPCs only.
- **Financial Interlocks Modified?** **No.** `PRODUCTION_FUNDS_CAPABILITIES` (`nonExportableSigner: false`, `onchainScreening: false`), `system_settings` (`prevent_withdrawals=true`, `prevent_transfers=true`, `prevent_new_trades=true`, `prevent_new_ads=true`), `platform_settings` (`global_kill_switch_active=true`, `withdrawals_enabled=false`), and Cron jobs `17`/`18`/`19` (`active=false`) remain completely locked.
- **PR #112 Merged?** **No.** Branch stays unmerged and ready for final external review.

---

## E. Final Administrator Decision

**WAYONES CANNOT safely accept customer funds or conduct live commercial P2P trading today.**
While the application code, fail-closed release interlocks, worker custody boundaries, and local PostgreSQL 17 database rehearsals meet the standard of a **conditionally verified technical release candidate**, commercial launch remains blocked until all external vendor, infrastructure, migration, backup/restore, and legal/compliance gates in `EXTERNAL_RELEASE_REQUIREMENTS.md` are independently fulfilled and attested.

---

## F. Stage 2 Security Hardening Addendum Summary (2026-12-18)

Continuing from `cd0e78af`, the Second-Stage Security Hardening Addendum resolved verified rate-limiting, envelope cryptography, post-quantum off-chain architecture, and AI-assisted attack-resistance gaps while keeping all production financial locks closed:

1. **Trusted-Proxy GCRA Distributed Rate Limiting:** Eliminated leftmost `X-Forwarded-For` spoofing via `src/lib/security/client-ip.ts`, separated `account` and `ip` buckets in `src/lib/security/api-rate-limit.ts`, unified all withdrawal/P2P/ad/upload/username/provisioning alias scopes + added post-auth service enforcement in `src/lib/services/withdrawalService.ts`, and upgraded `consume_distributed_rate_limit` to row-locked PostgreSQL GCRA with bounded `SKIP LOCKED` cleanup in `supabase/migrations/20261218100000_gcra_distributed_rate_limiting.sql` (`642` unique local migrations).
2. **Envelope Encryption & Key Rotation:** Added versioned DEK-per-record AAD-bound envelope encryption (`src/lib/crypto/envelope-encryption.ts`) with fail-closed external KMS boundary, plus zero-downtime `*_PREVIOUS` rotation rings in `user-2fa-crypto.ts`, `admin-2fa-crypto.ts`, `private-b2-encryption.ts`, and `b2.ts`.
3. **Runtime-Verified Post-Quantum Design:** Implemented Node `24.20.0` / OpenSSL `3.5.7` hybrid `ML-KEM-768 + X25519` (`HKDF-SHA256` transcript salt + AES-256-GCM) and FIPS 204/205 (`ML-DSA-65`, `SLH-DSA-SHA2-128s`) off-chain signatures in `src/lib/crypto/post-quantum.ts`, isolated from experimental live money paths and documenting that L1 `secp256k1` chains are outside WAYONES control.
4. **AI-Assisted Credential Abuse & Attack Resistance:** Fixed `actions/route.ts` non-UUID legacy `ads` filter query and verified synthetic credential-takeover/replay/webhook-forgery scenarios fail closed across tests.

**Executive Verdict Unchanged:** **CONDITIONALLY READY — local implementation and tests pass, but identified external release gates remain.** Customer funds remain locked (`nonExportableSigner: false`, `onchainScreening: false`, production DB/Render unchanged, PR #112 unmerged).

---

## Stage 3 Closure Summary Addendum (2026-12-18)

- Added Stage 3 closure report [STAGE3_FINAL_RELEASE_GATE_CLOSURE.md](file:///C:/Users/theki/wayones-release-audit-20261215/docs/production-readiness/STAGE3_FINAL_RELEASE_GATE_CLOSURE.md), pinned `"engines": { "node": ">=24.20.0" }` in `package.json`, added idempotent forward migration `supabase/migrations/20261218110000_consolidate_permissive_select_policies.sql` resolving all 14 Supabase `multiple_permissive_policies` warnings (`643` total unique local migrations), and verified `tests/rehearsal-advisors-policy-consolidation.pg17.mjs` (`18/18` local PostgreSQL 17 suites passing).
- **Executive Verdict:** **CONDITIONALLY READY — local engineering and PostgreSQL 17 checks pass; external provider, database rollout, Didit legal/billing, Dashboard Auth, and Render scaling gates remain open before commercial funds release.**

---

## Stage 5 Final Hardening Summary Addendum (2026-12-18)

- **Added Architecture & Owner Guides:**
  - [CUSTODY_OPEN_SOURCE_MPC_DESIGN.md](file:///C:/Users/theki/wayones-release-audit-20261215/docs/production-readiness/CUSTODY_OPEN_SOURCE_MPC_DESIGN.md) (`NON-EXPORTABLE SIGNER NOT PRODUCTION ATTESTED`; OpenBao/SoftHSM2/ZetaChain `tss-lib` analysis + local `threshold-mpc-poc.ts` PoC strictly blocked in production)
  - [PUBLICAML_CURRENT_API_CONTRACT.md](file:///C:/Users/theki/wayones-release-audit-20261215/docs/production-readiness/PUBLICAML_CURRENT_API_CONTRACT.md) (live OpenAPI `3.1.0` contract verification, canonical outcome model, fail-closed UTXO/truncated/warning guards, `LTC` disabled)
  - [DIDIT_GOGOANIM_OWNER_CONFIGURATION.md](file:///C:/Users/theki/wayones-release-audit-20261215/docs/production-readiness/DIDIT_GOGOANIM_OWNER_CONFIGURATION.md) (`5558747f-8c69-4ade-8313-79de853de022` at `$0.65/session <= $0.70`, white-label OFF, minimal `response_attributes`, Sandbox playbook, blank compliance form)
  - [SUPABASE_PRODUCTION_RECONCILIATION.md](file:///C:/Users/theki/wayones-release-audit-20261215/docs/production-readiness/SUPABASE_PRODUCTION_RECONCILIATION.md) (`339` prod vs `644` local migrations, live Security/Performance Advisors, accepted disabled leaked-password warning)
  - [VAULT_AND_RENDER_ENV_INVENTORY.md](file:///C:/Users/theki/wayones-release-audit-20261215/docs/production-readiness/VAULT_AND_RENDER_ENV_INVENTORY.md) (all 26 `vault.secrets` metadata names vs Render env inventory — zero secret values)
  - [STAGE5_FINAL_LOCAL_REHEARSAL.md](file:///C:/Users/theki/wayones-release-audit-20261215/docs/production-readiness/STAGE5_FINAL_LOCAL_REHEARSAL.md) (final verified commit SHA, complete local suite results, and 10-point release decision)
- **Official Supabase Auth TOTP MFA (`aal2`) Implemented:** Full enrollment/challenge/verify/unenroll UI (`SupabaseMfaManager`), `/api/auth/mfa`, server `enforceSupabaseMfaAal2` gates across admin/withdrawal/transfer/P2P release/factor disable, and `20261218120000_supabase_mfa_aal2_rls_and_rpc_guards.sql` (`AS RESTRICTIVE` RLS + RPCs, rehearsed on PG 17).
- **Production Safety Locks Preserved:** `NON-EXPORTABLE SIGNER NOT PRODUCTION ATTESTED`, `PRODUCTION_FUNDS_CAPABILITIES` (`nonExportableSigner: false`, `onchainScreening: false`), `LTC` disabled, leaked-password protection disabled per policy, PR #112 unmerged, Render & production Supabase unchanged.
- **Executive Verdict:** **CONDITIONALLY READY FOR CONTROLLED DEPLOYMENT REVIEW / NOT READY FOR LIVE COMMERCIAL FUNDS** (`NON-EXPORTABLE SIGNER NOT PRODUCTION ATTESTED` + external KYT/Didit/DB/Render gates remain open).

---

## Stage 6 Closure Summary Addendum — Custody Signer & PublicAML KYT (2026-12-18)

- **Stage 6 Reports:** [STAGE6_CUSTODY_SIGNER_FINAL.md](file:///C:/Users/theki/wayones-release-audit-20261215/docs/production-readiness/STAGE6_CUSTODY_SIGNER_FINAL.md), [STAGE6_PUBLICAML_KYT_FINAL.md](file:///C:/Users/theki/wayones-release-audit-20261215/docs/production-readiness/STAGE6_PUBLICAML_KYT_FINAL.md), and [STAGE6_CUSTODY_AND_KYT_TEST_EVIDENCE.md](file:///C:/Users/theki/wayones-release-audit-20261215/docs/production-readiness/STAGE6_CUSTODY_AND_KYT_TEST_EVIDENCE.md).
- **Stage 6 Code & Migration Deliverables:** Hardened `non-exportable-signer.ts` (BIP-174 PSBT, EVM gas/nonce, TRON permission weight/expiry, KYT freshness), `threshold-mpc-poc.ts` (sealed share corruption checks, dynamic replacement resharing, zeroization), `mpc-signer-service.ts` (isolated HMAC gateway verifier), `publicaml-evidence-aggregator.ts` + `onchain-kyt-screening.ts` (live OpenAPI `3.1.0` contract, `PropagationRebuild` guard, `Deprecation: true` detection, circuit breaker, SHA-256 evidence digest), fixed `withdrawalWorker.ts` (`script_hex`, PSBT, KYT re-screening) and `confirmationsWorker.ts` (`block_hash` reorg check), and added idempotent migration `20261218130000_kyt_evidence_audit_and_signer_intent_binding.sql` (`custody_signer_operations` + reorg/freshness triggers).
- **Post-Edit Verification:** `bun run test:production-hardening` (`124/124` in 13 blocks), `bun run test:all` (`367` test-runner + `7` bun + `15/15` PG17 + `13` standalone `tsx`, with `1` hosted-DB `[SKIPPED]`), `5/5` standalone PG17 (`20/20` total PG17), `scripts/agentic-quality-gate.ps1` (`5/5` PASS including `23/23` Playwright E2E and Next build), `npm run build:worker` (`633.6kb`), `npm audit --omit=dev` (`0` vulnerabilities), and `645/645` unique valid migrations.
- **Final Release Decision:** **NOT READY FOR COMMERCIAL FUNDS (`NON-EXPORTABLE SIGNER NOT PRODUCTION ATTESTED` / `KYT NOT PRODUCTION VERIFIED`; CODE GATES REMAIN CLOSED AT `false`, PRODUCTION RUNTIME & `main` UNCHANGED).**


---

## Current Production Recheck Addendum — 2026-12-21

This addendum is authoritative over the older Stage 1–6 executive status and infrastructure counts above. Historical entries remain unchanged as point-in-time evidence.

- Current pushed candidate: `aca559d0d0fe0c5dad1d3b8e6b94c7e76b1f6fb3`; PR #112 remains open/draft/unmerged.
- Production remains on Render `main` SHA `445458fd1e053df2b6eb1213ad93d636576ac539`; candidate code is not deployed.
- Supabase now reports 397 migration-ledger rows; local migration preflight reports 647 local files and 647 unique prefixes. The exact version-by-version difference and full rollout order are not yet reconciled.
- KYC service-only RLS optimization was applied to production in commit `d100d23b`; both policy role/command boundaries remain unchanged.
- PublicAML deprecated transaction endpoint now remains REVIEW under strict policy even without the deprecation response header. A non-deprecated transaction verdict provider is still required.
- Free HIBP application-level password screening was added to signup/reset/password-change paths. It does not replace the hosted Supabase Auth leaked-password feature; direct Supabase Auth calls can bypass the app-level check.
- Latest Supabase advisor: zero critical security findings; Auth configuration warnings remain; 17 authenticated-callable security-definer warnings reviewed (anon EXECUTE denied); 144 unused-index INFO notices not blindly removed. All public tables have RLS enabled; the private trade-attachments storage bucket remains default-deny for browser roles.
- Latest local candidate verification: production-hardening exit 0; password breach 7/7; OAuth recovery/rate-limit contracts 8/8; typecheck, worker build, Next.js build 31/31 pages and production dependency audit (0 vulnerabilities) passed.
- Latest full test run had 17/17 PG17 disposable rehearsals skipped because the active Windows process was elevated; hosted financial integration was skipped without a separate disposable Supabase environment. No guard was bypassed.
- Live financial interlocks remain closed; Render remains Free; signer, KYT API key, independent TRON secondary RPC and Didit live privacy/webhook prerequisites remain absent or unverified.

**Current release verdict: NOT APPROVED FOR COMMERCIAL CUSTOMER FUNDS.** See [PRODUCTION-RECHECK-2026-12-21.md](PRODUCTION-RECHECK-2026-12-21.md) and the 2026-12-21 addendum in [SECURITY_FINDINGS.md](SECURITY_FINDINGS.md).


## Current Security Hardening Addendum — Didit Webhook (2026-12-21)

- Fixed a high-risk pre-authentication webhook denial-of-service vector: untrusted JSON is now iteratively checked for maximum depth (64) and node count (50,000) before recursive HMAC canonicalisation. Existing 2 MiB streamed body cap remains. Deep/wide requests are rejected with HTTP 400 before any database access.
- Added runtime regressions for deep and wide payloads, and assertions that raw OCR document, address, selfie, video and full provider decision fields are never persisted by approval or `data.updated` paths.
- Wired the Didit runtime, security and persistence suites into `test:didit-webhook` and the standard `test:production-hardening` release gate.
- Final local checks for this change set: production-hardening exit 0; Didit runtime 10/10; Didit security contracts 16/16; typecheck exit 0; worker build exit 0 (641.3 KB); Next.js 15.5.31 build exit 0 (31/31 static pages); production dependency audit 0 vulnerabilities; migration preflight 647/647 unique versions; diff check passed.
- Provider-side privacy remains blocked: live Didit workflow `response_attributes=null` returns all data generated by its checks, and the connected Didit management tools do not expose a setter for this field; the active workflow is non-editable. App-side storage is minimized, but provider-side response minimisation must still be completed before KYC commercial release. The Didit webhook destination remains disabled, with zero deliveries.
- PR #112 remains open/draft/unmerged; production remains on the older Render `main` deploy. No deployment, workflow publication, provider webhook activation or funds-control change was performed.


## Deposit Ingress Disclosure Hardening Addendum — 2026-12-21

All four customer-deposit webhook handlers (Alchemy, generic EVM, BlockCypher BTC and Litecoin) were returning raw `register_pending_deposit` service-role RPC output to the webhook sender. This is now removed. Provider callbacks receive only minimal pending/already-processed outcomes and existing public transaction references. Internal database error codes/messages are replaced with fixed response text; Alchemy and Litecoin exception logs use safe error labels. New all-provider regression coverage passes 6/6 and is included in the standard production-hardening gate. Financial crediting and confirmation logic were not changed.


## Final Cross-Chain Ingress Privacy Check — 2026-12-21

A source audit across all customer deposit ingress providers removed full internal service-role RPC outputs and database error messages from Alchemy, generic EVM, BlockCypher BTC and Litecoin webhook responses. Alchemy and Litecoin outer exception logging also uses safe error labels. The 6/6 focused regression suite is now part of the standard production-hardening gate. Full candidate hardening, typecheck, worker build, production dependency audit, migration preflight, diff check and Next.js 31/31-page build passed locally. The release gate remains closed pending external custody/KYT/database/Didit/hosting/legal prerequisites.


## Privileged Error-Disclosure Hardening Addendum — 2026-12-21

Platform-control, escrow reservation, bulk administrator operations and chain fee estimation now use safe error labels in server logs and static client-facing failure messages. Platform-control failures still invalidate cached controls and fail closed; escrow/bulk-admin operations do not leak Postgres error messages to clients. New regression contract 4/4 and existing platform/escrow identity suites 9/9 pass, included in the integrated hardening gate. TypeScript, worker build, zero-vulnerability production audit, 647/647 migration prefix check, diff check and Next.js 31/31 static-page production build all pass locally.


## Internal Transfer and P2P Error-Disclosure Hardening — 2026-12-21

The internal transfer API now maps only reviewed SQL-domain codes to static messages and no longer forwards database RPC text; unknown codes return a generic rejection. P2P trade paid/release/cancel/expiry handlers use fixed public messages and safe error labels rather than raw database exception or success strings. New financial RPC redaction contract passes 2/2; focused transfer/escrow checks pass 25/25; full production-hardening, TypeScript, worker build, production dependency audit, migration preflight, diff check and Next.js 31/31-page production build pass locally. Hosted financial integration remains unverified because no isolated disposable Supabase test project is configured; the suite's safety guard prevented any production DB use.

## Wallet and Sweeper Recovery Data-Minimisation Addendum — 2026-12-21

The authenticated wallet deposit-registration route no longer returns the raw service-role RPC row; it returns a minimal no-store receipt and preserves the canonical parser's credited field separately from alreadyProcessed. Transfer/withdrawal history, wallet balance and deposit-address error logging now uses safe labels. Sweeper/gas-funding/recovery persistence and result objects no longer contain raw provider/database exception text; bounded context and strict custody/envelope machine codes are retained.

Verification: 14/14 privileged/financial/wallet/sweeper redaction contracts; 7/7 deposit ingress/API checks; 5/5 worker custody boundary checks; full production-hardening exit 0; TypeScript exit 0; worker bundle 643.0 KB; production dependency audit 0 vulnerabilities; 647/647 migration preflight; diff check pass; Next.js 15.5.31 build exit 0 with 31/31 static pages. Hosted financial integration remains unverified without an isolated disposable Supabase environment; no production financial data was used.


## Admin User-Route Diagnostic Redaction — 2026-12-21

Admin user-detail and user-action handlers now log only safe exception labels and preserve generic client errors. The balance adjustment endpoint was reviewed; typed domain errors are fixed and service-level PostgREST errors are masked. Contract test 2/2 passes and is part of the integrated production-hardening gate. Typecheck, worker build, production dependency audit, migration preflight, diff check and Next.js 31/31-page build passed locally.


## Auth and 2FA Diagnostic Redaction — 2026-12-21

Admin/user 2FA challenge, enrollment, recovery, enable, login-verification and registration-validation handlers now log only safe exception labels while preserving authentication decisions, signed session cookies, recovery behaviour, and persistent rate-limit/lockout semantics. TRON/EVM hot-wallet reserve reconciliation reports also no longer expose raw provider exception messages. New auth/reconciliation contract test 2/2 passes; existing 2FA/MFA 9/9 and OAuth/recovery 7/7 tests pass. Integrated production hardening, TypeScript, worker build, production audit, 647/647 migration preflight, diff check, and Next.js 31/31-page production build all pass locally.


## OAuth Redirect and Callback Privacy Hardening — 2026-12-21

The 2FA continuation path now uses a same-origin internal redirect validator that rejects absolute/protocol-relative targets, backslashes, control characters, malformed encoding, encoded/double-encoded separators and auth-loop destinations. The OAuth client callback uses the configured canonical origin, does not trust the request host, and no longer reflects provider error descriptions into redirect URLs/logs. Provider/profile/session/provisioning failure logs are reduced to safe labels/codes.

Regression suites pass 4/4 for internal redirect cases and 3/3 for OAuth callback contract, both included in the full hardening gate. Full production-hardening, TypeScript, worker build, production audit, migration preflight, diff check, and Next.js 31/31-page production build pass locally.


## Current signer/KYT hardening candidate — 2026-12-21 (authoritative addendum)

An additive local candidate has been prepared to make the cached and fresh KYT paths, deposit credit trigger and custody signer trigger enforce the same complete-evidence rules. It binds transaction inclusion to the canonical block hash under the active confirmation-worker lease, rejects warnings/partial/deprecated/expired evidence, and ties withdrawal, sweep, gas-funding and TRON resource signer intents to their exact authoritative operation rows. A separate service-role-only SQL RPC persists the independently verified deposit block identity before the existing atomic credit RPC. LTC remains denied for signer use and disabled in the network registry. The Rust E2E test harness now supplies its loopback-only override only in test environment; production transport checks remain strict.

Candidate checks currently confirmed locally: TypeScript typecheck; KYT contract 6/6; worker bundle 696.1 KB; Next.js 15.5.31 build with 31/31 static pages; production dependency audit 0 vulnerabilities; migration preflight 656/656 unique prefixes; and diff check. The full `test:production-hardening` command is being rerun after the final SQL/test-fixture changes. PostgreSQL 17 execution of the new rehearsal and the Rust release/three-peer E2E must pass in the next GitHub Actions run. Cargo is not installed on the Windows workstation, so no local Rust build is claimed. The additive migration has not been applied to hosted Supabase; no production financial data, wallet balance, key, secret, funds gate or Render deployment was changed.

**Release verdict remains NOT APPROVED for commercial customer funds.** Hosted Render still serves old `main`, not this candidate. The production 2-of-3 signer does not yet have independent deployed peer/gateway/attestor failure domains, operational HSM/KMS non-exportable key protection, PKI/mTLS trust roots, a real DKG and tested recovery ceremony, or live endpoint/key configuration. A production-grade non-deprecated transaction KYT provider is not configured, and Litecoin stays disabled/manual review. Supabase production migration reconciliation, Didit response minimisation, legal/compliance profile, provider webhook activation/testing, independent security review and owner-side operating controls remain release prerequisites. All mainnet money-movement interlocks must remain closed until these are verified.


### Provider compatibility review — PublicAML documentation check (2026-12-21)

The current PublicAML API documentation describes `POST /v2/enrich` as the address-risk endpoint and lists `/v1/transactions` and `/v1/address-transactions` as transaction-history/graph endpoints. Its current published endpoint list does not include the older `/v1/tx-enrich` transaction-risk endpoint used by the candidate adapter. PublicAML's published coverage table lists BTC, ETH, BNB Chain and TRON, not Litecoin. The provider describes the service as free and says an API key is optional for higher rate limits; this does not supply a contractual service-level guarantee for a custodial mainnet workload. See the current provider docs: https://publicaml.org/api/ and https://publicaml.org/api/enrich/.

Consequently the candidate deliberately continues to return REVIEW/UNAVAILABLE for transaction-level approvals when the deprecated/unlisted transaction-enrichment path is encountered. The raw `/v1/transactions` and `/v1/address-transactions` endpoints are useful graph evidence but are not, by themselves, a provider risk verdict. Do not convert their presence or an address-only low risk score into an approved transaction. Litecoin remains disabled/review-only; a supported Litecoin KYT provider or a documented internally governed risk model with independent transaction evidence is still required before Litecoin customer deposits or withdrawals can be enabled.

### TRON resource and gas signer lifecycle correction

The current additive candidate also includes a service-role-only `bind_tron_gas_funding_wallet_identity` RPC. The TRON sweeper validates the configured public hot-wallet address, then binds it to the exact pending gas-funding row under the live sweep lease before remote signing. Once bound, a different wallet address cannot replace it. The signer trigger separates pre-broadcast sweep/gas/delegation states from post-broadcast/recovery states for resource undelegation, and permits an undelegation signature only for an exact `DELEGATED` resource row, pool, receiver and amount. The PG17 rehearsal now covers accepted broadcasted undelegation, conflicting TRON funding-wallet rebind, and a stale-lease rejection.

These additions remain an uncommitted, unmerged candidate until the full local test suite and independent Linux PostgreSQL 17/Rust CI succeed. Hosted Supabase and Render remain unchanged.


### TRON gas-funding pre-sign crash recovery — final candidate update (2026-12-21)

A final hosted-schema review found that binding the TRON funding wallet before signing introduced a distinct pre-sign recovery state: `RECOVERY_REQUIRED`, no EVM nonce, no signed bytes/hash, but an already bound funding-wallet address. The existing gas claim RPC treated that state as inconsistent. The candidate now replaces `claim_gas_funding_operation` with the canonical hosted implementation plus a narrowly scoped TRC20 recovery branch. It permits a new worker with a live sweep lease to resume only when the previously bound funding wallet remains present, no nonce/signed bytes/transaction hash exists, and the original amount is unchanged. It preserves the EVM nonce-based retry path, never overwrites a bound TRON wallet, and makes the amount immutable after the TRON wallet is bound.

The PublicAML PG17 rehearsal now exercises this recovery path as a real SQL function call, checks the wallet and amount after reclaim, and verifies that a changed amount is rejected. The static KYT contract suite is now 8/8 locally. The full production-hardening suite passed on the workstation, the worker bundle built at 696.8 KB, TypeScript typecheck passed, migration preflight remains 656/656 unique prefixes, and production dependency audit found 0 vulnerabilities. The actual PostgreSQL 17 execution and Rust live-three-peer test still require the next Linux GitHub Actions run; they are not claimed as passed locally.

No hosted Supabase migration has been applied and no Render release, signer endpoint, key, wallet or financial switch has been changed. The release verdict remains **NOT APPROVED for customer funds** pending independent Linux CI, real production 2-of-3 peer/gateway/attestor deployment and HSM/KMS-backed key-protection ceremony, supported non-deprecated transaction-level KYT, Didit production minimisation/webhook verification, hosted migration reconciliation, owner operating controls and independent security/compliance review.
