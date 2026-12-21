# WAYONES — Didit KYC Integration Readiness Report (Phase 8)

> **Live recheck — 2026-12-21.** This addendum supersedes the older provider-state observations below. Source code and the additive Supabase KYC-session reservation migration are now implemented and the migration is live. The account-side requirements and the owner-supplied credential checks in this report remain open; no customer or sandbox session was created during this verification.

## 0. Current verified state (2026-12-21)

### Provider application and workflow
- Organisation: `Gogoanim`; live application `fe1fdfcb-38fb-4e8b-8798-db32206225dc`; data region EU; application mode `live`. The application name and legal identity have not been changed because verified legal details are not available in this project.
- Stable workflow ID: `5558747f-8c69-4ade-8313-79de853de022`; current published version `8b367c38-5d67-4839-9f54-b724bb45ec64`. It is published and includes OCR, Liveness, Face Match, AML, IP Analysis, AML ongoing monitoring and adverse-media screening.
- Published total price is **USD 0.65 per session**, under the user-approved USD 0.70 ceiling. White-label is off. Didit showed USD 10.00 monthly credit remaining (December grant, expiry 2027-01-01) and auto-refill off. No session was created or billed in this recheck.
- `response_attributes` currently returns `null`. Didit's graph metadata confirms this means **all fields for every feature** are returned to the relying party, including document data and liveness selfie/video media. This is not an acceptable privacy setting for production. The current webhook needs only identity fields (`first_name`, `last_name`, `full_name`, `date_of_birth`, `document_number`, `issuing_country`) plus each feature's status. Recommended provider allow-list: `id_verifications` = those six identity fields; `liveness_checks`, `face_matches`, `aml_screenings`, and `ip_analyses` = empty arrays (status/warnings/node identifiers only). The connected Didit tools do not expose a setter for `response_attributes`; configure and verify this in the Didit workflow Returned Data editor before enabling sessions.
- Application website, Terms, Privacy and redirect metadata are blank. The compliance profile is `no_profile`. These must be completed using true legal entity, jurisdiction, activity and contact facts; they must not be fabricated.

### Webhook state
- Existing live webhook: `cf2358b5-58df-4b31-a346-fb79b750803a`, URL `https://wayones.onrender.com/api/webhooks/didit`, v3, subscribed to `status.updated` and `data.updated`.
- The webhook remains **disabled**, with zero deliveries, zero successes and zero failures over the last 30 days. This was intentionally left disabled because Render still serves old `main`, not the candidate branch.
- Didit reports secret suffix `SlP0`; the Render environment-variable value was not read, so a secret match is **not verified**. Do not enable the webhook until the candidate deployment is live and the owner confirms that the Render secret is the current v3 webhook secret.

### Code and hosted database
- `src/lib/didit-config.ts` now requires a strong `KYC_DOCUMENT_FINGERPRINT_SECRET` and `DIDIT_RESPONSE_MINIMIZATION_CONFIRMED=true` before readiness can be `ready`. The latter is an owner attestation only after the Didit Returned Data allow-list is published and a signed sandbox decision confirms that raw media and excess fields are absent.
- KYC initiation now reserves one attempt in Supabase before any provider request, uses a 90-second lease, disables redirects and caching for the API-key request, validates the provider session, and finalizes through the existing atomic `initiate_didit_kyc_secure` RPC. Failed/invalid provider responses release their reservation.
- Supabase migration `20261221121515_kyc_didit_session_creation_reservations` is applied. Table `kyc_session_initiation_reservations` has RLS and FORCE RLS enabled, no direct table grants or policies, and the three reservation/finalization/release RPCs execute only for `service_role`. The table is empty. Existing KYC, webhook, fingerprint and KYT tables were also empty at recheck.
- Render currently has the variable names `DIDIT_API_KEY`, `DIDIT_API_URL`, `DIDIT_APPLICATION_ID`, `DIDIT_ENVIRONMENT`, `DIDIT_WEBHOOK_SECRET`, `DIDIT_WORKFLOW_ID`, `KYC_DOCUMENT_FINGERPRINT_SECRET`, `NEXT_PUBLIC_SITE_URL`, `NEXT_PUBLIC_APP_URL` and `WAYONES_DISABLE_DIDIT_KYC`. `DIDIT_RESPONSE_MINIMIZATION_CONFIRMED` is a new required gate and is not yet present on Render; leave it false/unset until the provider filter is applied and sandbox-tested. Secret values were not retrieved. `DIDIT_WEBHOOK_PREVIOUS_SECRET` is optional.

### Not performed
- No live Didit session, paid verification, webhook delivery or identity decision was triggered.
- The provider webhook was not enabled, no legal/compliance information was submitted, and no workflow response attributes were changed.
- No Didit API key, webhook secret or document-fingerprint secret was read, generated or changed.

---

**Sole KYC Provider:** Didit (no substitute KYC vendor)
**Status:** **CODE & SUPABASE INTEGRATION IMPLEMENTED / PROVIDER DATA MINIMISATION, LEGAL METADATA, WEBHOOK AND SANDBOX SMOKE TEST REMAIN**

---

## 1. Local Code & Database Contract Verification

