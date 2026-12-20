# Didit production audit — 2026-12-20

## Release decision

**NOT READY for production KYC or commercial custodial release.** The live Didit organization and application are still named Gogoanim. The live WayOnes deployment presently retires Didit initiation and webhook processing. The integration remains fail-closed; this audit did not create verification sessions, transmit identity documents, change the live workflow, enable a webhook, or alter production Render variables.

## Current account and workflow

- Organization: Gogoanim (`da64a26c-841e-4922-a157-662b56aeed7a`).
- Live application: Gogoanim (`fe1fdfcb-38fb-4e8b-8798-db32206225dc`); separate Sandbox app exists.
- Current available monthly credit: $10.00 (December 2026); usage and session count are zero. Auto-refill is disabled.
- Published default KYC workflow: stable ID `5558747f-8c69-4ade-8313-79de853de022`, version 5; OCR + LIVENESS + FACE_MATCH + AML + IP_ANALYSIS.
- Published workflow price: $0.65 per session. White-label is disabled. The live AML thresholds are approve 86, review 100, match 93; weights are name 60, DOB 25, country 15. Incomplete AML data is configured to REVIEW.
- The published workflow had person ongoing AML monitoring enabled. Didit's catalog currently lists the ongoing-monitoring feature at $0.07 per monitored entity/year, separate from the $0.65 session price.

## Cost and monitoring adjustment (draft only)

- Created an editable draft from the published workflow and changed only `feature_aml.config.is_aml_ongoing_monitoring_enabled` to `false`.
- The edit operation returned `applied: true`, status `draft`, `is_live_version: false`; listing confirmed `has_draft: true` while published version 5 remained live.
- This avoids enabling the $0.07/year ongoing-monitoring add-on if the draft is eventually published. The draft was NOT published; live behavior is unchanged.
- This does not establish a total verification cost guarantee. The advertised $0.65 is a current minimum/fixed workflow price, not proof that all future feature combinations or retry behavior remain below $0.70. No billable session was created.

## AML threshold warning defect — source fix

- Didit may return a feature result with status `Approved` while also reporting a warning such as `POSSIBLE_MATCH_FOUND` at the approval threshold. A status-only check is therefore insufficient.
- Updated candidate `src/lib/didit-decision.ts` to require all configured feature results to be Approved and inspect AML warning codes before setting `eligible: true`.
- Material warning codes `POSSIBLE_MATCH_FOUND`, `MATCH_FOUND`, `HIGH_RISK_COUNTRY`, `ADVERSE_MEDIA_HIT`, `SANCTIONED_ENTITY`, and `PEP_MATCH` now route the decision to human review even when the AML feature status says Approved.
- Malformed/unknown AML warning payloads fail closed. The informational `ONGOING_MONITORING_ENABLED` notice is not treated as an adverse hit. Only stable warning codes are stored in the audit metadata; no free-text provider detail or additional identity data is copied.
- The webhook route now preserves these warning codes while forcing KYC state to `in_review`, `is_verified=false`, `id_verified=false`, and verification status `PENDING_REVIEW`.
- Regression tests: `tests/didit-decision-contract.test.ts` 11/11 pass. Route/security contract tests `tests/kyc-provider-disabled.test.mjs` and `tests/support-admin-kyc-retry-grant.test.mjs`: 16/16 pass. TypeScript and `git diff --check` pass.

## Data minimization and privacy

- Published workflow `response_attributes` is `null`. Didit's API semantics are explicit: null/missing means ALL feature data points are returned to the relying party, whereas an empty array returns none.
- With OCR, liveness and face-match active, this means the relying party may receive the full feature output, including document data and selfie/liveness media. This is materially broader than a minimal decision-only callback.
- The available Didit connector provides read operations for workflow response attributes but no write operation to set/minimize them. The current candidate cannot claim this is remediated. Keep KYC initiation disabled until explicit field-level minimization has been configured and verified in the Didit workflow.
- The candidate webhook code uses bounded payload reads, verifies timestamp/HMAC/application/workflow/environment/session ownership and durable idempotency, and stores minimal event metadata plus HMAC document fingerprints rather than raw document images. These code properties do not override the upstream workflow's broad response setting.

## Business compliance profile and transaction monitoring

