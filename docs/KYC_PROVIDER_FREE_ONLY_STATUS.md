# WAYONES KYC provider status — free-only, no Didit

Last reviewed: 2026-12-12

## Provider decision

WAYONES has disabled Didit KYC. The Render service receives the environment flag `WAYONES_DISABLE_DIDIT_KYC=true`. With this flag active:

- `POST /api/kyc/initiate` returns `503 KYC_PROVIDER_DISABLED` before parsing applicant fields, writing address/evidence data, or creating a session.
- The canonical Didit webhook returns `410` before reading a payload or making database changes. The compatibility webhook paths forward to that route and are therefore disabled too.
- `/api/kyc/sync` may return the stored profile status, but it does not poll the external provider.
- The applicant UI contains no Didit SDK import, no provider redirect, and no hard-coded Didit verification URL.
- Existing account-tier authorization remains fail-closed. A new submission, a pending state, or a missing provider response cannot grant Tier 2.

No Didit API credential/workflow variables were present in the WAYONES Render service environment at the time of this change. The environment kill switch is an additional safeguard.

## Free replacement assessment

KYCAML remains the intended self-hosted replacement, but its production readiness endpoint currently reports `automated_verification: not_ready` and `approval_enabled: false`. It has five sanctions feeds but no enabled PEP or adverse-media source and no validated document-authenticity, OCR/MRZ, PAD liveness, calibrated face-match or duplicate-identity engines. Therefore WAYONES does not send applicants to KYCAML for an approval decision yet.

The public DeepGuard repository is MIT-licensed at the source-code level, but the code review found it is not a ready production verifier:

- Its image liveness scores are constructed from eye-shine, skin texture, symmetry and border-artifact heuristics.
- Its video liveness uses frame-difference, average eye-region brightness and temporal color changes. These are not a validated presentation-attack detection model.
- Its OCR code uses DocTR when available, but falls back to heuristic field extraction; MRZ parsing is best-effort, not document authenticity verification.
- Its face matcher depends on DeepFace model weights. InsightFace's code is MIT, but its published pretrained model packages are restricted to non-commercial research unless separately licensed. Model-by-model commercial terms must be established before use.
- The repository's MIT licence covers that repository's code, not every transitive dependency, pretrained model, or training dataset.

PaddleOCR is Apache-2.0 and is a potential OCR component, but OCR is not document authenticity, liveness, or identity proof. It also requires an appropriate compute/runtime deployment and country/document validation.

## Free-tier runtime constraints

The WAYONES Render web service is on Render Free. Render explicitly says Free web services are not for production use; they spin down after 15 minutes without traffic, have ephemeral filesystems, and can restart. Supabase hosted Edge Functions on the Free plan have a 256 MB memory limit and 2 seconds of CPU time per worker. These are not production compute guarantees for biometric/document inference.

## Current user-facing behaviour

Until a free provider passes licensing, accuracy, anti-spoofing, country/document coverage, privacy, security, load and end-to-end integration validation, new KYC submissions are unavailable. Existing Tier 1 limits remain active; existing approved account records are not retroactively rewritten by this deployment. Support cannot manually bypass the KYC gate.

**Production approval remains NO-GO for KYC replacement and automated Tier 2 approval.** This change disables Didit; it does not certify KYCAML as production-ready.

## References

- [WAYONES KYCAML readiness report](https://github.com/thewaypr/kyacaml/blob/main/docs/FREE_TIER_READINESS.md)
- [DeepGuard source repository and MIT licence](https://github.com/jordansoftware/DEEPGUARD-KYC)
- [DeepGuard liveness implementation](https://github.com/jordansoftware/DEEPGUARD-KYC/blob/main/backend/app/services/liveness.py)
- [DeepGuard video liveness implementation](https://github.com/jordansoftware/DEEPGUARD-KYC/blob/main/backend/app/services/video_liveness.py)
- [InsightFace licensing policy](https://github.com/deepinsight/insightface#license)
- [PaddleOCR Apache-2.0 project](https://github.com/PaddlePaddle/PaddleOCR)
- [Render Free plan limitations](https://render.com/docs/free)
- [Supabase Edge Function limits](https://supabase.com/docs/guides/functions/limits)

## KYCAML adapter contract added — 2026-12-13

The WAYONES main branch now contains a server-only KYCAML client at
`src/lib/server/kycaml-client.ts`, an authenticated diagnostics endpoint at
`GET /api/kyc/provider-readiness`, and contract tests at
`tests/kycaml-client-contract.test.ts`.

The adapter:
- restricts outbound calls to the configured KYCAML project's HTTPS Edge Function;
- checks the upstream `/health` release gate and requires
  `status=ready`, `automated_verification=ready`, and
  `approval_enabled=true` before creating any verification session;
- sends the API key only in the server-side `X-KYCAML-API-KEY` header;
- validates case IDs and applicant session URLs; and
- maps a case to `verified` only when both the case status and automated result
  are exactly `verified`.

This is an integration adapter and a readiness diagnostic, **not a live provider
switch**. `POST /api/kyc/initiate` remains disabled; the adapter is not wired to
the applicant UI or to a durable WAYONES-to-KYCAML case-link/status-sync path.
Do not configure production user traffic or remove existing KYC restrictions
based on this commit. The current KYCAML health contract still reports
`automated_verification=not_ready` and `approval_enabled=false`, so the session
creation helper must reject the current deployment.

The manual GitHub quality workflow now includes the adapter contract tests. The
workflow is intentionally manual-only and was not run as part of this code
change. No production database schema, Render environment variable, API key, or
user KYC state was changed.

