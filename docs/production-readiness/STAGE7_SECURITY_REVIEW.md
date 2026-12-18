# WAYONES — Stage 7 Complete Application Security Review & Remediation

**Date:** 2026-12-18
**Gate Verdict:** `Gate H (Web Application Security): PASS` (Codebase verified; production live Render still serves earlier `main` `445458fd` until candidate deployment)
**Verified Candidate Code Commit:** `7cfead2f1f64c167edd2650cf3f928f9b8454251`

---

## 1. Stage 7 Confirmed Vulnerabilities Fixed (`7cfead2f`)

All Stage 7 security findings verified during full-repository review across `179` API routes, `9` Server Actions, `12` worker modules, client components, and middleware were fixed and covered in [stage7-app-security-and-worker-hardening.test.ts](file:///C:/Users/theki/wayones-release-audit-20261215/tests/stage7-app-security-and-worker-hardening.test.ts):

1. **CSRF on `SameSite=None` Authenticated Cookies (`HIGH`):**
   - *Finding:* [server.ts](file:///C:/Users/theki/wayones-release-audit-20261215/src/lib/supabase/server.ts) configures SSR Supabase auth cookies with `sameSite: "none"`, exposing cookie-authenticated mutating API endpoints to cross-origin form/`fetch` requests if unguarded.
   - *Fix:* Implemented [csrf.ts](file:///C:/Users/theki/wayones-release-audit-20261215/src/lib/security/csrf.ts) (`validateApiCsrfRequest`) invoked at the entry of [middleware.ts](file:///C:/Users/theki/wayones-release-audit-20261215/src/middleware.ts). Rejects cross-site/null-origin/`X-Forwarded-Host`-spoofed/headerless cookie mutations on `/api/*` (`403`) while allowing same-origin `Origin`/`Referer` + `Sec-Fetch-Site: same-origin`, safe HTTP methods, explicit Bearer/secret requests, and signed webhook/cron paths.
2. **Post-Login Open Redirect on `/auth/2fa` (`HIGH`):**
   - *Finding:* [2fa/page.tsx](file:///C:/Users/theki/wayones-release-audit-20261215/src/app/auth/2fa/page.tsx) forwarded raw `searchParams.get("next")` and `data.redirect` into `router.push` and `window.location.assign`.
   - *Fix:* Added [safe-redirect.ts](file:///C:/Users/theki/wayones-release-audit-20261215/src/lib/security/safe-redirect.ts) (`sanitizePostLoginRedirect`) enforcing relative single-leading-slash paths (`//`, `\`, protocols, userinfo, encoded slashes `/%2f`/`/%5c`, and control chars fall back to `/dashboard`).
3. **Privilege Bypass via Unverified `profile.role === 'moderator'` (`HIGH`):**
   - *Finding:* Non-participant access checks in [trades/[tradeId]/route.ts](file:///C:/Users/theki/wayones-release-audit-20261215/src/app/api/trades/[tradeId]/route.ts), [trade/media/route.ts](file:///C:/Users/theki/wayones-release-audit-20261215/src/app/api/trade/media/route.ts), and [files/[fileId]/route.ts](file:///C:/Users/theki/wayones-release-audit-20261215/src/app/api/trades/[tradeId]/files/[fileId]/route.ts) trusted raw `profile.role === 'moderator'` without verifying canonical admin (`verify_admin_login`) or active support-admin emergency session (`supportAdmin === true`).
   - *Fix:* Removed all raw `moderator` role grants; enforced `verify_admin_login` plus active verified `supportAdmin === true` session checks on `trade/media` and `files/[fileId]`; updated `tests/trade-media-admin-access-hardening.test.mjs`.
4. **PostgREST Runtime `.or()` Parameterization & Error Leaks (`HIGH`):**
   - *Finding:* `getMarketplaceAds` in [ad/actions.ts](file:///C:/Users/theki/wayones-release-audit-20261215/src/app/ad/actions.ts) interpolated `tradeType` into `.or(...)` relying only on compile-time TypeScript types and returned raw Supabase `error.message`/`details`/`hint` + catch `err?.message`; `POST /api/auth/provision-wallets` leaked `err.message` on `500` without rate limiting.
   - *Fix:* Added `normalizeMarketplaceTradeType` strict `BUY`/`SELL` runtime allowlist, scrubbed raw DB/exception details across `ad/actions.ts`, `provision-wallets`, `admin/search`, `admin/trades/[tradeId]`, `admin/users/[userId]`, and `adminnarayan/audit-logs/actions.ts`.
5. **SSRF Validation, SQL `LIKE` Wildcard Escaping & CSV Formula Injection (`MEDIUM`):**
   - *Finding:* `avatarUrl` in `/api/user/settings` and admin branding logos allowed HTTPS URLs pointing at loopback/RFC1918/link-local hosts; `.ilike()` filters across username/profile/recovery queries allowed `_` single-char and `%` wildcard spoofing; admin audit CSV export left `=`, `+`, `-`, `@`, tab/CR formulas unescaped.
   - *Fix:* Added `validatePublicHttpsUrl`, `escapePostgresLikePattern`, and `sanitizeCsvCell` in [safe-url.ts](file:///C:/Users/theki/wayones-release-audit-20261215/src/lib/security/safe-url.ts) across `user/settings`, `user/check-username`, `user/username`, `user/profile`, `users/[username]`, `auth/forgot-password`, `auth/complete-profile`, `admin/branding`, and `adminnarayan/audit-logs/actions.ts`; verified `ILIKE` escaping against real PostgreSQL 17.
6. **Upload Regex, Client Chat URL XSS, hCaptcha Hostname & Unbounded Queries / Rate Limits (`MEDIUM/LOW`):**
   - Fixed `/[\\r\\n\\0]/g` -> `/[\r\n\0]/g` in [upload/route.ts](file:///C:/Users/theki/wayones-release-audit-20261215/src/app/api/trades/[tradeId]/files/upload/route.ts); restricted `getMediaDisplayUrl` in [trade-chat.tsx](file:///C:/Users/theki/wayones-release-audit-20261215/src/components/trade/trade-chat.tsx) against `javascript:`/`data:image/svg+xml`; added `verifyData.hostname` verification in `admin/auth/verify-captcha` during production; added `.limit(500)` to `admin/search` & `admin/user-blocks`; added `enforceApiRateLimit` across 12 previously unthrottled routes (`provision-wallets`, `complete-profile`, `user/settings` GET & PATCH, `admin/branding`, `admin/search`, `admin/user-blocks`, `trades/[tradeId]/feedback`, `trade/feedback`, `admin/withdrawals/approve`, `admin/withdrawals/review`, `admin/trades/[tradeId]`, `admin/users/[userId]`).

---

## 2. Cumulative Baseline Security Posture (Stages 1–7)

Combined with earlier hardened stages on `wayones/production-hardening-20261215`:
- **Cryptography & Post-Quantum Off-Chain Readiness:** Versioned AES-256-GCM DEK envelopes with `*_PREVIOUS` zero-downtime key rotation (`envelope-encryption.ts`, `user-2fa-crypto.ts`, `admin-2fa-crypto.ts`, `private-b2-encryption.ts`, `b2.ts`) plus Node `24.20.0`/OpenSSL `3.5.7` off-chain hybrid `ML-KEM-768 + X25519` & FIPS 204/205 (`post-quantum.ts`). *(On-chain L1 `secp256k1` signatures remain governed by Bitcoin/EVM/TRON consensus and are NOT post-quantum.)*
- **Distributed Rate Limiting:** Trusted proxy provenance (`client-ip.ts`), dual account + IP budgets (`api-rate-limit.ts`), and atomic PostgreSQL GCRA (`20261218100000`).
- **Supabase MFA (`AAL2`) & RLS:** Enrollment/challenge API + `AS RESTRICTIVE` `aal2` RLS/RPC enforcement (`20261218120000`).
- **Open Residual Warnings (Explicitly Disclosed):**
  1. `auth_leaked_password_protection`: intentionally **disabled** in Supabase (`eaiwgfxoiwxepinvcykg`) per owner policy.
  2. `npm audit`: `0` vulnerabilities across `--omit=dev` runtime deps and `0` high/critical across all deps (`5` moderate dev/build-tree advisories reported during gate run).
  3. **Live Runtime Lag:** `https://wayones.onrender.com` currently serves pre-hardening `main` (`445458fd`); no external third-party penetration test has been run yet (`Gate L: NOT VERIFIED`).
