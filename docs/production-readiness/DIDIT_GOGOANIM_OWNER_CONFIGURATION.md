# WAYONES — Didit (`Gogoanim`) Owner Configuration & Verification Guide

**Document Date:** 2026-12-21
**Access Note:** The connected Didit workspace was rechecked read-only on 2026-12-21. The live application/workflow IDs, published feature set, USD 0.65 price, USD 10.00 remaining monthly credit, disabled webhook and missing legal/compliance metadata below reflect that inspection. No provider-side configuration, webhook, billing setting, workflow publication or identity decision was changed.

---

## 1. Exact Verified Account, Workflow & Pricing Identifiers

| Setting | Observed Identifier / Value | Requirement / Constraint |
|---|---|---|
| Organisation Name | `Gogoanim` (`da64a26c-841e-4922-a157-662b56aeed7a`) | Do not alter until legal entity & regulatory identity are verified |
| Live Application ID | `fe1fdfcb-38fb-4e8b-8798-db32206225dc` | Set in Render `DIDIT_APPLICATION_ID` |
| Sandbox Application ID | `5d675ab7-e5b0-4023-bdf5-1ec27c98f399` | Use with `DIDIT_ENVIRONMENT=sandbox` for safe live-API rehearsal |
| Stable Published Workflow ID | `5558747f-8c69-4ade-8313-79de853de022` | Configure in **`DIDIT_WORKFLOW_ID`** (use the stable workflow ID, **NOT** version UUID `8b367c38-5d67-4839-9f54-b724bb45ec64`) |
| Workflow Base Cost | **USD 0.65 / session** | **MUST remain `<= USD 0.70/session`.** Do NOT enable white-label, extra add-ons, or auto top-up. |
| Remaining Monthly Credit | **USD 10.00**, December 2026 grant | Expires 2027-01-01; auto-refill is OFF. No session was created in this recheck. |
| White-Label | Disabled | Keep disabled (`$0.00` white-label surcharge) |
| Existing Live Webhook ID | `cf2358b5-58df-4b31-a346-fb79b750803a` (`v3`) | Currently **disabled**, 0 deliveries, URL `https://wayones.onrender.com/api/webhooks/didit` |
| Compliance Profile | None configured | Complete only with real factual company details (Section 5) |

---

## 2. Minimal Returned-Data Allow-List (`response_attributes`)

The live workflow currently has `response_attributes = null`. Didit's graph definition confirms this returns **all fields** for each feature, including document data and liveness media. Do not enable live sessions with this setting. The current `src/app/api/webhooks/didit/route.ts` needs only the following identity fields plus feature status; restrict the Returned Data panel to this allow-list:

### Top-Level Webhook Envelope Fields
- `application_id`
- `workflow_id`
- `session_id`
- `vendor_data` (user UUID)
- `environment` (`live` | `sandbox`)
- `status` (`Approved` | `Declined` | `In Review` | `Abandoned` | `Expired` / expired KYC event)
- `session_kind` (`user`)
- `decision.status`, `decision.warnings`, `decision.nodes_to_resubmit`

### Minimum Feature Results Consumed (`decision.*`)
1. `id_verifications[]`:
   - `status` (must be `approved`)
   - `first_name` / `last_name` / `full_name`
   - `date_of_birth` (strict `YYYY-MM-DD` UTC check for 18+ child-safety verification & dedupe)
   - `document_number` (consumed solely in memory to compute irreversible HMAC-SHA256 `kyc_identity_fingerprints`; **never stored raw**)
   - `issuing_country` / `nationality` / `country` (2-letter ISO country code)
2. `liveness_checks[]`: `status` only
3. `face_matches[]`: `status` only
4. `aml_screenings[]`: `status` only
5. `ip_analyses[]`: `status` only

### Explicitly Excluded Attributes (Configure Workflow to Omit / Strip Before Storage)
- Front/back raw ID document images & PDFs
- Portrait crops, selfie reference images, and liveness video streams
- Residential street address, MRZ full raw lines, email/phone duplicates from provider
- Before publishing any `response_attributes` filter change in Didit Console, verify total cost stays **`<= USD 0.70/session`** and test against Sandbox to confirm the exact attribute keys in your Didit Console schema match `id_verifications` fields above.

---

## 3. Click-by-Click Owner Actions in Didit Console

