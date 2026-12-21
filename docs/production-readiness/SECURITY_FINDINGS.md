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

---

## 3. Stage 2 Security Hardening Addendum (2026-12-18)

### SEC-S2-01 (HIGH): Proxy Header Spoofing, Coupled Account+IP Keys, & Alias Quota Fragmentation Fixed
- **Root Causes Found:**
  1. `src/lib/security/api-rate-limit.ts` trusted leftmost `x-forwarded-for.split(',')[0]` and unconditional `x-real-ip` / `cf-connecting-ip`, allowing any attacker to forge arbitrary rate-limit IPs per request.
  2. `extractClientRateLimitIdentifier` combined `user:<uid>:ip:<ip>` into one key, letting rotating proxies reset authenticated user quotas and preventing shared IP protection across multiple Sybil accounts.
  3. Withdrawal aliases (`/api/wallet/withdraw`, `/api/withdraw`, `/api/withdrawals/request`) and P2P/ad/trade/upload/username/provisioning aliases used fragmented scope names, and `executeCanonicalWithdrawal` lacked an account-wide limiter inside the service after resolving `user.id`.
  4. `20261216102000_distributed_api_rate_limiting.sql` used a fixed window susceptible to 2x boundary bursts.
- **Fixes Applied:**
  - Created `src/lib/security/client-ip.ts` (`resolveVerifiedClientIp`, `normalizeValidatedIp`, `buildPseudonymizedIpHint`) verifying Cloudflare/Render headers (`CF-RAY` + `CF-Connecting-IP` under `RENDER=true`/opt-in) and walking `X-Forwarded-For` right-to-left past internal/trusted CIDR hops (`fail -> 'unverified'`). Wired into `api-rate-limit.ts`, `src/lib/telemetry.ts`, and `src/app/api/admin/metrics/route.ts`.
  - Updated `src/lib/security/api-rate-limit.ts` and `src/lib/security/distributed-rate-limit.ts` to enforce orthogonal `scope:account` (`user:<id>`) and `scope:ip` (`ip:<verified|unverified>`) buckets hashed via SHA-256 (or keyed HMAC when `RATE_LIMIT_BUCKET_PEPPER` is configured), plus `enforceAccountApiRateLimit` inside `src/lib/services/withdrawalService.ts`.
  - Unified aliases onto canonical scopes (`wallet:withdraw`, `p2p:ads_create`, `p2p:ad_mutate`, `p2p:trades_create`, `p2p:trade_actions`, `upload:trade_media`, `user:username_update`, `wallet:provision_address`) and kept read-only public status/price routes resilient on DB outage (`failClosedInProduction: false` on `market-prices` and `safety-status`).
  - Added `supabase/migrations/20261218100000_gcra_distributed_rate_limiting.sql` replacing fixed windows with row-locked PostgreSQL GCRA (`tat`) + `SKIP LOCKED` bounded opportunistic purge + `purge_expired_api_rate_limit_buckets(integer)`.
- **Regression Tests:** `tests/rate-limit-proxy-and-gcra-hardening.test.ts`, `tests/rehearsal-gcra-rate-limit.pg17.mjs`, `tests/api-distributed-rate-limit-wiring.test.mjs`.