- **Configuration Guard (`src/lib/didit-config.ts`):** Requires `DIDIT_API_KEY`, `DIDIT_APPLICATION_ID`, `DIDIT_WORKFLOW_ID`, strong `DIDIT_WEBHOOK_SECRET`, strong `KYC_DOCUMENT_FINGERPRINT_SECRET`, `DIDIT_RESPONSE_MINIMIZATION_CONFIRMED=true`, valid HTTPS `DIDIT_API_URL`, and `WAYONES_DISABLE_DIDIT_KYC !== 'true'` before any session can be initiated (`test:didit` passes).
- **Session Initiation (`src/app/api/kyc/initiate/route.ts`):** Enforces distributed `enforceApiRateLimit`, accepts only the authenticated user reference (zero raw government ID upload), reserves one user attempt in Supabase before calling Didit, disables redirects/cache on the API-key request, validates the returned `verify.didit.me` HTTPS session URL/workflow, and atomically finalizes via `finalize_didit_kyc_session_initiation` which invokes `initiate_didit_kyc_secure`. A short lease prevents duplicate billable sessions and releases on provider failure.
- **Signed Webhook Handler (`src/app/api/webhooks/didit/route.ts`, `src/app/[webhookPathToken]/webhook/didit/route.ts`):**
  - Verifies raw UTF-8 body HMAC (`V2 canonical` & `V1`) with `DIDIT_WEBHOOK_SECRET` (plus optional separate `DIDIT_WEBHOOK_PREVIOUS_SECRET`), rejects stale timestamps, leases event records idempotently in `kyc_webhook_events`, computes strict UTC date-only age, hashes document numbers with keyed HMAC-SHA256 into `kyc_identity_fingerprints`, prevents delayed non-expiry events from downgrading approved users (`20261217100000`), and exempts tokenized webhook paths in `src/middleware.ts`. (`test:didit-webhook` 15/15 pass; `rehearsal-kyc-fingerprint-minimisation.pg17.mjs` pass).

---

## 2. Unverified / Incomplete External Prerequisites (`RB-07`)

1. **Application Identity (`Gogoanim` Anomaly):** Previous account audit observed the connected Didit workspace exposed an application named `Gogoanim` rather than a dedicated, branded WAYONES application with legal/website/redirect metadata populated. Confirm workspace ownership, rename/provision dedicated WAYONES app, and populate privacy/legal/callback metadata.
2. **Billing & Published Workflow:** Live workflow `5558747f-8c69-4ade-8313-79de853de022` is published; the current version includes OCR, liveness, face match, AML, IP analysis, ongoing AML monitoring and adverse media. Published cost is USD 0.65/session, white-label off, and the Didit account showed USD 10.00 monthly credit remaining with auto-refill off. `response_attributes` is still null and needs provider-side minimization.
3. **Production Route Drift:** Render still runs the older `main` deployment (`445458fd`) rather than this candidate branch. The webhook handler and reservation migration are in the candidate branch; do not enable the live webhook until that candidate is deployed and its route returns the expected status.
4. **Live Webhook Delivery Smoke Test:** Keep `WAYONES_DISABLE_DIDIT_KYC=true` until the candidate is deployed, the required environment values are confirmed, the live webhook is enabled by its owner, and an owner-controlled signed sandbox/live test has verified `200` + atomic DB transition.

---

## 3. Stage 3 Didit Portal & Data-Minimization Addendum (2026-12-18)

- **Server-Side Ingestion Minimization Verified (`src/app/api/webhooks/didit/route.ts`):** Webhook persistence retains only `event`, `status`, `event_id`, bounded redacted `warnings`, `nodes_to_resubmit`, HMAC-SHA256 `document_fingerprint_hash`, KYC flags, `full_name`, UTC `date_of_birth`/`dob`, and `issuing_country`. Raw government ID numbers, addresses, and biometric media are discarded at ingestion and never written to `profiles` or `kyc_verifications`.
- **Required Console Minimal `response_attributes` Set:** Set `id_verifications` to `[first_name,last_name,full_name,date_of_birth,document_number,issuing_country]` and set `liveness_checks`, `face_matches`, `aml_screenings`, and `ip_analyses` to `[]` so only status/warnings/node metadata remains. Confirm the provider preview and signed sandbox decision do not contain document images, selfies, liveness video, MRZ, barcodes, or raw media before publishing. The exact parser-required identity fields are listed above.
- **Confirmed Portal Gaps (rechecked 2026-12-21):** Dedicated WAYONES application identity (current organisation/application displays `Gogoanim`), website/Terms/Privacy/redirect metadata, formal compliance profile, minimal `response_attributes`, enabling the disabled live webhook after the candidate is deployed, and verifying that Render's webhook secret matches the active Didit v3 secret remain owner/provider tasks. Current monthly credit is USD 10.00, published session cost USD 0.65, auto-refill off.
- **Owner Playbook:** See [DIDIT_GOGOANIM_OWNER_CONFIGURATION.md](./DIDIT_GOGOANIM_OWNER_CONFIGURATION.md) for the account identifiers, published workflow, safe cost ceiling, provider-side response minimization, legal/compliance metadata, webhook activation order and sandbox signed-webhook smoke test. The live provider settings were queried read-only in this session; no provider configuration or webhook was changed.