- The live app has no stored compliance profile (`no_profile`). The adaptive onboarding interview's first required answer is whether the organization verifies persons, businesses, or both. No entity subject, jurisdiction, customer countries, regulated activities or applicable business profile has been supplied or stored.
- App website, terms, privacy URL, redirect URI and login URI are blank.
- Didit Transactions product is enabled but the application currently has zero transaction-monitoring rules. Enabling a product without rules is not a transaction-monitoring program.
- No applicable-obligations assessment or deterministic workflow-compliance check can be treated as complete until the business profile and jurisdictions are known and stored. Do not invent profile facts or claim legal coverage.

## Webhook and live endpoint verification

- Existing V3 webhook destination points to `https://wayones.onrender.com/api/webhooks/didit`, is disabled, subscribes to `status.updated` and `data.updated`, and has 0 deliveries / 0 failures.
- Read-only unauthenticated POST probe to the production KYC initiation endpoint returned HTTP 503 `KYC_PROVIDER_DISABLED`.
- Read-only invalid unsigned POST probe to the production webhook endpoint returned HTTP 410 `KYC_PROVIDER_RETIRED`.
- No signature, live session, or identity payload was sent. No Didit webhook destination was enabled or changed.

## Outstanding release gates

1. Configure and verify actual legal business identity, jurisdiction, website, terms and privacy details in the Didit org/app; complete the profile using true business facts.
2. Minimize `response_attributes` to the least data WayOnes needs (prefer status, stable vendor/session references and bounded warnings only); validate the exact webhook/API payload no longer exposes document/selfie/liveness media to WayOnes.
3. Configure and validate the applicable KYC/KYB workflow against the saved compliance profile and current regulations; separate KYC from KYB when both subjects are served.
4. Create a risk-based transaction-monitoring rule set and verify alert, review, escalation, disposition and audit behavior; address sanctions, PEP, adverse media and ongoing screening expectations through a documented provider/control design.
5. Prove the V3 webhook signature, freshness, app/workflow/environment binding and idempotent state updates using an explicitly safe test environment. The production webhook is disabled and has never delivered a real event.
6. Decide the commercial provider path and spend limit. The live app is a paid $0.65/session configuration with $10 current credit, not a permanently free service. Do not create paid sessions to test it.
7. Reconcile Didit app credentials and settings with the eventual production application identity only after the business profile and privacy settings are complete. Do not reuse Gogoanim as a permanent legal identity by assumption.

## Evidence and safety boundary

- Candidate local checks after the warning fix: 11/11 Didit decision tests, 16/16 KYC route/security contract tests, TypeScript PASS, diff check PASS, full `npm run test:production-hardening` PASS (exit 0; 58.42 seconds).
- This is source/test evidence only. It is not a live KYC provider end-to-end proof or a commercial compliance opinion.
- The published Didit workflow remains version 5 and unchanged. Only an unpublished draft has monitoring disabled. No Didit verification was initiated; no document, face image, liveness video, PII, raw credential, webhook secret or API key was retrieved or transmitted.
- Mainnet remains NOT READY. Keep KYC session creation, deposits, withdrawals, sweeps, signing and broadcast disabled until all external and operational release gates are independently passed.
## Runtime persistence regression added after initial audit

- Added `tests/didit-webhook-runtime.test.ts` coverage that submits a correctly HMAC-signed mock Didit `status.updated` payload whose outer and AML feature statuses are `Approved` but whose AML warning is `POSSIBLE_MATCH_FOUND`.
- The mocked route test verifies HTTP 200 acknowledgment with `status: in_review`, then inspects the atomic `apply_didit_webhook_state` RPC arguments and proves `kyc_status=in_review`, `is_verified=false`, `id_verified=false`, verification status `PENDING_REVIEW`, `automatic_approval_blocked=aml_warning_requires_review`, and only `risk_warnings=['POSSIBLE_MATCH_FOUND']` is persisted. It also asserts the safe AML audit object does not duplicate the person's full name.
- Re-run after adding the persistence test: Didit decision + runtime tests 21/21 pass; Didit route/static persistence/security tests 24/24 pass; TypeScript PASS; `git diff --check` PASS. This is mocked runtime evidence, not a provider-generated production webhook delivery.