### SEC-S2-02 (HIGH): Envelope Encryption, Zero-Downtime Key Rotation, & Runtime-Safe Post-Quantum Architecture
- **Fixes Applied:**
  - Created `src/lib/crypto/envelope-encryption.ts` providing per-record random 256-bit DEKs wrapped by HKDF-separated versioned KEKs (`v2:env:aes256gcm:<kid>:...` and binary `PAXONES_ENV_V2`), AAD context binding, key rotation (`rotateEnvelopeStringKey`), and a fail-closed `UnconfiguredExternalKmsEnvelopeProvider` boundary.
  - Hardened `src/lib/user-2fa-crypto.ts`, `src/lib/admin-2fa-crypto.ts`, `src/lib/private-b2-encryption.ts`, and `src/lib/b2.ts` to support `*_PREVIOUS` key-rotation rings on decryption without breaking legacy `v1` records, and replaced unreachable `return cleanStr` fallback in 2FA decryptors with strict fail-closed `return ''`.
  - Created `src/lib/crypto/post-quantum.ts` implementing Node `v24.20.0` / OpenSSL `3.5.7` verified:
    - Hybrid `HYBRID-MLKEM768-X25519-HKDF-SHA256-V1` (FIPS 203 ML-KEM-768 + X25519 ECDH with full transcript SHA-256 HKDF salt + AAD-bound AES-256-GCM).
    - NIST FIPS 204 `ml-dsa-65` and FIPS 205 `slh-dsa-sha2-128s` domain-separated off-chain attestation signatures (`wayones-pq-sig-v1`).
    - Explicit runtime probe refusing unsupported runtimes (Bun `1.4.4` lacks `crypto.encapsulate`/`decapsulate` and `slh-dsa-sha2-128s`), experimental financial-path guard (`isExperimentalLiveFinancialPqBlocked() === true`), and documented `secp256k1` L1 consensus limitation.
- **Regression Tests:** `tests/crypto-envelope-and-post-quantum.test.ts` (including malformed/tampered KEM ciphertext & AAD tests).

### SEC-S2-03 (HIGH): AI-Assisted Credential Takeover & Filter-Safety Hardening
- **Fixes Applied & Verified:**
  - Enforced unified post-auth account-wide rate limiting (`wallet:withdraw:account`) inside `src/lib/services/withdrawalService.ts` before profile/2FA/KYT checks.
  - Fixed non-UUID `.or(id.eq....)` interpolation on legacy `ads` lookup inside `src/app/api/trades/[tradeId]/actions/route.ts`.
  - Added adversarial synthetic test matrix (`tests/ai-assisted-attack-resistance.test.ts`) proving stolen valid credentials, rotating-IP bursts, banned/frozen profiles, malformed amounts, and forged webhooks fail closed across gates.

---

## 4. Stage 5 Security Hardening Addendum (2026-12-18)

### SEC-S5-01 (HIGH): Official Supabase Auth TOTP MFA (`aal2`) UI, API, Server, & RLS Enforcement
- **Gap Addressed:** Existing 2FA relied solely on custom `profiles` TOTP columns/cookies without official Supabase Auth MFA `aal2` assurance enforcement at the Auth/RLS boundary or self-service enrollment UI.
- **Fixes Applied:**
  - Created `src/lib/security/supabase-mfa.ts` (`enforceSupabaseMfaAal2`, `getSupabaseMfaStatus`, `decodeJwtAssuranceLevel`, `sanitizeTotpFactorList`), `/api/auth/mfa/route.ts` (`GET`/`POST` enroll/challenge/verify/unenroll with AAL2 requirement on factor removal and zero secret logging/DB persistence), and `src/components/auth/supabase-mfa-manager.tsx` wired into `/settings`, `/adminnarayan/security`, and `/auth/2fa`.
  - Wired `enforceSupabaseMfaAal2` server-side across `verifyServerAdmin` (covering `/api/admin/**` including `/api/admin/withdrawals/approve` and `/api/admin/disputes/resolve`), `withdrawalService.ts`, `/api/wallet/transfer`, `/api/p2p/trade/release`, `/api/p2p/trades/[tradeId]/release`, `/api/trades/[tradeId]/actions` (`RELEASE_ESCROW`), `/api/auth/2fa/disable`, and `/api/admin/security/2fa/disable`.
  - Added `supabase/migrations/20261218120000_supabase_mfa_aal2_rls_and_rpc_guards.sql` (`AS RESTRICTIVE` `aal2` mutation RLS policies on `withdrawal_requests`, `internal_transfers`, `trades` plus `user_has_verified_supabase_totp` and `assert_current_session_aal2` RPCs).
