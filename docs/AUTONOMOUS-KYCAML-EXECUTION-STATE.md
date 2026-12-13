# WAYONES KYCAML execution state

**Last updated:** 2026-12-13 UTC  
**Status:** NOT READY; KYC initiation and approval controls remain disabled.

## Verified current state

- Current main commit: `445458fd1e053df2b6eb1213ad93d636576ac539`.
- `POST /api/kyc/initiate` returns 503 `KYC_PROVIDER_DISABLED`.
- Didit webhook aliases remain retired; stored profile status sync does not call any provider.
- A server-only KYCAML client and authenticated readiness endpoint exist, but the applicant route does not call them.
- Adapter test suite contains nine scenarios; the KYC-disabled test protects retired provider behavior.
- Render WAYONES service is Free, single-instance, auto-deploys from main. Direct service env key list has no `KYCAML_API_URL`/`KYCAML_API_KEY`; linked env-group values are outside that listing.
- No persistent KYC worker was found in Render.

## Completed in current audit branch

- Added a dated integration recheck that distinguishes adapter source code from an activated, durable end-to-end integration.
- Added this persistent execution state.

## Next exact engineering tasks

1. Design and test a durable KYC case-link table and idempotent user initiation contract.
2. Add a trusted status-sync writer that can only consume authenticated KYCAML outcomes.
3. Add reviewer assignment, manual-review workflow and immutable override/audit history.
4. Add real staging contract tests for KYCAML calls, not only mocked adapter responses.
5. Keep KYC initiation gated until the upstream worker, sources, document/biometric validation and release attestation are complete.

## Constraints

- Do not read or print secrets.
- Do not deploy or create KYC API credentials without owner authorization.
- Do not enable applicant submission, automatic approvals, or Tier 2 account restrictions based on incomplete KYC.
- Preserve main and existing WAYONES behavior.
