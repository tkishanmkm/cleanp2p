# WAYONES — Didit Final Provider Setup Handoff (Final Gate 9)

**Date:** 2026-12-16  
**Source & Precedence:** Reconciles `docs/production/22-didit-only-environment-setup-20261215.md` and `src/app/api/webhooks/didit/route.ts` with current test results.

> **SUPERSEDED — DO NOT FOLLOW THIS CHECKLIST FOR CURRENT PRODUCTION SETUP.** This 2026-12-16 handoff contains stale Didit application/workflow identifiers, pricing/balance observations, environment-variable names and callback assumptions. The current source of truth is [`DIDIT_GOGOANIM_OWNER_CONFIGURATION.md`](../production-readiness/DIDIT_GOGOANIM_OWNER_CONFIGURATION.md) for the account-specific owner steps and [`DIDIT_LTC_KYT_IMPLEMENTATION_2026-12-22.md`](../production-readiness/DIDIT_LTC_KYT_IMPLEMENTATION_2026-12-22.md) for Litecoin transaction screening gates. Do not copy identifiers or env names from this historical handoff. Keep Didit KYC disabled until the current guide's data-minimization, signed sandbox webhook, candidate deployment and DB prerequisites are verified. Keep LTC deposit credit blocked until live transaction screening and end-to-end credit-gate verification pass. The USD 0.70/session identity-verification ceiling does **not** include separately billed KYT lookups.

> **Historical note:** Per owner instruction and Gate 9, `WAYONES_DISABLE_DIDIT_KYC` MUST remain `'true'` until every external Didit Console configuration and live signed webhook verification test below succeeds.

---

## 1. Source-Level Verification Status (Completed Locally)

- `bun run test:didit` (**PASS**) — verifies Didit client/account/decision contracts and initiation fail-closed guards.
- `bun run test:didit-webhook` (**15/15 PASS**) — verifies:
  - Bounded request streaming before JSON parsing.
  - Raw-body HMAC verification (`V2 canonical` & `V1`) with strict timestamp freshness binding.
  - Session ownership lookup from stored session record (never trusting spoofed user IDs in webhook body).
  - Parameterized duplicate lookup (no PostgREST `.or()` injection from provider-supplied strings).
  - Strict UTC date-only age calculation and durable event leasing/idempotency.

---

## 2. Owner-Side Didit Console & Render Steps (Blocked Externally)

1. **Add Billing Credits:** Didit Console balance was recorded at `$0.00` — fund billing so KYC+AML API calls succeed.
2. **Publish Workflow:** Locate workflow `237880ce-...` in the target Didit application, finalize Individual (ID + Liveness + Face Match + AML) settings, and **Publish** the workflow (currently unpublished draft).
3. **Configure Callback & Webhook Endpoints in Didit Console:**
   - Webhook URL: `https://wayones.onrender.com/api/webhooks/didit` (exact deployed HTTPS domain).
   - Callback Redirect URL: `https://wayones.onrender.com/dashboard/kyc/callback`.
4. **Set Render Environment Variables (Names Only — Do NOT Log Values):**
   - `DIDIT_API_KEY`
   - `DIDIT_WEBHOOK_SECRET`
   - `DIDIT_APP_ID`
   - `DIDIT_WORKFLOW_ID`
   - `DIDIT_CALLBACK_URL`
   - Keep `WAYONES_DISABLE_DIDIT_KYC=true` during deploy until vars above are saved and active.
5. **Live Gate-9 Smoke Verification Before Opening KYC to Customers:**
   - Flip `WAYONES_DISABLE_DIDIT_KYC=false` only after Steps 1–4 are complete.
   - Initiate a single real owner-controlled KYC test session, verify webhook HTTP `200` delivery in Render & Supabase logs, and verify `profiles.kyc_status` and `kyc_tier` transition atomically before announcing KYC availability.