- **Regression Tests:** `tests/supabase-totp-mfa-aal2.test.ts` + `tests/rehearsal-supabase-mfa-aal2.pg17.mjs` (caught and fixed a `SECURITY DEFINER` `current_user = 'postgres'` cross-user check bug during PG17 testing).
- **Accepted Auth Warning Policy:** Per explicit WAYONES owner directive, Supabase Auth **Leaked Password Protection** remains **disabled** and is accurately recorded as an accepted Security Advisor warning rather than masked or overstated.

### SEC-S5-02 (CRITICAL CUSTODY): Local Threshold MPC Proof-of-Concept & PublicAML Contract Hardening
- Added local decentralized `secp256k1` Feldman VSS + Paillier MtA threshold MPC proof-of-concept (`src/lib/custody/threshold-mpc-poc.ts`, `tests/custody-threshold-mpc-poc.test.ts`) with strict production hard-block (`NON-EXPORTABLE SIGNER NOT PRODUCTION ATTESTED`).
- Hardened `src/lib/compliance/onchain-kyt-screening.ts` against live `intelapi.publicaml.org/openapi.json` (`not_found`, `txs_truncated`/`partial`/`degraded`, partial UTXO sender checks, `429 Retry-After`, single-flight + bounded TTL cache).


## Current Security Recheck Addendum — 2026-12-21

### SEC-S7-04 (HIGH DEFENSE-IN-DEPTH): Breached-password screening on application credential mutations
- Added `src/lib/security/password-breach.ts` using the free Have I Been Pwned Pwned Passwords range endpoint. The server sends only the first five SHA-1 hexadecimal characters, requests Add-Padding, ignores zero-count padding entries, and reads the response with a 256 KB streaming cap. Raw passwords/full hashes are not sent to HIBP or logged.
- Wired the check into email/password signup, shared signup helpers, recovery reset, and account password-change forms. Recovery repeats the check server-side after identity/security-answer validation and before writing the security hold or changing Auth credentials.
- The endpoint is bounded, rate-limited, same-origin, no-store and fail-closed on provider errors. Regression suite: `tests/password-breach-screening.test.ts` 7/7 PASS.
- **Important limitation:** this is app-level mitigation and does not replace Supabase hosted Auth leaked-password protection. Direct Auth API calls can bypass app checks; the hosted advisor remains unresolved on the current Free project.

### SEC-S7-05 (HIGH FAIL-CLOSED): Deprecated PublicAML transaction endpoint cannot silently approve
- Updated `publicaml-evidence-aggregator.ts` so the known-deprecated `/v1/tx-enrich` contract triggers strict review even when a particular HTTP response omits `Deprecation: true`.
- Production cannot use the test-only strict-gate opt-out. A supported non-deprecated complete transaction verdict is still required for commercial release.
- Adversarial regression simulating a missing deprecation header passes in the KYT suite.

### SEC-S7-06 (PERFORMANCE): KYC service-only RLS initplan rewrite
- Commit `d100d23b` and migration `20261220181450_optimize_kyc_service_only_rls_initplans.sql` applied to production.
- The two KYC policies remain restricted to `service_role` with the same `ALL` and `SELECT` commands respectively; anon/authenticated grants remain denied.
- The two corresponding Supabase `auth_rls_initplan` performance findings have cleared.

### Current hosted security-advisor snapshot
- Critical security findings: **0**.
- Auth warnings remain: insufficient supported MFA options and hosted leaked-password protection disabled.
- 17 authenticated-callable `SECURITY DEFINER` warnings remain. Current catalogue review found no anon EXECUTE grants; all 17 have `search_path = ''` and the intended actor-bound or active-admin/AAL2 checks. Preserve required RPCs unless a specific bypass is proved.
- Performance advisor now reports 144 INFO unused-index findings only; do not drop indexes solely from usage counters, especially financial/custody/rate-limit indexes.
- All public tables have RLS enabled. Supabase Storage `objects` RLS is enabled; `trade-attachments` is private with no object policies (default deny for browser roles). No broad policy was created.

