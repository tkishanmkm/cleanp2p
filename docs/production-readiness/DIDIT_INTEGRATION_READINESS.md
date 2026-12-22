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


---

## 4. Live Didit refresh — 2026-12-20 (read-only)

This addendum supersedes the earlier portal observations above where they conflict.

- The Gogoanim live application now has a published version 5 default KYC workflow, stable workflow ID `5558747f-8c69-4ade-8313-79de853de022`, fixed at **$0.65/session** (white-label disabled; within the $0.70 ceiling). The workflow includes OCR, liveness, face match, AML and IP analysis; AML, adverse media and ongoing monitoring are enabled. Automatic case creation on AML hit is disabled. Age assurance is enabled through document age verification. No sessions were recorded in the last 30 days.
- The published workflow is non-editable and `response_attributes=null`, which Didit defines as returning all feature data to the relying party/webhook. Data minimization remains incomplete. The connected Didit tool surface has no response-attributes setter; configure the approved minimal allow-list in the Didit Console before any live user session.
- The live app's website, initiate-login, terms, privacy and redirect allowlist fields remain blank. Identity, Transactions and Authentication products are enabled; Phone is disabled. A separate Sandbox application exists.
- Transactions product is enabled but the transaction-monitoring rule list is empty (0). The current KYC workflow must not be treated as configured transaction monitoring. The available workflow configuration confirms an AML node and adverse-media setting, but does not independently prove the exact PEP/sanctions list coverage; obtain provider evidence before claiming those checks are complete.
- The live v3 webhook destination remains disabled, subscribed to `status.updated` and `data.updated`, with zero deliveries. Its URL is `https://wayones.onrender.com/api/webhooks/didit`; do not enable it until the deployed endpoint is verified (prior production check returned 410), required migrations are applied, and the strong `DIDIT_WEBHOOK_SECRET` is configured.
- Balance is $10.00, with $10 monthly free credit remaining and no auto-refill/payment method. At $0.65, this covers at most 15 full sessions in the month; it is not unlimited free usage. No verification session or billable test was created.
- No compliance profile exists. The organization must complete Didit's compliance interview using accurate legal entity, jurisdiction, industry and KYC/KYB scope information; engineering must not invent those answers.

No Didit application, workflow, webhook, compliance-profile or billing settings were changed.

## Stage LXXX — live Didit account refresh (2026-12-20, read-only)

- Organization/application: Gogoanim; live application `fe1fdfcb-38fb-4e8b-8798-db32206225dc`; separate sandbox application `5d675ab7-e5b0-4023-bdf5-1ec27c98f399`. The live application has an API key set; its value was not retrieved.
- The live stable workflow is published under `5558747f-8c69-4ade-8313-79de853de022` (live version UUID `8b367c38-5d67-4839-9f54-b724bb45ec64`). It has a fixed USD 0.65/session price with white-label disabled. The workflow features OCR, liveness, face match, AML and IP analysis. AML, adverse media and ongoing monitoring are enabled; automatic case creation on AML hit is disabled.
- The published workflow is marked non-editable and has `response_attributes = null`. Didit defines null as returning all feature data to the relying party/webhook; minimisation is therefore not complete. A minimal returned-data allowlist must be configured in the Didit Console or through a supported new draft workflow before any real user session.
- The live application has no website, terms, privacy or redirect metadata. The compliance profile read returned `no_profile`; no legal entity, jurisdictions, industry or person/business scope has been submitted.
- The live v3 webhook points at `https://wayones.onrender.com/api/webhooks/didit`, subscribes to `status.updated` and `data.updated`, but is disabled and has zero deliveries. Do not enable it until the candidate endpoint is deployed and signed sandbox delivery is verified.
- The Transactions product is enabled, but the transaction-rule list contains zero rules. The published KYC/AML workflow is not a substitute for transaction monitoring. The exact PEP/sanctions data-source coverage is not independently verified; obtain provider evidence before representing it as complete.
- Balance snapshot: USD 10.00 monthly credit remaining, no auto-refill/payment method, zero live sessions in the last 30 days. At the configured USD 0.65 per session, this credit covers at most 15 full sessions. No live or sandbox verification session was created by this audit.
- No Didit application, workflow, webhook, compliance profile, billing, or notification setting was changed. Preserve KYC disabled until the owner completes accurate compliance onboarding, configures minimal returned data and app legal metadata, enables a signed webhook only after deployment, and verifies transaction-monitoring/PEP/sanctions coverage.