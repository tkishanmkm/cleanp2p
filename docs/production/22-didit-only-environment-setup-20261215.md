# WAYONES — Didit-only environment and console setup

**Last updated:** 2026-12-17
**Didit Production Readiness:** `NOT READY` (deployed `main` `445458fd` still returns HTTP `410 KYC_PROVIDER_RETIRED`, PR #112 / branch `wayones/production-hardening-20261215` not yet deployed, `20261217100000` migration & `KYC_DOCUMENT_FINGERPRINT_SECRET` pending rollout, and `WAYONES_DISABLE_DIDIT_KYC` stays `true`).

This is the operator handoff for the Didit-only WAYONES integration. Keep `WAYONES_DISABLE_DIDIT_KYC=true` until each deployment, migration, signed test-webhook, and compliance check is complete. Never print or expose API keys, webhook signing secrets, or document fingerprint keys.

## 1. Published workflow & application identity

- Organization (temporary name in console): **Gogoanim**
- Live application ID: `fe1fdfcb-38fb-4e8b-8798-db32206225dc`
- **Stable workflow ID (use as `DIDIT_WORKFLOW_ID`):** `5558747f-8c69-4ade-8313-79de853de022`
- Published workflow version UUID (`8b367c38-5d67-4839-9f54-b724bb45ec64`) — **never** substitute this version UUID for `DIDIT_WORKFLOW_ID`; sessions & webhooks use the stable workflow ID (`5558747f-...`).
- Workflow scope: KYC + AML (`ID_VERIFICATION`/OCR, `LIVENESS`, `FACE_MATCH`, `AML`, `IP_ANALYSIS`); published; `$0.65/session`.

## 2. Configure the application domain and callback

Add `wayones.onrender.com` to the Didit application's allowed domains when enabling its callback allowlist.

- WAYONES browser callback: `https://wayones.onrender.com/dashboard/kyc/callback`
- Rename temporary console organization `Gogoanim` to `WAYONES` (legal entity name) prior to commercial launch.

## 3. Update and verify the Didit webhook destination

Change/confirm the webhook destination URL **only after** deploying the `wayones/production-hardening-20261215` release (until then, live `https://wayones.onrender.com/api/webhooks/didit` on commit `445458fd` returns HTTP `410 KYC_PROVIDER_RETIRED`):

- Canonical destination: `https://wayones.onrender.com/api/webhooks/didit`
- Subscribe to: `status.updated` and `data.updated`.
- Signed test delivery (`X-Didit-Test-Webhook: true`): after deployment (and prior to full launch activation), test webhook delivery requires a valid `X-Timestamp`, matching `X-Signature-V2` / `X-Signature` HMAC-SHA256, `application_id`, `workflow_id`, and `environment`. Validly signed test deliveries return HTTP `200` (`{ "received": true, "test_webhook": true }`) before touching any user profile or database state.

## 4. Configure Render environment & database migration

1. Apply forward-only migration `supabase/migrations/20261217100000_kyc_identity_fingerprint_minimisation.sql` (alongside pending release migrations) only after verified Supabase snapshot/backup and recovery drill.
2. Keep `WAYONES_DISABLE_DIDIT_KYC=true` during setup until all release gates clear:

| Variable | Value / instruction |
|---|---|
| `WAYONES_DISABLE_DIDIT_KYC` | `true` until all deployment, webhook, compliance & security gates pass |
| `DIDIT_ENVIRONMENT` | `live` |
| `DIDIT_API_URL` | `https://verification.didit.me/v3` |
| `DIDIT_API_KEY` | Already present on Render (`fe1fdfcb-...` app key with session create + `read:sessions`); never expose |
| `DIDIT_APPLICATION_ID` | `fe1fdfcb-38fb-4e8b-8798-db32206225dc` |
| `DIDIT_WORKFLOW_ID` | `5558747f-8c69-4ade-8313-79de853de022` (stable ID, NOT version UUID) |
| `DIDIT_WEBHOOK_SECRET` | Signing secret matching the WAYONES webhook destination (already present on Render); never expose |
| `DIDIT_WEBHOOK_PREVIOUS_SECRET` | Unset except during planned key rotation |
| `KYC_DOCUMENT_FINGERPRINT_SECRET` | **Required >= 32-byte server secret** for HMAC-SHA256 hashing into private `public.kyc_identity_fingerprints` without storing raw `id_document_number` |
| `NEXT_PUBLIC_SITE_URL` | `https://wayones.onrender.com` |

## 5. Security & personal-data minimisation boundary

- Documents, liveness videos, and selfies stay hosted on Didit.
- `profiles.id_document_number` and raw home street addresses (`profiles.address`, `profiles.address_street`, `is_address_locked`) are **NOT persisted** by `src/app/api/webhooks/didit/route.ts` or `apply_didit_webhook_state`.
- Only KYC status, verified legal name (needed for P2P bank payer-name matching), UTC DOB (18+ age enforcement), locked 2-letter ISO `country`, and the non-reversible HMAC-SHA256 `id_document_number_hash` inside service-role-only `public.kyc_identity_fingerprints` are stored.
- Out-of-order/delayed non-`kyc_expired` webhook deliveries cannot downgrade an already-approved user.


## 17 December 2026 — live Didit release status

- `KYC_DOCUMENT_FINGERPRINT_SECRET` is present privately in Render; the random value is not in source control or this document. Environment changes were saved without deployment.
- `WAYONES_DISABLE_DIDIT_KYC=true`; the Didit webhook remains disabled.
- The candidate webhook supports signed `X-Didit-Test-Webhook: true` acknowledgements before database/session processing, but this behaviour is not live-verified while Render still runs the retired main route.
- No live compliance profile exists; actual customer jurisdictions/business information must not be fabricated. Application website, terms, privacy and redirect metadata remain blank. Returned-data minimisation and live transaction-monitoring rules remain outstanding.
- Do not enable KYC or the webhook until the signed test is verified against the deployed candidate and provider privacy/compliance settings are complete.
See `WAYONES-COMMERCIAL-RELEASE-AUDIT-20261217.md` for the release gate and outstanding actions.