### Verification snapshot
- Candidate HEAD: `aca559d0d0fe0c5dad1d3b8e6b94c7e76b1f6fb3`.
- Production-hardening suite: exit 0; password screening 7/7; OAuth recovery + distributed rate limit 8/8; typecheck, worker build and Next.js 31/31 page build PASS.
- `npm audit --omit=dev --audit-level=high`: 0 vulnerabilities.
- Local migration preflight: 647 files / 647 unique version prefixes; hosted Supabase migration ledger currently reports 397 entries. Version-by-version reconciliation remains outstanding.
- 17/17 PostgreSQL 17 disposable rehearsals skipped in the latest full suite because the current Windows process is elevated; hosted financial integration also skipped because no disposable Supabase project/mutation opt-in exists. These are not passes.

**Release posture remains NOT APPROVED for commercial customer funds.** Production remains on old Render `main` SHA `445458fd`; signer and on-chain screening capability constants remain false; kill switch and financial controls remain locked. See [PRODUCTION-RECHECK-2026-12-21.md](PRODUCTION-RECHECK-2026-12-21.md) for the full current release matrix.


### SEC-S7-07 (HIGH): Pre-authentication Didit webhook JSON recursion denial-of-service — FIXED

- **Root cause:** The Didit webhook accepted a body up to 2 MiB and recursively normalised/canonicalised parsed JSON to calculate the V2 HMAC before authenticating the signature. The request-byte cap alone did not bound nesting depth or node count. An unauthenticated sender could provide deeply nested or extremely wide JSON and force recursive work before HMAC rejection.
- **Fix:** Added an iterative, non-recursive JSON complexity walk immediately after parsing and before any recursive HMAC canonicalisation:
  - Maximum nesting depth: 64.
  - Maximum total JSON values/nodes: 50,000.
  - Complexity violation returns HTTP 400 before signature canonicalisation or database access.
  - Existing 2 MiB streamed request-body cap remains in force.
- **Regression coverage:** `tests/didit-webhook-runtime.test.ts` now constructs a 70-level nested payload and a 50,001-node payload, verifies HTTP 400, and asserts no database calls. `tests/didit-webhook-security-contract.test.mjs` asserts the complexity guard precedes recursive canonicalisation.
- **Data-minimisation coverage:** Runtime tests now also assert that the atomic KYC decision/vendor metadata excludes raw OCR, address, selfie and liveness-video values, and that `data.updated` events cannot persist provider attributes.
- **Release gate integration:** `test:didit-webhook` now runs both TypeScript runtime tests and all Didit webhook contract/persistence tests; `test:production-hardening` invokes `test:didit-webhook`, so the runtime regression is included in the standard hardening gate.

Verification on candidate after fix: Didit runtime **10/10 PASS**, security contract **16/16 PASS**, legacy event/HMAC contracts pass; `test:production-hardening` exit 0; TypeScript exit 0; worker build exit 0; Next.js 15.5.31 build exit 0, 31/31 static pages; production dependency audit 0 vulnerabilities; migration preflight 647/647 unique prefixes; diff check clean.

The live Didit provider-side `response_attributes` remains null and its workflow is non-editable through the connected management capability. The app-side webhook drops `data.updated` and stores only a bounded decision summary, allowlisted profile fields and keyed document fingerprint, but this does not replace provider-side data minimisation. The live Didit webhook destination remains disabled with zero deliveries. This privacy gate is still open.


### SEC-S7-08 (HIGH — Information disclosure): Deposit webhooks exposed internal RPC records and exception details — FIXED

