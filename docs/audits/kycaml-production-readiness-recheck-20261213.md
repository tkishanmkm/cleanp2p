# WAYONES ↔ KYCAML integration recheck

**Evidence snapshot:** 2026-12-13 UTC  
**Repository:** `tkishanmkm/cleanp2p`, branch `main`, commit `445458fd1e053df2b6eb1213ad93d636576ac539`.  
**KYCAML repository:** `thewaypr/kyacaml`, branch `main`, commit `5aa5c43bc2d17ea1109a13b5db759c3ba22c8b18e3125705dd6d7e2888d7a5b9`.

## Actual WAYONES route behavior

| Route/component | Verified behavior |
|---|---|
| `POST /api/kyc/initiate` | Returns 503 `KYC_PROVIDER_DISABLED`; no applicant KYC session is created |
| legacy Didit webhook routes | Return 410 / retired tombstones |
| `GET,POST /api/kyc/sync` | Reads stored profile KYC state only; no upstream provider request or state mutation |
| `GET /api/kyc/provider-readiness` | Requires an authenticated WAYONES user and returns server-side KYCAML readiness diagnostics |
| `src/lib/server/kycaml-client.ts` | Server-only adapter; HTTPS host/path allowlist, bounded response, secret API-key header, strict session URL and UUID validation, fail-closed readiness and outcome mapping |
| `tests/kycaml-client-contract.test.ts` | Contract tests for readiness, missing key, API-key header isolation, URL allowlist, blocked session creation, result mapping and case polling |

The adapter does not activate the product flow. There is no durable mapping from a WAYONES user to a KYCAML case, no trusted status writer, and no user-facing applicant initiation path that calls the adapter. The KYCAML API currently reports approval disabled and returns 410 for worker routes. Thus leaving initiation disabled is required.

## Render state

The WAYONES Render service is `srv-dc1eip942hec73a581n0`, a single-instance Render Free web service in Singapore, auto-deploying from `main`; the observed live deployment uses the current WAYONES main commit. The service environment variable name listing did not include direct `KYCAML_API_URL` or `KYCAML_API_KEY`; the listing does not enumerate linked environment-group keys. No KYCAML background worker/private service was found in the Render workspace.

The KYCAML admin console static site is live at `https://kycaml-admin-console.onrender.com`; its most recent observed deploy used commit `1083eb0b63b6336e920fbadbe08d0cc29c0ec57fdfb1e84c3bb86da72c1227c0`, older than the current KYCAML main commit.

## Existing test status

- The WAYONES KYC-disabled contract test asserts initiation remains 503, provider webhooks remain 410, KYC sync is profile-only, and the applicant UI does not advertise an active provider.
- The KYCAML adapter contract test contains nine focused contract scenarios.
- WAYONES `.github/workflows/quality-security.yml` is `workflow_dispatch` only; the current code's contract tests exist, but no current automatic PR/push run was observed.
- These are code-level contracts, not a real authenticated staging E2E workflow.

## Required implementation before activation

1. Durable, unique WAYONES-user ↔ KYCAML-case mapping, with idempotent creation and no PII in the external reference.
2. Transactionally safe initiation semantics that do not orphan remote sessions if local persistence fails.
3. Trusted server-side case polling/webhook receipt and profile status synchronization; never let a client write the verification flags.
4. Admin manual-review queue, reviewer authorization, immutable resolution history and escalation.
5. Actual persistent KYC worker, signed receipt verification and real processing.
6. Production-approved screening sources and independently validated document, biometric and PAD engines.
7. Cross-user and worker authorization tests, plus real worker-backed staging E2E.

Do not add KYCAML secrets to browser-visible environment variables. Do not enable initiation or relax Tier 2 controls until the full release gate has been satisfied.

**Verdict:** NOT READY. This document records the currently disabled integration as a protective control, not a completed KYC integration.
