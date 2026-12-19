# WAYONES — API, Middleware, Worker & Webhook Authorization Audit

**Audit Date:** 2026-12-16  
**Scope:** Complete review of Next.js middleware, user/P2P/wallet/media/auth/admin route handlers, background worker endpoints, Cron routes, and webhooks under `src/middleware.ts` and `src/app/api/**`.

---

## 1. Middleware Boundary (`src/middleware.ts`)

- **Authentication & Fail-Closed Design:** Calls `supabase.auth.getUser()` against Supabase Auth rather than reading unsigned session cookies. Fails closed (`503` on `/api/*` or `/login?error=authentication_unavailable`) when Supabase config or network fails (`tests/middleware-auth-failure-closed.test.mjs` PASS).
- **Platform Lockdown Enforcement:** Uses invoker-safe RPC `get_public_platform_control_flags` (fails closed with `503 PLATFORM_CONTROL_STATE_UNAVAILABLE` if unavailable).
- **Fix Applied:** Removed `let isAdmin = user?.app_metadata?.role === 'admin'` fallback at line 294; lockdown exemption now unconditionally calls `await supabase.rpc('is_admin')`. Exempted `/api/health` and `/api/ready` so platform liveness checks do not fail during `maintenance_mode`.
- **Self-Authenticating Routes Bypass:** Only `/api/cron/`, `/api/webhooks/`, `/api/didit/webhook`, and `/api/kyc/webhook` bypass session auth in middleware (verified by `tests/auth-middleware-admin-boundary.test.ts` PASS). `/api/workers/*` routes additionally verify HMAC/shared secrets inside each handler.

---

## 2. Route-by-Route Authorization Audit Matrix

| Area | Representative Routes Inspected | Server-Side Authorization Control | Defects Found & Fixed / Open Notes |
|---|---|---|---|
| **Auth & 2FA** | `/api/auth/authorize-oauth`, `/api/auth/callback`, `/api/auth/2fa/{generate,verify,login-verify}`, `/api/auth/validate-registration` | OAuth origin allowlist + nonce CSP; HKDF-separated HMAC cookies (`PAXONES_2FA_HKDF_SALT_V1`); AES-256-GCM TOTP ciphertext (`USER_2FA_ENCRYPTION_KEY`); `checkUser2FARateLimit` | **Fixed:** Added `is_restricted`, `is_emergency_frozen`, `is_minor_restricted` to `2fa/verify` pre-check; fixed `req2FA` redirect on error in `auth/callback`; sanitized `err.message`. |
| **Wallet & Deposits** | `/api/wallet/{transfer,deposit,deposit-address,deposit-addresses,create-address,withdraw}`, `/api/wallets/{deposit-address,provision-address}`, `/api/wallet/history/{withdrawals,transfers,deposits}` | Ownership binding (`resolveDepositAddressOwner`); strict decimals; 2FA for withdrawal/transfer; fail-closed `isProductionFundsMovementReleased()` gates (`423`) | **Fixed:** Asset query regex validation (`/^[A-Za-z0-9_-]{1,24}$/`) against `.or()` injection in `withdrawals` & `transfers` history; sanitized errors across 7 wallet routes. |
| **P2P Marketplace & Trades** | `/api/p2p/{orders/create,ads,my-ads,trades}`, `/api/p2p/trade/{release,cancel}`, `/api/p2p/trades/[tradeId]/{release,cancel}`, `/api/trades/[tradeId]/{actions,dispute,feedback,messages,system-message}` | Participant ownership checks; server price/ad authority; atomic SQL RPCs; release interlocks (`423`); negative checks rejecting `admin` metadata on user release/cancel routes | **Fixed:** Removed `app_metadata?.role === 'admin'` grant in `EXPIRE_TRADE` (`trades/[tradeId]/actions/route.ts`) -> `verifyServerAdmin`; tightened `cleanAdId` regex (`orders/create`, `ad/actions.ts`); sanitized `rpcError`/`err.message`. |
| **Trade Media & B2** | `/api/trade/media`, `/api/upload/trade-media`, `/api/trades/[tradeId]/files/{upload,[fileId]}`, `/api/user/profile/avatar`, `/api/media/avatar/[userId]` | Magic-byte raster validation + `sharp` decode (`lib/b2.ts`), S3 endpoint validation (`*.backblazeb2.com` HTTPS only), AES-256-GCM B2 envelope (`B2_PRIVATE_DATA_ENCRYPTION_KEY`), signed URLs / private proxy | **Verified:** Moderator-only media isolation checked (`moderator-only-media-privacy.test.ts` PASS). **Fixed:** Sanitized error leaks in upload, download proxy, and avatar routes. |
| **Admin & Support** | `/api/admin/{dashboard/overview,merchant,platform-settings,platform-controls/bulk,user-blocks,disputes/resolve,reconciliation/*,security/2fa/*}`, `/adminnarayan/{audit-logs,search}` | `verifyServerAdmin()` checks `auth.getUser()`, `is_active_admin_identity`, separate `admin_2fa_enabled` + cookie, restricts `supportAdmin`/`supportReadOnly` from financial/block/settings mutations | **Fixed:** Escaped `.or()` search parameters in `adminnarayan/audit-logs` & `adminnarayan/search`; removed raw `{error.message}` UI/JSON leaks in 7 admin endpoints + audit page. |
| **Workers & Crons** | All 8 `/api/workers/*` routes + all 10 `/api/cron/*` routes | `verifyWorkerAuth` constant-time secret header comparison (no query-string secrets); `workers/confirmations` & `cron/confirmations` use DB HMAC `verify_deposit_confirmation_worker_signature`; `workers/sweeper` retired (`410`); `resolveWorkerFeatureFlags()` fail-closed | **Verified:** Scanned all 18 files via `rg --files-without-match`; every active route requires strict machine credentials and release-gate approval. |
| **Webhooks** | `/api/webhooks/alchemy`, `/api/webhooks/didit` | Raw-body HMAC-SHA256 verification; contract allowlisting; fail-closed registration only (no direct deposit balance credit); timestamp replay window on Didit | **Verified:** `tests/didit-webhook-security-contract.test.mjs` & `tests/didit-webhook-persistence-contract.test.mjs` (15/15 PASS). |


---

## 3. Phase III Rate-Limiting & Guard Hardening Additions
- Wired atomic PostgreSQL `enforceApiRateLimit` (`src/lib/security/api-rate-limit.ts` + `20261216102000_distributed_api_rate_limiting.sql`) across **29** critical routes (`tests/api-distributed-rate-limit-wiring.test.mjs` PASS), failing closed (`503`) in production if distributed DB state is unavailable.
- Removed caller-controlled `userRole === 'admin'` fallback in `src/lib/platform-guard.ts`, added account restriction/hold/freeze enforcement + `is_active_admin_identity` RPC check, and scrubbed raw `err.message` leak in `src/app/api/wallet/withdraw/route.ts`.