- **Affected ingress paths:** Alchemy, generic EVM deposit, BlockCypher BTC and Litecoin.
- **Root cause:** After the server-role `register_pending_deposit` RPC succeeded, all four webhook responses included `parseDepositRpcResult(...).raw`, exposing the full internal RPC record to the external webhook sender. Some responses also forwarded database-provided `code`/`message` values. Alchemy and Litecoin top-level catch blocks logged raw exception objects/messages.
- **Fix:** All four handlers now return only the minimal registration outcome (pending/already processed), transaction reference/output index where already part of the public provider contract, and static rejection text. The full RPC object and RPC message/code are not returned. Alchemy and Litecoin catch logs use `safeErrorLabel` and do not log exception contents. No financial state transitions, chain verification, confirmation thresholds, or release flags were changed.
- **Regression coverage:** `tests/deposit-webhook-identity-validation.test.ts` now checks all four provider routes for raw RPC response leakage and unsafe error forwarding. The test is wired into `test:production-hardening`.
- **Focused result:** 6/6 deposit webhook identity/disclosure assertions passed.

This is an application data-minimisation fix; it does not change pending registration semantics or the fact that the deposit-confirmation worker must independently verify chain state and KYT before any ledger credit.


### SEC-S7-09 (HIGH — Information disclosure): Cross-chain deposit webhooks exposed full internal RPC records — FIXED

- **Affected handlers:** `/api/webhooks/alchemy`, `/api/webhooks/deposit`, `/api/webhooks/blockcypher`, and `/api/webhooks/litecoin`.
- Removed the full `parseDepositRpcResult(...).raw` response from every webhook result. Provider replies now expose only the pending/already-processed outcome and existing public transaction references.
- Replaced internal RPC error code/message forwarding with fixed public rejection messages.
- Alchemy and Litecoin outer exception handlers now log only `safeErrorLabel`, not raw error objects or message strings.
- No change to HMAC/provider authentication, destination/token allowlists, independent on-chain verification, pending registration, confirmation worker, KYT, ledger credit or funds release gates.
- Regression coverage: expanded `tests/deposit-webhook-identity-validation.test.ts` and wired it into `test:production-hardening`. **6/6 PASS**.

Final verification on the working candidate: `test:production-hardening` exit 0; typecheck exit 0; worker build exit 0 (641.3 KB); production dependency audit 0 vulnerabilities; migration preflight 647/647 unique version prefixes; diff check pass; Next.js 15.5.31 production build exit 0, 31/31 static pages generated.


### SEC-S7-10 (HIGH — Database information disclosure): Privileged platform, escrow and bulk-admin failures exposed internal errors — FIXED

- **Platform controls:** `platform-guard.ts` and `platform-settings.ts` now log only `safeErrorLabel` for control reads/admin checks and active-trade lookup failures. A platform-control database outage clears cache and throws a static `Platform controls unavailable` exception; all financial guards remain fail-closed.
- **Escrow service:** `escrowService.ts` no longer logs raw PostgREST errors or forwards `error.message`/`data.message` from `initiate_trade_with_escrow` to trade callers. It logs a safe label and returns a static failure.
- **Bulk administrator operations:** ad pause/resume/delete and bulk ban/unban/restrict/unrestrict return stable non-sensitive errors on RPC failure, not database-provided error strings. Exception logs use `safeErrorLabel`. The audited unblock path also uses a safe exception label.
- **Chain fee estimation:** EVM fee-estimation and multi-network gas-oracle handlers now log safe error labels, not raw provider exceptions.
- **Regression:** added `tests/privileged-error-redaction-contract.test.mjs` and wired it into `test:production-hardening`. New contract **4/4 PASS**. Existing platform fail-closed and escrow identity boundary tests **9/9 PASS**.
- **Integrated verification:** `bun run test:production-hardening` exit 0; `bun run typecheck` exit 0; worker build 641.3 KB; production dependency audit 0 vulnerabilities; migration preflight 647/647; diff check clean; Next.js 15.5.31 build exit 0, 31/31 static pages.

No privileged operation semantics or production database/financial control state were changed by this hardening.


