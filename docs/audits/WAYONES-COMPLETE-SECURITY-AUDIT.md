# WAYONES — Complete Security Audit & Master Release Checklist

**Audit Date:** 2026-12-16  
**Repository:** `tkishanmkm/cleanp2p` (`c:\Users\theki\wayones-release-audit-20261215`)  
**Audited Branch / HEAD Baseline:** `wayones/production-hardening-20261215` at `eae5364a386d05e268852275137c367a04660da5` (22 commits ahead of `origin/main` `445458fd`, plus uncommitted working tree repairs verified locally in this session)  
**Production Supabase:** `eaiwgfxoiwxepinvcykg` (`paxonesflows`, PostgreSQL `17.6.1.166`, 338 applied migrations)  
**Staging Supabase:** `tazvjyrdondcrdrkggqe` (`cleanp2p-staging`, 9 applied migrations — not schema-equivalent)  
**Production Render URL:** `https://wayones.onrender.com` (currently running older `origin/main` build `445458fd`, emitting `x-powered-by: Next.js`)

---

## Executive Verdict

```text
WAYONES COMMERCIAL PRODUCTION STATUS: NOT READY
```

While the local application source, SQL guards, Next.js build (`bun run build`), worker bundle (`bun run build:worker`), automated tests, local disposable PostgreSQL 17 rehearsals (see Phase III custodial lifecycle + infra/concurrency rehearsals), and local Playwright E2E/WCAG/locale checks pass cleanly after all security, custody, KYT, rate-limit, and UI fixes, **customer-funds launch gates 1–9 remain blocked** by unaligned Render deployment (`445458fd` still live without CLI/API deploy access), live `prevent_transfers=false` & `prevent_new_trades=false` (no authenticated admin session available cleanly), free-tier Supabase (`tier_free`) lacking PITR/snapshot backup verification prior to prod DDL, exportable Vault custody material (`nonExportableSigner=false`), missing live KYT vendor (`onchainScreening=false`), missing second distinct TRON mainnet endpoint value, unconfigured Didit KYC, Free-tier Render capacity, and staging schema divergence. All financial switches (`withdrawals_enabled=false`, `utxo_withdrawals_enabled=false`, `global_kill_switch_active=true`, `prevent_withdrawals=true`, Cron jobs 17/18/19 `active=false`) and source-level fail-closed release interlocks (`PRODUCTION_FUNDS_CAPABILITIES`) keep customer funds locked while blockers remain unresolved. (For full Phase III custodial findings, balance taxonomy, AWS/GCP KMS compatibility, and 6-asset chain signing proofs, see [WAYONES-CUSTODIAL-WALLET-FINAL-AUDIT.md](file:///c:/Users/theki/wayones-release-audit-20261215/docs/audits/WAYONES-CUSTODIAL-WALLET-FINAL-AUDIT.md).)

---

## Verification Scope Separation (Truthfulness Contract)

| Layer | Evidence Source | What Was Actually Proved | What Is NOT Proved |
|---|---|---|---|
| **Local Unit & Contract** | `tests/*.test.{ts,mjs}` + `postgrest-and-error-leak-hardening.test.mjs` | Fail-closed source patterns, crypto envelope format, strict decimals, PostgREST sanitization, error redaction | Does not prove live DB RPC behavior or external vendor API connectivity |
| **Disposable PostgreSQL 17** | 9 `rehearsal-*.pg17.mjs` + custody-vault PG17 harnesses (**10/10**) against local PG 17 binaries | Real SQL execution, `SECURITY DEFINER` ACL/search_path, RLS policies, `asset_networks`, 4-row orphan quarantine, atomic distributed rate limit, `expire_p2p_trade` hardening, concurrent escrow release/cancel races & internal transfer conservation | Uses local reconstructed schema fixtures, not full 338-migration replay |
| **Mock-Backed Playwright E2E** | `npx playwright test` (**21/21** specs against `next dev` + mock `127.0.0.1:54321` Supabase/Auth) | Rendering, navigation, Hindi/French/Spanish/Arabic RTL locales, 10-viewport responsive fit (`320x640`..`1920x1080`), `/settings` 320px overflow fix, `/buy` & `/faq` & core authenticated WCAG 2.1 A/AA contrast & axe-core | Does NOT prove real Google/Discord OAuth, real Supabase PostgREST, or live escrow settlement |
| **Production Read-Only Inspection** | `supabase_mcp` (`eaiwgfxoiwxepinvcykg`), `GET https://wayones.onrender.com` | 338 migrations, table row counts (`wallets=0`, `hot_wallet_config=0`), live pause flags, 10 `authenticated` SECDEF advisories, Cron 17/18/19 inactive | No production DB write, live user login, or mainnet tx test executed |
| **Staging Read-Only Inspection** | `supabase_mcp` (`tazvjyrdondcrdrkggqe`) | Only 9 migrations applied; missing core app schema | Cannot host full `test:financial-integration` (`SKIP` due to missing schema-matched URL/key) |
| **Testnet / Live Custody / Didit** | Source code & provider telemetry (`22-didit-only-environment-setup-20261215.md`, `wallet_cron_runs #4233`) | `nonExportableSigner=false`, `onchainScreening=false`, Didit balance `$0.00` draft workflow | Blocked: no testnet E2E funded tx, no KMS/HSM ceremony, no live Didit webhook test |

---

## Repairs Implemented & Verified in This Audit Session

1. **SQL Trigger Bug Fixed (`supabase/migrations/20261216090000_trade_chat_server_side_security_guards.sql`)**
   - Removed undeclared `AND NOT v_is_elevated` from `public.guard_trade_messages_sender()` which would fail at runtime with PostgreSQL SQLSTATE `42703` on every authenticated user message insert.
   - Rehearsed `20261216090000`, `20261216091000`, and `20261216092000` in real local PG 17 (`tests/rehearsal-20261216-migrations.pg17.mjs`, PASS).
2. **PostgREST `.or()` Filter Injection Remediated**
   - Created shared sanitizer/validator module `src/lib/security/postgrest-filter.ts` (`normalizeSafePostgrestIdentifier`, `sanitizePostgrestSearchTerm`).
   - Enforced strict regex `/^[A-Za-z0-9_-]{1,24}$/` on `asset` filters in `src/app/api/wallet/history/withdrawals/route.ts` and `src/app/api/wallet/history/transfers/route.ts`.
   - Tightened `cleanAdId` in `src/app/api/p2p/orders/create/route.ts` (`/^[A-Za-z0-9_-]{1,128}$/`), validated `adId` in `src/app/ad/actions.ts`, and sanitized admin free-text search queries in `src/app/adminnarayan/audit-logs/page.tsx` and `src/app/adminnarayan/search/page.tsx`.
3. **Auth, Middleware & Admin Authorization Gaps Fixed**
   - Removed stale `user?.app_metadata?.role === 'admin'` fallback during platform emergency/maintenance/login lockdown in `src/middleware.ts` and exempted `/api/health` + `/api/ready` so Render health probes succeed in maintenance mode.
   - Replaced `user.app_metadata?.role === 'admin'` in `EXPIRE_TRADE` (`src/app/api/trades/[tradeId]/actions/route.ts`) with full `verifyServerAdmin(req)` enforcement excluding `supportAdmin`/`supportReadOnly`.
   - Aligned `src/app/api/auth/2fa/verify/route.ts` to block `is_restricted`, `is_emergency_frozen`, and `is_minor_restricted` alongside ban/suspension/hold.
   - Fixed `src/app/api/auth/callback/route.ts` catch fallback to route to `/auth/2fa` when `req2FA` is true.
4. **Stored DOM/XSS Sink & 24 Raw Error Leaks Eliminated**
   - Removed dead `dangerouslySetInnerHTML={{ __html: qrCodeSvg }}` rendering branch in `src/app/settings/page.tsx` (now renders exclusively via `<QRCode />`).
   - Replaced raw internal `error.message` / `err.message` / `rpcError.message` JSON responses with sanitized client messages across 24 API routes and `adminnarayan/audit-logs/page.tsx`, regression-tested by `tests/postgrest-and-error-leak-hardening.test.mjs` (4/4 PASS).
5. **WCAG 2.1 AA Accessibility, Mobile 320px Overflow & Expanded App UI Repairs**
   - Fixed 16 `color-contrast` violations (`3.59:1`–`4.18:1` in dark mode) reported by `axe-core` on `/privacy` (`src/app/policy/page.tsx` and `src/components/layout/footer.tsx`).
   - Fixed root `.dark` `--primary` (`250 92% 75%`) & `--primary-foreground` (`240 10% 3.9%`) in `src/app/globals.css` (`6.68:1` contrast, resolving `/faq` `.text-primary` WCAG failure and dark-mode `.text-primary` contrast across pages).
   - Fixed 8 WCAG 2.1 AA failures (`button-name` & `color-contrast` on hero pill/emerald/rose buttons and icon controls) in `src/app/(dashboard)/buy/page.tsx` and `src/app/(dashboard)/sell/page.tsx` using localized `t(...)` `aria-label`s (`marketplacePage.filterOffers`, `uiText.refresh`, `marketplacePage.allCoins`, `marketplacePage.sort`) passing `bun run test:i18n`.
   - Fixed intermittent `325px` overflow on `/settings` at `320x640` (`src/app/settings/page.tsx`) via root overflow containment and flex `min-w-0 flex-1` wrapping. Verified **21/21 Playwright** (`e2e/full-app-ui-wcag-audit.spec.ts` **4/4** across `/contact`, `/merchants`, `/support`, `/faq`, `/adminnarayan/login`, 12+ customer pages, core axe-core WCAG, and Hindi/French/Spanish/Arabic RTL).
6. **Phase II Architecture, Database Migrations (`2026121610*`) & Custody/KYT/TRON Quorum Hardening**
   - Fixed `src/lib/services/withdrawalService.ts` (`NUMERIC` string or number `min_withdrawal` parsing) (`tests/withdrawal-asset-network-account-contract.test.mjs`, 5/5 PASS).
   - Excluded quarantined/inactive deposit address rows (`is_active === false` / `status === 'orphaned'`) in `src/lib/wallet/deposit-address-owner.ts` & `deposit-address-owner.server.ts` (`deposit-address-registry-reconciliation.test.ts`, 30/30 PASS; `wallet-address-owner-resolution.test.ts`, 9 checks PASS).
   - Prepared & PG17-rehearsed 4 forward-only migrations (`635` unique valid prefixes): `20261216100000` (`public.asset_networks` canonical 6-network table), `20261216101000` (`legacy_quarantined_deposit_addresses` + immutability trigger + `record_legacy_quarantined_deposit_event`), `20261216102000` + `src/lib/security/distributed-rate-limit.ts` (PG atomic multi-instance rate limiting), and `20261216103000` (hardens live `expire_p2p_trade` stale `raw_app_meta_data` trust; PG17 `rehearsal-escrow-dispute-adversarial.pg17.mjs` PASS).
   - Added fail-closed contracts for non-exportable custody signing (`src/lib/custody/non-exportable-signer.ts`), real HTTP KYT screening (`src/lib/compliance/onchain-kyt-screening.ts`), and independent two-provider TRON quorum verification (`src/lib/blockchain/tron.ts` `probeAndVerifyTronQuorum`) (`tests/custody-signer-kyt-tron-quorum.test.ts`, 4/4 PASS). Kept `nonExportableSigner=false` and `onchainScreening=false` until real vendor credentials/provisioning exist.

---

## Master Release Checklist (All 9 Customer-Funds Launch Gates)

| Gate | Requirement Summary | Verification State | Evidence Reference |
|---|---|---|---|
| **Gate 1: App & Auth** | Routes, auth/OAuth, 2FA, session controls, middleware fail-closed, critical/high vulns resolved | **PARTIAL / DEPLOYMENT BLOCKED** | Source fixes & tests pass (`typecheck`, `lint`, `playwright` 21/21, `postgrest-and-error-leak-hardening` 4/4). **Blocker:** Live Render still runs `445458fd` (`gh` & Render deploy creds absent on host); `auth_leaked_password_protection` WARN in Supabase; live Google/Discord OAuth unverified end-to-end against production |
| **Gate 2: DB & Financial Ledger** | 635 local / 338 prod migrations reconciled cleanly, RLS/RPC ACL verified, atomic ledger concurrency tested | **BLOCKED (PROD BACKUP & DISPOSABLE PARITY)** | Local PG17 rehearsals **10/10 PASS** (`rehearsal-financial-concurrency.pg17.mjs`, `rehearsal-escrow-dispute-adversarial.pg17.mjs`, `rehearsal-20261216-migrations.pg17.mjs`, `rehearsal-20261216-infra-migrations.pg17.mjs`, etc.). **Blocker:** 7 `20261216*` migrations (`09*` + `10*`, including `asset_networks`, orphan quarantine, distributed rate limit, & live `expire_p2p_trade` patch) held from prod apply without verified Pro/PITR or `pg_dump` backup (`tier_free`); `test:financial-integration` skipped (staging has 9 migrations); `exec-sql` v9 still deployed; `prevent_transfers=false` & `prevent_new_trades=false` in live DB |
| **Gate 3: Custody & Wallets** | Non-exportable signer, independent tx verification, address registry, key ceremony | **BLOCKED (EXTERNAL HSM/KMS VENDOR)** | `src/lib/custody/non-exportable-signer.ts`, `custody-vault.ts`, `deposit-address-owner*.ts` orphan filter, `20261216101000` quarantine trigger, & `wallet_cron_runs #4233` PASS. **Blocker:** `nonExportableSigner=false` (external HSM/KMS/MPC endpoint & key ceremony unprovisioned); `wallets=0`, `hot_wallet_config=0`, `user_deposit_addresses=0` |
| **Gate 4: Deposits** | All 6 networks tested end-to-end on testnet, chain IDs/contracts, finality/reorgs | **BLOCKED (KYT VENDOR & TESTNET E2E)** | `test:deposit-confirmation-safety` (22/22 PASS) + PG17 deposit atomic lease test + `probeAndVerifyTronQuorum` (`tron.ts`) PASS. **Blocker:** Cron 19 `active=false`; `onchainScreening=false`; distinct `TRON_SECONDARY_RPC_URL` endpoint unconfigured; zero funded testnet E2E tx runs across BTC/LTC/ETH/ERC20/BEP20/TRC20 |
| **Gate 5: Transfers & P2P** | Atomic internal transfer concurrency/idempotency, P2P escrow state machine, anti-abuse, unforgeable system messages | **CODE VERIFIED / PROD DRIFT** | PG17 `rehearsal-financial-concurrency.pg17.mjs` + `rehearsal-escrow-dispute-adversarial.pg17.mjs` + `rehearsal-p2p-safety-controls.pg17.mjs` (3-trade cap, 3-strike non-response, buyer cancels, 80% floor, ad spam, UTR/receipt hash) + `20261216090000` + `p2p-anti-spam-and-fraud-controls.test.ts` PASS; all 6 P2P docs authored (`WAYONES-P2P-*`). **Blocker:** `prevent_transfers=false` and `prevent_new_trades=false` in live DB while `origin/main` `445458fd` lacks local interlocks (`PRODUCTION_FUNDS_CAPABILITIES`) and `2026121709*` DDL |
| **Gate 6: Withdrawals & Sweeps** | Signer/2FA/limits/KYT, nonces/UTXO, durable signed payload, Cron 17/18 | **BLOCKED (SIGNER & KYT VENDOR)** | `test:production-hardening` (19/19) + `withdrawal-asset-network-account-contract` (5/5) + `custody-signer-kyt-tron-quorum` (4/4) PASS; `withdrawalService.ts` numeric `min_withdrawal` fixed. **Blocker:** `withdrawals_enabled=false`, `utxo_withdrawals_enabled=false`, Cron 17/18 `active=false`, `nonExportableSigner=false`, `onchainScreening=false` |
| **Gate 7: Risk & Compliance** | KYC/AML, KYT screening, India FIU-IND / PMLA / CERT-In / DPDP readiness | **BLOCKED (LEGAL & VENDOR)** | Fail-closed KYT adapter (`src/lib/compliance/onchain-kyt-screening.ts`) added & tested; AML copy truthful. **Blocker:** `onchainScreening=false`; Didit disabled; FIU-IND VDA registration, CERT-In 6h reporting/NTP/180-day log compliance, and DPDP legal counsel sign-off required externally |
| **Gate 8: Operational Readiness** | Monitoring/alerts, distributed rate limits, backups, Render capacity, UI verification | **BLOCKED (INFRASTRUCTURE & DEPLOY)** | `agentic-quality-gate-20261216-213704.md` **5/5 PASS**, **21/21 Playwright** across 10 viewports + `/contact`..`/settings` WCAG AA & Hindi/Fr/Es/Ar RTL PASS; `20261216102000` + `distributed-rate-limit.ts` PG17 PASS. **Blocker:** Render `wayones` Free plan (512 MiB, single instance, no Redis/WAF, no Render CLI/API deploy key locally); Supabase `tier_free` lacks PITR/snapshot restore drill; live commit mismatch (`445458fd` vs local) |
| **Gate 9: Didit Final Provider Setup** | Live app, published workflow, webhook secret, signed test delivery & PII minimisation | **BLOCKED (DEPLOY + FINAL ACTIVATION)** | Local webhook test-event + HMAC + `kyc_identity_fingerprints` minimisation (`tests/didit-webhook-runtime.test.ts` 9/9, PG17 `rehearsal-kyc-fingerprint-minimisation.pg17.mjs`, `test:didit`, `test:didit-webhook`) PASS. **Blocker:** Live Render `445458fd` still returns HTTP `410 KYC_PROVIDER_RETIRED`; `20261217100000` migration & `KYC_DOCUMENT_FINGERPRINT_SECRET` pending rollout; Didit app `fe1fdfcb-...` / stable workflow `5558747f-...` (`$0.65/session`) remain `WAYONES_DISABLE_DIDIT_KYC=true` with webhook disabled until post-deploy verification & billing/console completion |

---

## Remaining Unresolved Audit Work Before Any Live Customer Enablement
- Reconcile pre-existing worktree changes vs security release on `wayones/production-hardening-20261215`, inspect PR #112 (`gh` CLI unavailable on host), capture a verified Supabase snapshot/backup before applying `2026121609*` & `2026121610*` migrations, remove retired `exec-sql` v9, enable Auth leaked-password protection, and deploy the reviewed release commit to Render (`wayones`).
- Immediately set `system_settings` `prevent_transfers=true` and `prevent_new_trades=true` via authorized admin UI (`/adminnarayan/system-controls`) until `origin/main` `445458fd` is replaced on Render.
- Integrate an external non-exportable custody signer (`CUSTODY_SIGNER_*`), live KYT screening provider (`KYT_*`), and a distinct secondary TRON mainnet endpoint (`TRON_SECONDARY_RPC_URL`) before enabling `PRODUCTION_FUNDS_CAPABILITIES`.
- Upgrade Render plan/workers & Supabase capacity/backup verification prior to commercial traffic, then complete Didit Gate 9 last.
