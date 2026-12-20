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


## New security release blocker — PostgreSQL MAINTAIN permissions

The live database grants MAINTAIN to anon and authenticated on ads, p2p_ads and transfers, and anon has table-level SELECT on transfers. A source-controlled forward-only remediation is prepared at 20261220171000_revoke_browser_maintain_financial_table_privileges.sql with exact preflight/postflight and a disposable PG17 rehearsal. It preserves public-active ad reads, authenticated participant transfer reads and service-role writes. Static contract 3/3 is green; the actual PG17 rehearsal must pass on hosted Linux before the migration is applied. Production remains unmodified at this checkpoint.


## Resolved: unintended PostgreSQL 17 MAINTAIN and anonymous transfer-read privileges

Production migration 20261220120556 / revoke_browser_maintain_financial_table_privileges has been applied after hosted PG17 verification. Independent postflight confirms browser-role MAINTAIN is removed from ads, p2p_ads and transfers, and anon transfer SELECT is removed. Public active-ad discovery, authenticated participant transfer reads, service_role financial reads/writes, and service_role MAINTAIN remain effective. Existing RLS policy definitions were verified unchanged. This targeted database privilege finding is **resolved**; the broader mainnet/commercial release remains blocked by the separate custody, KYT, KYC and operations gates.


## Custody signer direct-write exposure — interim candidate, still open

Live production currently allows service_role direct INSERT/UPDATE on the pre-RPC custody_signer_operations table. The table is empty and the signer is disabled; full RPC-only migration prerequisites (audit table, reservation/outcome/recovery routines and RESERVED state constraint) are absent. Candidate migration 20261220122213_revoke_direct_custody_signer_table_writes.sql safely targets the current terminal-only empty schema and retains service_role read access while removing direct mutation privileges. Static contracts pass 3/3; hosted PG17 proof is pending. **The migration is not yet applied.** Continue to keep the signer disabled and do not perform any signing/broadcast.


## Resolved: direct service_role writes to pre-RPC custody signer operations

Production migration 20261220122213 is applied and independently verified. service_role retains SELECT-only diagnostics on custody_signer_operations; INSERT/UPDATE/DELETE/TRUNCATE/REFERENCES/TRIGGER are revoked. The table remains empty, the status default and terminal-only constraint are unchanged, FORCE RLS remains enabled, and the existing service-only policy remains unchanged. The missing durable audit/reservation/outcome/recovery RPC schema has not been installed. This closes only the direct-table-write exposure; it does not make custody signing operational or commercially ready. Signer release remains disabled until the complete database-owned state machine, external HSM/KMS peers, mTLS identities, ceremony, address reconciliation and recovery process are installed and verified.


## Custody approvals — unindexed auth-user actor foreign keys (performance finding)

Supabase Performance Advisor reported that approver_user_id, initiator_user_id, and revoked_by_user_id foreign keys on public.custody_operation_approvals have no covering indexes. Candidate migration 20261220134929_index_custody_approval_actor_foreign_keys.sql creates one btree index per column under an exact-schema preflight. It is not yet applied. The existing RLS and ACL posture is unchanged.
