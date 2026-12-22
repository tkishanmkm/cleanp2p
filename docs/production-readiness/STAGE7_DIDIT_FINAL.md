# WAYONES — Stage 7 Didit Identity KYC Readiness Report

**Date:** 2026-12-18
**Gate Verdict:** `Gate G (Didit KYC): BLOCKED` (Code & contracts verified; external console configuration, billing, compliance profile & sandbox webhook delivery remain owner-only)
**Verified Candidate Code Commit:** `7cfead2f1f64c167edd2650cf3f928f9b8454251`

---

## 1. Observed Live Didit Console State vs Non-Invention Policy

Per verified external account evidence (no Didit plugin is present in Antigravity; no live console state was modified):
- **Organisation:** `Gogoanim` (`da64a26c-4922-4922-a157-662b56aeed7a`)
- **Live Application ID:** `fe1fdfcb-38fb-4e8b-8798-db32206225dc` (website, terms, privacy, and redirect metadata currently blank)
- **Sandbox Application ID:** `5d675ab7-e5b0-4023-bdf5-1ec27c98f399`
- **Stable Published Live Workflow ID:** `5558747f-8c69-4ade-8313-79de853de022` (version UUID `8b367c38-5d67-4839-9f54-b724bb45ec64`; `USD 0.65/session <= $0.70` cap; white-label disabled; `$10` monthly credit noted)
- **Live Webhook ID:** `cf2358b5-58df-4b31-a346-fb79b750803a` -> `https://wayones.onrender.com/api/webhooks/didit` (`v3`, `status.updated` & `data.updated`, currently **disabled**, **0 deliveries**)
- **Compliance Profile:** Missing; zero legal entity, operating countries, industry class, or individual/KYB scope has been invented or submitted.

*(Use the stable workflow ID `5558747f-8c69-4ade-8313-79de853de022` in deployment configuration, never a mutable version UUID, and keep cost <= `USD 0.70`/session without white-label add-ons.)*

---

## 2. Verified Code-Side Controls

Inspected across [didit-config.ts](file:///C:/Users/theki/wayones-release-audit-20261215/src/lib/didit-config.ts), [didit-decision.ts](file:///C:/Users/theki/wayones-release-audit-20261215/src/lib/didit-decision.ts), [webhooks/didit/route.ts](file:///C:/Users/theki/wayones-release-audit-20261215/src/app/api/webhooks/didit/route.ts), [webhook/didit/route.ts](file:///C:/Users/theki/wayones-release-audit-20261215/src/app/[webhookPathToken]/webhook/didit/route.ts), [kyc/sync/route.ts](file:///C:/Users/theki/wayones-release-audit-20261215/src/app/api/kyc/sync/route.ts), and [kyc/callback/page.tsx](file:///C:/Users/theki/wayones-release-audit-20261215/src/app/dashboard/kyc/callback/page.tsx):

1. **Read-Only Redirect & Sync Guard:** Neither browser redirects (`/dashboard/kyc/callback`) nor `GET /api/kyc/sync` can grant or promote verified KYC flags. Only signed HMAC webhooks persisted via `apply_didit_webhook_state` (`20261217100000_kyc_identity_fingerprint_minimisation.sql`) mutate user KYC approval.
2. **Signature & Replay Integrity:** Validates raw UTF-8 bytes strictly, checks timestamp freshness (`<= 300s`), verifies V2 canonical & V1 HMAC signatures with constant-time compare (plus separate previous secret during rotation), and leases events idempotently via `claim_didit_webhook_event`.
3. **Feature & Data Minimization:** Enforces `ID_VERIFICATION`, `LIVENESS`, `FACE_MATCH`, `AML`, and `IP_ANALYSIS` verdicts, UTC 18+ DOB validation, `application_id`/`workflow_id`/`session_id`/user ownership binding, rejects business (`KYB`) payloads where individual KYC applies, hashes document numbers into `kyc_identity_fingerprints` via `KYC_DOCUMENT_FINGERPRINT_SECRET`, and clears raw `id_document_number` on `profiles`.
4. **Tests Executed:** `npm run test:didit` (**22/22 PASS**), `npm run test:didit-webhook` (**15 assertions + persistence script PASS**), `tests/rehearsal-kyc-fingerprint-minimisation.pg17.mjs` (**PASS**).

---

## 3. Webhook Activation & Pre-Live Sequence (Owner Actions)

1. Complete real legal/business entity metadata, terms/privacy/website URLs, and Didit Compliance Profile (`DIDIT_GOGOANIM_OWNER_CONFIGURATION.md`).
2. Restrict `response_attributes` on workflow `5558747f-8c69-4ade-8313-79de853de022` to minimum required identity/AML fields (keep `$0.65/session`, white-label OFF).
3. Apply DB migration `20261217100000_kyc_identity_fingerprint_minimisation.sql` + deploy candidate PR `#112` before enabling webhook `cf2358b5-58df-4b31-a346-fb79b750803a`.
4. Run a signed **sandbox** test using `5d675ab7-e5b0-4023-bdf5-1ec27c98f399` and verify webhook HTTP `200`, HMAC signature acceptance, and idempotent DB persistence before toggling `WAYONES_DISABLE_DIDIT_KYC=false`.