### SEC-S7-11 (HIGH — Financial RPC information disclosure): Internal transfer and trade-action routes forwarded RPC error text — FIXED

- **Internal wallet transfer:** `/api/wallet/transfer` previously returned the `error` string and raw `code` from the service-only `execute_internal_transfer` RPC. It also logged raw PostgREST/fee/notification exception objects. It now uses a strict, frozen allowlist of reviewed transfer-domain codes with static client messages; unknown codes map to `TRANSFER_REJECTED`. PostgREST errors use a fixed `TRANSFER_RPC_ERROR` response and `safeErrorLabel` in logs. Fee, notification and outer exceptions are also logged through safe labels.
- **P2P trade actions:** `/api/trades/[tradeId]/actions` no longer logs raw messages from `mark_p2p_trade_paid` or `expire_p2p_trade`, no longer forwards database-provided `rpcData.message` success text for escrow release/cancel/expiry, and sanitises system-message, notification and outer exception logs. Legacy expiry remains unreachable behind its existing 503 accounting-verification guard.
- **Regression tests:** `tests/financial-rpc-error-redaction-contract.test.mjs` asserts allowlisted transfer results and the absence of raw RPC errors/messages in wallet and P2P paths (2/2 PASS). Updated `tests/internal-transfer-participant-eligibility.test.mjs` to assert the new allowlist contract. Focused isolated transfer/escrow tests: **25/25 PASS**.
- **Full gate:** `bun run test:production-hardening` exit 0, including the new contract; `bun run typecheck` exit 0; `bun run build:worker` 641.3 KB; `npm audit --omit=dev --audit-level=high` 0 vulnerabilities; migration preflight 647/647; `git diff --check` pass; Next.js 15.5.31 production build exit 0, 31/31 static pages.

The separate hosted financial integration flow remains unverified because no dedicated disposable Supabase test project and test-only mutation credentials are configured. Its safety helper blocked execution before any database operation. No production customer balances, transfers, escrow or ledger data were used.

### SEC-S7-12 (HIGH — Financial internal API and recovery-state disclosure): Wallet deposit and sweeper errors exposed privileged data — FIXED

- **Authenticated deposit registration:** /api/wallet/deposit no longer returns the raw register_pending_deposit service-role row. It returns only a no-store receipt with success, pending/already-processed status, the parser's explicit credited flag, and replay indicator. Rejections use a fixed public error/code; catch logs only safeErrorLabel.
- **Wallet reads:** transfer/withdrawal history, canonical wallet balance, and deposit-address retrieval no longer log raw PostgREST/provider exception objects or message strings. Static API responses and the canonical wallet_assets balance source remain unchanged.
- **Sweeper recovery persistence:** gas-funding, TRON delegation, broadcast, receipt, UTXO reservation, recovery/finality/conflict-proof, and sweep-result error fields now use bounded context plus safe labels. Raw provider/database exception messages are not written to durable recovery columns or returned in worker result objects.
- **Safe custody diagnostics preserved:** the sweeper helper retains only strict machine-readable custody/envelope codes (e.g. CUSTODY_SIGNER_NOT_PROVISIONED, CUSTODY_SIGNER_ENVELOPE_REJECTED: ENVELOPE_UTXO_OUTPUT_OR_CHANGE_MISMATCH). Free-form provider messages, URLs, addresses and secret-bearing text are discarded. The production custody boundary adversarial tests passed 5/5.
- **Regression tests:** wallet/privileged/sweeper error redaction contracts 14/14 PASS; deposit ingress/authenticated API contract 7/7 PASS; worker signer boundary 5/5 PASS. All new contracts are wired into test:production-hardening.
- **Final candidate verification:** bun run test:production-hardening exit 0; TypeScript exit 0; worker bundle 643.0 KB; production dependency audit 0 vulnerabilities; migration preflight 647/647; git diff --check pass; Next.js 15.5.31 build exit 0, 31/31 static pages.

