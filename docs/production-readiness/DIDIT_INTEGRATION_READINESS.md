# WAYONES — Didit KYC Integration Readiness Report (Phase 8)

**Sole KYC Provider:** Didit (no substitute KYC vendor)
**Status:** **CODE & SECURITY CONTRACTS VERIFIED / EXTERNALLY BLOCKED ON LIVE WORKFLOW, BILLING & APP IDENTITY**

---

## 1. Local Code & Database Contract Verification

- **Configuration Guard (`src/lib/didit-config.ts`):** Requires `DIDIT_API_KEY`, `DIDIT_APPLICATION_ID`, `DIDIT_WORKFLOW_ID`, `DIDIT_WEBHOOK_SECRET`, valid HTTPS `DIDIT_API_URL`, and `WAYONES_DISABLE_DIDIT_KYC !== 'true'` before any session can be initiated (`test:didit` 22/22 pass).
- **Session Initiation (`src/app/api/kyc/initiate/route.ts`):** Enforces distributed `enforceApiRateLimit`, binds session to authenticated user reference only (zero raw government ID upload), validates returned `verify.didit.me` HTTPS session URL, and persists session via atomic `initiate_didit_kyc_secure`.
- **Signed Webhook Handler (`src/app/api/webhooks/didit/route.ts`, `src/app/[webhookPathToken]/webhook/didit/route.ts`):**
  - Verifies raw UTF-8 body HMAC (`V2 canonical` & `V1`) with `DIDIT_WEBHOOK_SECRET` (plus optional separate `DIDIT_WEBHOOK_PREVIOUS_SECRET`), rejects stale timestamps, leases event records idempotently in `kyc_webhook_events`, computes strict UTC date-only age, hashes document numbers with keyed HMAC-SHA256 into `kyc_identity_fingerprints`, prevents delayed non-expiry events from downgrading approved users (`20261217100000`), and exempts tokenized webhook paths in `src/middleware.ts`. (`test:didit-webhook` 15/15 pass; `rehearsal-kyc-fingerprint-minimisation.pg17.mjs` pass).

---

## 2. Unverified / Incomplete External Prerequisites (`RB-07`)

1. **Application Identity (`Gogoanim` Anomaly):** Previous account audit observed the connected Didit workspace exposed an application named `Gogoanim` rather than a dedicated, branded WAYONES application with legal/website/redirect metadata populated. Confirm workspace ownership, rename/provision dedicated WAYONES app, and populate privacy/legal/callback metadata.
2. **Billing & Published Workflow:** Didit Console balance was observed at `$0.00` and the Individual KYC+AML workflow (`response_attributes` minimization also still unset) was an unpublished draft.
3. **Production Route Drift:** Live `https://wayones.onrender.com/api/webhooks/didit` currently returns HTTP `410 KYC_PROVIDER_RETIRED` (older `main` build `445458fd`) until the hardened branch is deployed alongside pending migration `20261217100000`.
4. **Live Webhook Delivery Smoke Test:** Keep `WAYONES_DISABLE_DIDIT_KYC=true` until Steps 1–3 complete, then execute one owner-controlled signed test delivery (`X-Didit-Test-Webhook: true` followed by one sandbox/live owner session) verifying `200` + atomic DB transition.

---

## 3. Stage 3 Didit Portal & Data-Minimization Addendum (2026-12-18)

- **Server-Side Ingestion Minimization Verified (`src/app/api/webhooks/didit/route.ts`):** Webhook persistence retains only `event`, `status`, `event_id`, bounded redacted `warnings`, `nodes_to_resubmit`, HMAC-SHA256 `document_fingerprint_hash`, KYC flags, `full_name`, UTC `date_of_birth`/`dob`, and `issuing_country`. Raw government ID numbers, addresses, and biometric media are discarded at ingestion and never written to `profiles` or `kyc_verifications`.
- **Required Console Minimal `response_attributes` Set:** Limit the published Didit workflow output to `decision.status`, `id_verifications.{status,first_name,last_name,full_name,date_of_birth,document_number,issuing_country}`, `liveness_checks.status`, `face_matches.status`, `aml_screenings.status`, `ip_analyses.status`, `decision.warnings`, and `nodes_to_resubmit`.
- **Confirmed Portal Gaps:** Dedicated WAYONES branding (replacing `Gogoanim`), website/terms/privacy URLs, redirect callback allowlist, formal compliance interview profile (legal entity, jurisdictions, industry, individual vs business verification scope — not invented by engineering), webhook destination enablement, and billing funding (`$10` monthly credit currently noted at `$0.65/session`) remain external owner-only tasks.
- **Stage 5 Owner Playbook:** See [DIDIT_GOGOANIM_OWNER_CONFIGURATION.md](file:///C:/Users/theki/wayones-release-audit-20261215/docs/production-readiness/DIDIT_GOGOANIM_OWNER_CONFIGURATION.md) for click-by-click `Gogoanim` Console actions, stable workflow ID pinning (`5558747f-8c69-4ade-8313-79de853de022` at `$0.65/session <= $0.70` cap with white-label disabled), verified minimal `response_attributes` allow-list, Sandbox signed webhook testing (`5d675ab7-e5b0-4023-bdf5-1ec27c98f399`), and blank compliance interview template. (Antigravity lacks a Didit MCP plugin, so live Didit account settings were not modified.)
