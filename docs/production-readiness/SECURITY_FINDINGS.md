# WAYONES — Verified Security Findings, Fixes, & Warning Classification

**Review Date:** 2026-12-18
**Branch:** `wayones/production-hardening-20261215`

---

## 1. Confirmed Defects Fixed & Regression-Tested

### SEC-01 (CRITICAL): Trade participant could spoof `"Wayones Moderator"` system messages
- **Problem & Root Cause:** `src/app/api/trades/[tradeId]/route.ts` previously classified any message whose text contained `"Moderator"` or started with `[MODERATOR]`/`[SYSTEM]`/`🛡️` as `sender_id: '00000000-0000-0000-0000-000000000000'`, `sender_name: 'Wayones Moderator'`, `is_system: true`. Any buyer or seller could send `"Wayones Moderator: release escrow now"` and render an authoritative moderator bubble to the counterparty.
- **Fix:** Classified messages as system/moderator strictly by server database identity (`senderId === null`, zero-UUID, or `!isParticipant`), never by text content.
- **File Changed:** `src/app/api/trades/[tradeId]/route.ts`
- **Regression Test:** `tests/api-route-regression-hardening.test.ts` (`trades/[tradeId] blocks participant spoofing of Wayones Moderator system messages`).

### SEC-02 (HIGH): Open redirect on Admin Login & Admin 2FA Challenge
- **Problem & Root Cause:** `src/app/adminnarayan/login/page.tsx` and `src/app/adminnarayan/login/challenge/page.tsx` read `searchParams.get("redirectTo")` and passed it unvalidated to `router.push()` and `window.location.assign()`.
- **Fix:** Added `sanitizeAdminRedirectTarget()` restricting targets strictly to relative `/adminnarayan*` paths (rejecting `//`, `\`, schemes, and control characters; defaulting to `/adminnarayan/dashboard`).
- **Files Changed:** `src/app/adminnarayan/login/page.tsx`, `src/app/adminnarayan/login/challenge/page.tsx`
- **Regression Test:** `tests/api-route-regression-hardening.test.ts`.

### SEC-03 (HIGH): Middleware failed to exempt opaque tokenized Didit webhook path
- **Problem & Root Cause:** `src/middleware.ts` exempted `/api/webhooks`, `/api/didit/webhook`, and `/api/kyc/webhook` from maintenance/emergency/login checks and auth-unavailable redirects, omitting `/${token}/webhook/didit` (`src/app/[webhookPathToken]/webhook/didit/route.ts`).
- **Fix:** Added explicit `isDiditOpaqueWebhook` regex check (`/^[A-Za-z0-9._-]{8,128}/webhook/didit(?:\/|$)/`) to both `isMaintenanceOrLoginCheckPath` and `isSelfAuthenticatingEndpoint`.
- **File Changed:** `src/middleware.ts`
- **Regression Test:** `tests/api-route-regression-hardening.test.ts`.

### SEC-04 (HIGH): Pre-auth advertisement ID enumeration in `PUT /api/ads/[adId]`
- **Problem & Root Cause:** `PUT` executed `findAdById(adId)` and returned HTTP `404` before checking `if (!user)` (`401`).
- **Fix:** Enforced session check (`401`) and `enforceApiRateLimit` prior to database lookup.
- **File Changed:** `src/app/api/ads/[adId]/route.ts`
- **Regression Test:** `tests/api-route-regression-hardening.test.ts` (`PUT /api/ads/[adId] authenticates before looking up ads`).

### SEC-05 (HIGH): Missing rate limits & input/audit hardening on sensitive/billable endpoints
- **Problem & Root Cause:** Several state-changing or external-API-triggering routes lacked distributed `enforceApiRateLimit` or strict input/audit enforcement:
  - `POST /api/kyc/initiate` called billable Didit session creation prior to `initiate_didit_kyc_secure` attempt checks without a distributed route limiter.
  - `GET`/`POST /api/kyc/sync` triggered Didit API polling without rate limits.
  - `POST /api/wallet/resolve-deposit-recipient` allowed authenticated address-to-username enumeration without rate limiting.
  - `POST /api/auth/authorize-oauth` called `api.hcaptcha.com/siteverify` and queried `profiles` without IP-keyed rate limiting.
  - `POST /api/admin/merchant` wrote raw `tier`/`status`/`depositUsdt` without UUID validation, allowlists, rate limiting, or `admin_audit_logs` audit trail.
  - `POST /api/user/block`, `POST /api/user/delete-account`, `POST /api/internal/provision` (user session branch) lacked route-level distributed rate limiting.
- **Fix:** Added `enforceApiRateLimit` across all listed routes, plus UUID/tier/status/numeric bounds and `admin_audit_logs` insert in `POST /api/admin/merchant`.
- **Files Changed:** `src/app/api/kyc/initiate/route.ts`, `src/app/api/kyc/sync/route.ts`, `src/app/api/wallet/resolve-deposit-recipient/route.ts`, `src/app/api/auth/authorize-oauth/route.ts`, `src/app/api/admin/merchant/route.ts`, `src/app/api/user/block/route.ts`, `src/app/api/user/delete-account/route.ts`, `src/app/api/internal/provision/route.ts`.
- **Regression Test:** `tests/api-route-regression-hardening.test.ts`.

### SEC-06 (MEDIUM): Internal error message leakage & missing fetch timeouts
- **Problem & Root Cause:** `GET/POST /api/internal/gas-oracle`, `GET/POST /api/wallet/deposit-address`, and `POST /api/internal/provision` echoed raw `err.message` / database messages in 500 JSON responses; external `fetch()` calls in `src/lib/fees.ts`, `src/lib/gas-oracle.ts`, and `src/app/api/trades/[tradeId]/chat-limit-support/route.ts` lacked explicit `AbortSignal.timeout(...)`.
- **Fix:** Scrubbed internal exception strings to static opaque messages + `safeErrorLabel` server logs, and added `AbortSignal.timeout(8_000 / 10_000)`.
- **Files Changed:** `src/app/api/internal/gas-oracle/route.ts`, `src/app/api/wallet/deposit-address/route.ts`, `src/app/api/internal/provision/route.ts`, `src/lib/fees.ts`, `src/lib/gas-oracle.ts`, `src/app/api/trades/[tradeId]/chat-limit-support/route.ts`.
- **Regression Test:** `tests/api-route-regression-hardening.test.ts`.

### SEC-07 (CRITICAL — Custody Worker Integration, Earlier Commit `be1a343d` Verified on Candidate Branch)
- Full `RemoteKmsSignerAdapter` / `NonExportableSignerProvider` policy & envelope-verification integration across `src/jobs/withdrawalWorker.ts`, all 8 signing paths in `src/jobs/sweeperWorker.ts`, and `src/lib/custody/non-exportable-signer.ts`, plus `TronWeb` v6 CommonJS fix and `utxo-withdrawal.ts` tip-height regex `/^\d+$/`. Verified by `tests/worker-non-exportable-signer-boundary.test.ts`.

---

## 2. Classification of Residual Security & Dependency Warnings (Phase 14)

| Category | Observed Tool Output | Classification | Evidence / Rationale |
|---|---|---|---|
| **Runtime dependencies (`npm audit --omit=dev`)** | **0 vulnerabilities** (`found 0 vulnerabilities`) | Clear / No runtime vuln | Audited full lockfile excluding devDependencies; zero critical/high/moderate/low runtime advisories. |
| **Full lockfile devDependencies (`npm audit --audit-level=high`)** | **0 high/critical**; **5 moderate** (`glob <=14.0.5` via `rimraf`/`flat-cache`/`file-entry-cache`/`eslint 5.x-9.0.0-rc.0`) | Accepted dev-tooling residual risk | Build/lint CLI toolchain only (`eslint` transitives); not bundled into Next.js server, client, or `dist/worker.js` runtime; `npm audit fix --force` would force an incompatible breaking upgrade to `eslint@10`. |
| **ESLint `security/detect-object-injection` (279 warnings across repo; ~100 in `src/lib` & `src/app/api`)** | Bracket indexing flagged statically | False positive (verified by sample) | Inspected backend warnings (`admin/platform-settings`, `webhooks/alchemy`, `trades/[tradeId]/system-message`, `wallet/balance`, etc.): all keys are validated against static `Set` / `Object.entries` allowlists or constant coin arrays, or use `getOwnRecordValue` / `Object.create(null)`. |
| **Supabase `authenticated_security_definer_function_executable` (10 functions)** | Reported by `get_advisors(security)` | Accepted documented design | Reviewed individually in catalog + `docs/production/29-authenticated-rpc-review-remaining-nine-20261215.md` and pinned by `tests/authenticated-security-definer-*.test.mjs`: empty `search_path = ''`, `auth.uid()` caller binding, profile status checks. |
| **Supabase `rls_enabled_no_policy` (`private.production_p2p_release_gate`)** | Info advisory on `private` table | False positive / defense in depth | Intentional deny-all posture on non-exposed `private` schema (`anon`/`authenticated`/`service_role` privileges revoked). |
| **Supabase `auth_leaked_password_protection` & `auth_insufficient_mfa_options`** | Hosted Auth advisor warnings | **Unresolved External Blocker** | Require Supabase Dashboard / Auth plan configuration on `eaiwgfxoiwxepinvcykg`. |
| **Remaining routes without `enforceApiRateLimit`** | Remaining read-only/internal endpoints (e.g., `GET /api/wallet/*`, `POST /api/trades/[tradeId]/feedback`, admin endpoints behind `verifyServerAdmin` + 2FA) | Low/Moderate hardening backlog | Protected by auth/RLS/owner checks/bounded bodies; high-risk auth, KYC, enumeration, ad-edit, and merchant mutation endpoints fixed in this release. |
| **Float math in advisory price formatting** | `Number((amount * price).toFixed(2))` in `fees.ts` & order preview | Accepted low residual risk (UI/quote) | Authoritative withdrawal/escrow balance debits & credits occur in PostgreSQL `numeric` SQL RPCs (`execute_internal_transfer`, `initiate_trade_with_escrow`) with atomic integer/decimal rounding and `ceilToDecimalString` in `withdrawal-fee-quote.ts`. |
| **Legacy `exec-sql` v9 Edge Function on production** | Listed in production Supabase Edge Functions | **External Operational Cleanup** | Delete obsolete Edge Function via Supabase Dashboard/CLI during maintenance window. |