1. **Confirm Cost Cap First:** Open Workflow `5558747f-8c69-4ade-8313-79de853de022` in **Didit Console → Workflows** and verify active pricing displays **USD 0.65/session** and **White-label = OFF**. Cancel any change if estimated session cost exceeds **USD 0.70**.
2. **Restrict `response_attributes` (Data Minimisation):** Under Workflow Response / Privacy settings, deselect raw media blobs (document images, selfies, video) while keeping `status` for all 5 checks + the required `id_verifications` identity fields listed in Section 2, then save/publish a new version and re-verify Sandbox approval.
3. **Complete Application Legal Metadata:** Under **Applications → `fe1fdfcb-38fb-4e8b-8798-db32206225dc` (and Sandbox `5d675ab7-e5b0-4023-bdf5-1ec27c98f399`)**, populate the verified production:
   - Website URL: `https://wayones.onrender.com` (or custom verified domain once DNS cutover is complete)
   - Callback / Redirect URL: `https://wayones.onrender.com/settings?kyc=complete` (must match deployed frontend callback handling)
   - Terms of Service URL & Privacy Policy URL (published, publicly reachable `200 OK` pages)
4. **Update Render Environment Variables (Candidate Deploy Time Only):**
   - `DIDIT_API_URL=https://verification.didit.me/v3`
   - `DIDIT_APPLICATION_ID=fe1fdfcb-38fb-4e8b-8798-db32206225dc`
   - `DIDIT_WORKFLOW_ID=5558747f-8c69-4ade-8313-79de853de022` *(stable workflow ID, NOT version UUID)*
   - `DIDIT_API_KEY=<app-scoped server key>`
   - `DIDIT_WEBHOOK_SECRET=<v3 webhook HMAC secret>`
   - `KYC_DOCUMENT_FINGERPRINT_SECRET=<>=32-byte random hex>`
   - `DIDIT_RESPONSE_MINIMIZATION_CONFIRMED=false` until Step 2 is published and Section 4's signed sandbox verification passes; only then set `true`.
   - For the isolated sandbox app, set the flag true only after the sandbox workflow has the same minimal Returned Data allow-list and the signed sandbox callback contains no excluded raw media or excess fields.
   - Keep `WAYONES_DISABLE_DIDIT_KYC=true` until Steps 2-4 & Section 4 succeed.
5. **Enable Webhook ONLY After Candidate Deploy & DB Migrations:** Do **not** enable webhook `cf2358b5-58df-4b31-a346-fb79b750803a` against the old `main` build (`445458fd`). Enable only once candidate code + `kyc_identity_fingerprints` migration (`20261217100000`) are live.

---

## 4. Safe Sandbox Signed Webhook Verification Procedure

1. On an isolated staging/sandbox instance with `DIDIT_ENVIRONMENT=sandbox`, `DIDIT_APPLICATION_ID=5d675ab7-e5b0-4023-bdf5-1ec27c98f399`, `DIDIT_WORKFLOW_ID=5558747f-8c69-4ade-8313-79de853de022`, `DIDIT_RESPONSE_MINIMIZATION_CONFIRMED=true` (only after verifying the sandbox Returned Data allow-list), and `WAYONES_DISABLE_DIDIT_KYC=false`:
2. Trigger **one sandbox session** (`sandbox_scenario`) without consuming paid live balance.
3. Verify `POST /api/webhooks/didit` logs signature verification `200 OK`, checks `X-Signature-V2` / timestamp freshness (`<= 5 min`), enforces idempotent event claim, passes `assessDiditApproval` across all 5 features, stores HMAC document fingerprint in `kyc_identity_fingerprints`, and leaves raw document numbers / images out of `profiles` and logs.
4. Negative check: replay the exact same payload & signature -> verify idempotent duplicate handling without double transition; tamper 1 byte of body -> verify HTTP `401` signature rejection.

---

## 5. Legal & Compliance Profile Questionnaire (Leave Blank for Factual Owner Entry)

> Complete ONLY with legally verified corporate facts in Didit Console. Never fabricate answers.

| Didit Compliance Interview Field | Owner Factual Entry |
|---|---|
| Legal Entity Name | `________________________________________` |
| Entity Type (LLC, Corp, Ltd, Sole Prop, etc.) | `________________________________________` |
| Company Registration / Tax Number | `________________________________________` |
| Country of Incorporation | `________________________________________` |
| Registered & Operating Street Address | `________________________________________` |
| Public Website URL | `________________________________________` |
| Terms of Service URL | `________________________________________` |
| Privacy Policy URL | `________________________________________` |
| Regulated Financial / VASP Licenses Held (if any) | `________________________________________` |
| Exact Covered Jurisdictions (Accepted Countries) | `________________________________________` |
| Restricted / Sanctioned Countries Excluded | `________________________________________` |
| Core Product Activities (P2P marketplace, custody, etc.) | `________________________________________` |
| Subject Type Verified | `[ ] Individuals Only  [ ] Businesses Only  [ ] Both` |
| Compliance Officer / MLRO Contact Name & Email | `________________________________________` |
