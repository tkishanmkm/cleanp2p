# WAYONES — Application & Custody Threat Model

**Audit Date:** 2026-12-16  
**Standards Baseline:** OWASP ASVS 5.0 (May 2025), OWASP API Security Top 10 (2023), MITRE CWE Top 25, NIST SSDF (SP 800-218).

---

## 1. Architecture Trust Boundaries

1. **TB-1 Untrusted Browser & Network Perimeter → Next.js App Router & Middleware (`src/middleware.ts`)**
   - Public traffic terminates via Render HTTPS before reaching Next.js `middleware.ts`.
   - Protected user sessions authenticate via Supabase Auth JWT validated server-side via `supabase.auth.getUser()` (never raw cookies or client-supplied `userId` / `app_metadata` claims).
   - **Verified Gap:** Render Free tier (`512 MiB`, single instance) lacks a distributed WAF/Edge rate limiter; `src/lib/rate-limit` cannot rely on process-local memory under horizontal scaling.
2. **TB-2 Web Process (`authenticated` API Routes) → Priviledged Admin / `service_role` Boundary**
   - Financial mutations (`execute_internal_transfer`, `initiate_trade_with_escrow`, `set_user_block_atomic`) and B2 object proxy operations run strictly server-side behind auth, 2FA, and account-state gates.
   - **Remediated in Session:** Eliminated PostgREST `.or()` filter syntax injection (`src/lib/security/postgrest-filter.ts`), removed stale `app_metadata.role` bypass in `middleware.ts` & `trades/[tradeId]/actions`, removed DOM `dangerouslySetInnerHTML` in `settings/page.tsx`, and scrubbed 24 raw `err.message` leaks.
3. **TB-3 Next.js & Edge Functions → Supabase PostgreSQL 17 (`public.*`, `internal.*`, `vault.*`)**
   - Strict role isolation (`anon`, `authenticated`, `service_role`, `postgres`), `SET search_path = ''` / `pg_catalog`, `SECURITY DEFINER` owner `postgres` with explicit `auth.uid()` / `service_role` checks.
   - **Remediated in Session:** Fixed undeclared `v_is_elevated` runtime crash in `20261216090000` trade chat trigger, rehearsed `20261216090000`/`091000`/`092000` in PG17.
4. **TB-4 Workers & Signer Boundary → Custody Secrets & Public Blockchains**
   - Separate secrets per worker (`WITHDRAWAL_WORKER_SECRET`, isolated DB HMAC secret for confirmations), fenced database leases (`onchain_withdrawals.worker_id` + `lease_expires_at`), durable pre-broadcast tx serialization.
   - **Critical Unresolved Gap:** Vault-backed signing keys remain exportable to `service_role` (`nonExportableSigner=false`), blocking real customer funds until HSM/KMS/MPC is integrated.
5. **TB-5 External Vendors & Webhooks (Didit KYC, Alchemy Webhook, B2 Storage, RPC Providers)**
   - HMAC/Ed25519 signature verification with timestamp replay bounds; B2 objects encrypted via AES-256-GCM (`PAXONES_B2_PRIVATE_V1`).
   - **Unresolved Gap:** `onchainScreening=false` (no KYT/sanctions screening integration yet); Didit disabled pending owner funding & workflow publication.

---

## 2. Detailed Threat Scenarios & Mapping

| Threat ID | Adversary / Vector | CWE / OWASP Mapping | Affected Components | Mitigations & Verification Status |
|---|---|---|---|---|
| **TM-01** | Malicious user injects PostgREST `.or()` filter syntax via query/route parameters to bypass filters or enumerate records | CWE-943, API1:2023 BOLA | `wallet/history/withdrawals`, `wallet/history/transfers`, `p2p/orders/create`, `ad/actions`, `adminnarayan/audit-logs`, `adminnarayan/search` | **FIXED.** Strict regex allowlists & `sanitizePostgrestSearchTerm` verified by `tests/postgrest-and-error-leak-hardening.test.mjs`. |
| **TM-02** | Privileged impersonation using stale JWT `app_metadata.role` during lockdown or trade expiration | CWE-287, CWE-269, ASVS V4 | `src/middleware.ts`, `src/app/api/trades/[tradeId]/actions/route.ts` | **FIXED.** Removed `app_metadata.role === 'admin'` shortcuts; enforces `is_admin()` RPC & `verifyServerAdmin()`. |
| **TM-03** | Concurrent internal transfer / P2P escrow race causing negative balance or double spend | CWE-362, CWE-841 | `execute_internal_transfer`, `release_trade_escrow`, `wallet_assets` | **VERIFIED IN PG17.** `pg_advisory_xact_lock`, ordered `FOR UPDATE`, `CHECK (balance >= 0)` passed `rehearsal-financial-concurrency.pg17.mjs`. Live prod blocked until deployment + `system_settings.prevent_transfers=true` interim check. |
| **TM-04** | Trade chat spoofing (`is_moderator=true`, fake proxy path, off-platform phishing, post-close spam) | CWE-345, CWE-20, ASVS V5 | `trade_messages`, `guard_trade_messages_sender()`, `enforce_trade_chat_message_limit()` | **FIXED & REHEARSED.** Fixed `v_is_elevated` SQL bug in `20261216090000`; verified all 11 DB boundary checks in `rehearsal-20261216-migrations.pg17.mjs`. Pending prod migration application. |
| **TM-05** | Fake / replayed / wrong-chain / counterfeit-token deposit webhook or user tx hash credit | CWE-345, CWE-840, API8:2023 | `api/webhooks/alchemy`, `api/wallet/deposit`, `confirmationsWorker.ts` | **VERIFIED LOCALLY.** Registration never credits balance directly; requires confirmations/finality + token contract check. **Blocked** until testnet E2E + KYT screening. |
| **TM-06** | Prompt injection / untrusted AI / malicious dependency exfiltrating keys or altering custody logic | CWE-502, CWE-94, NIST SSDF | `src/`, AI tools, `.github/workflows/`, `AGENTS.md` | **MITIGATED BY POLICY & ISOLATION.** `nonExportableSigner=false` keeps custody keys exportable in Vault until KMS/HSM; dependency audit has 0 prod vulns; `Paxones.env` isolated. |
| **TM-07** | Restricted/frozen user bypasses 2FA verify endpoint or OAuth catch skips 2FA | CWE-284, CWE-636 | `api/auth/2fa/verify`, `api/auth/callback` | **FIXED.** Added `is_restricted`, `is_emergency_frozen`, `is_minor_restricted` checks & `req2FA` fallback redirect guard. |
| **TM-08** | Stored/reflected XSS in TOTP setup SVG or feedback/profile leaks via direct PostgREST reads | CWE-79, CWE-200 | `src/app/settings/page.tsx`, `public.feedbacks`, `public.feedback` | **FIXED.** Removed `dangerouslySetInnerHTML` SVG sink; `20261216092000` restricts direct `feedback*` table `SELECT` to involved users & revokes `anon`. |
| **TM-09** | Internal DB/SQL/B2 stack details leaked in 500 JSON responses aiding attacker recon | CWE-209, API8:2023 | 24 API routes & `adminnarayan/audit-logs/page.tsx` | **FIXED.** Sanitized responses with server-side logging; regression tested. |
| **TM-10** | Compromised `service_role` or Vault access extracts raw blockchain private keys/mnemonic | CWE-320, ASVS V6 | `src/lib/security/custody-vault.ts`, `supabase/vault` | **OPEN BLOCKER.** Requires architectural migration to HSM / KMS / MPC non-exportable signers (`nonExportableSigner=true`) before mainnet customer funds. |