Hosted financial integration remains unverified without an isolated disposable Supabase project and explicit test-only mutation credentials. No production customer data or balances were used.


### SEC-S7-13 (MEDIUM — Privileged admin diagnostics): Admin user-detail and action handlers logged raw exceptions — FIXED

- GET and POST /api/admin/users/[userId] previously logged the full thrown exception object in their outer catch blocks.
- Both handlers now log only safeErrorLabel(err) and continue returning a static HTTP 500 response.
- The adjacent admin balance-adjustment route was reviewed: it returns only the explicit AdminBalanceAdjustmentError domain class; the adjustment service masks PostgREST failures with fixed messages/codes, so no further change to that typed response was necessary.
- Added tests/admin-user-error-redaction-contract.test.mjs (2/2 PASS) and wired it into test:production-hardening.
- Full integrated verification: production-hardening exit 0; typecheck exit 0; worker build 643.0 KB; production dependency audit 0 vulnerabilities; migration prefix preflight 647/647; diff check pass; Next.js 15.5.31 build exit 0, 31/31 static pages.


### SEC-S7-14 (MEDIUM — Authentication diagnostics): 2FA/recovery handlers and wallet reserve reconciliation logged raw exceptions — FIXED

- Replaced raw catch logging with `safeErrorLabel` in admin 2FA challenge, admin 2FA enrollment, admin 2FA recovery, admin 2FA enable verification, user login 2FA verification, user 2FA verification, and registration identity validation.
- Authentication, recovery, TOTP, signed-cookie, account lockout and persistent rate-limit logic were not changed; client errors remain static.
- TRON/EVM hot-wallet reserve reconciliation results no longer expose provider exception messages; returned error fields use a safe label.
- Added `tests/auth-error-redaction-contract.test.mjs` (2/2 PASS) and wired it into `test:production-hardening`.
- Focused verification: auth hardening PASS; 2FA session signing PASS; administrator persistent 2FA rate-limit/MFA tests 9/9; OAuth/password recovery hardening 7/7.
- Integrated verification on current candidate: `bun run test:production-hardening` exit 0; TypeScript exit 0; worker bundle 643.0 KB; production dependency audit zero vulnerabilities; migration preflight 647/647; `git diff --check` pass; Next.js 15.5.31 build exit 0, 31/31 static pages.


### SEC-S7-15 (HIGH — Authentication open redirect and OAuth callback data disclosure): FIXED

- **2FA continuation redirect:** The login-verify route now delegates to `safeInternalRedirectTarget`. It accepts only a same-origin internal path, rejects external/protocol-relative targets, backslashes, control characters, malformed escapes, encoded/double-encoded slash or backslash separators (including interior path separators), and login/auth loop destinations. It returns path/query/hash only and falls back to `/dashboard`.
- **OAuth callback origin:** Client callback redirects now use the configured canonical application origin, not `request.url`/untrusted host origin. Non-HTTPS configured URLs are rejected outside localhost development.
- **Provider error injection:** OAuth `error_description` is no longer reflected into reset/login redirect query strings or logs. Only fixed public error codes are used; validated short provider error codes are logged as safe identifiers.
- **Callback exception minimisation:** Provider profile/session errors and wallet-provisioning errors/codes are reduced to safe labels or strict machine-readable codes; raw provider error bodies and exception objects are not logged.
- **Regression coverage:** `tests/safe-internal-redirect.test.ts` (4/4) and `tests/auth-callback-redirect.test.mjs` (3/3) are included in `test:production-hardening`.
- **Final verification on current source:** Full production-hardening exit 0; typecheck exit 0; worker bundle 643.0 KB; production dependency audit 0 vulnerabilities; migration prefix preflight 647/647; `git diff --check` clean; Next.js 15.5.31 production build exit 0, 31/31 static pages generated.

No production redirect config, OAuth provider, secrets, customer sessions, or deployment were changed.
