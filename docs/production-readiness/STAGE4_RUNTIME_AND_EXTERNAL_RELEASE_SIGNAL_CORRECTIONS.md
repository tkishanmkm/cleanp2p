# WAYONES — Stage 4 Runtime and External Release Signal Corrections

**Date:** 2026-12-18
**Base candidate:** `e589f5fd7e7d992b3d50f36196839bf7f1ed1643` on `wayones/production-hardening-20261215`
**Stage 4 candidate HEAD:** `926a9c8557dfdd11eabcd2849294e05fafd03e54` (pushed to origin and PR #112 head)
**Status:** Candidate-only follow-up. Not deployed, not merged, and not a production migration.

## 1. Runtime execution correction

The live Render service was configured with `bun run build` and `bun run start`. A Node engine declaration alone does not guarantee those package scripts execute the Next.js compiler and server under Node rather than Bun.

The candidate now:
- Pins Node to exactly `24.20.0` using both root `.node-version` and `package.json` `engines.node`.
- Executes Next.js build and start through `node ./node_modules/next/dist/bin/next`.
- Adds `tests/render-node-runtime-contract.test.mjs` and includes it in `test:production-hardening`.

The candidate Node runtime available on the workstation was Node `24.20.0` with OpenSSL `3.5.7`. The current Render service-level variable inventory did not show `NODE_VERSION`; linked environment groups were not included in that inventory. Render documents the precedence as service `NODE_VERSION`, then `.node-version`, `.nvmrc`, and `package.json` engines. The first live deploy must confirm the effective version in its deploy log before any PQ/off-chain crypto function is enabled.

## 2. KMS provider truthfulness correction

`UnconfiguredExternalKmsEnvelopeProvider` always throws `KMS_ENVELOPE_UNCONFIGURED` and does not call a real hardware-backed service. Its `isHardwareBacked` capability was incorrectly set to `true`; it is now `false`. A regression assertion verifies that it cannot represent itself as hardware-backed before an actual vendor transport, key attestation, key ceremony, rotation and recovery are complete.

This does not provision custody HSM/KMS or make the signing integration complete.

## 3. Local verification on the Stage 4 working tree

The following completed successfully on workstation Node `24.20.0` after the code corrections; the exact `.node-version` pin was then added and its runtime contract was rerun:
- `bun run test:production-hardening` — all grouped tests passed (110 test cases across the production-hardening groups), including the Node runtime contract, custody fail-closed boundary, GCRA proxy/rate-limit tests, envelope crypto, PQ runtime guard, KYT and financial interlock tests. The same command passed again after the exact pin was added.
- `bun run test:didit` — 22/22 passed.
- `bun run test:didit-webhook` — 15/15 passed.
- `bun run build` — exit code 0; Next.js compiled, type validation completed, and 31/31 static pages were generated under Node `24.20.0`.
- `bun run build:worker` — exit code 0; `dist/worker.js` 587.1 KB.
- `git diff --check` — passed.

The build still emits numerous existing ESLint warnings (object-injection static-analysis warnings, React hook dependency warnings, and `<img>` optimisation warnings). A successful build is not the same as zero security findings.

The financial integration suite against a disposable hosted Supabase project remains unrun. Local PostgreSQL rehearsals and mocked signers do not replace hosted integration tests or live signer attestations.

## 4. Live external release blockers — unchanged

- **Render:** production still tracks `main` on the Free plan, one instance, with no configured health-check path. The candidate changes are not live.
- **Custody:** the service-level environment inventory still lacks `CUSTODY_SIGNER_ENDPOINT`, `CUSTODY_SIGNER_HMAC_SECRET`, `CUSTODY_SIGNER_KEY_ID`, and `CUSTODY_KMS_KEK_ID`. No actual HSM/KMS/MPC provider has been attested or exercised.
- **KYT:** `KYT_SCREENING_API_KEY` is absent from the service-level inventory, but this is not by itself a blocker for low-volume address screening: PublicAML states that `/v2/enrich` is free, production-usable and does not require a key; a free key can increase throughput. The current official API catalogue also documents `/v1/tx-enrich` for transaction-risk verdicts. However, the repository adapter marks that endpoint as deprecated, earlier live sample verification produced a transaction response with warnings (correctly rejected by the adapter), and PublicAML does not document Litecoin KYT coverage. Confirm endpoint support/sunset and obtain complete warning-free transaction tests across each enabled chain before releasing on-chain screening. PublicAML's terms say results can be incomplete or delayed and are informational signals, not a substitute for a regulated compliance programme.
- **Didit:** the live application remains named `Gogoanim`; website, login, redirect, terms and privacy metadata remain blank. The live KYC+AML workflow returns all feature data (`response_attributes=null`), its webhook is disabled with zero deliveries, and the app has no compliance profile. The workflow price is USD 0.65/session and the organization had USD 10 monthly credit at the time of read-only inspection. These provider settings were not modified.
- **Supabase:** production has 339 applied migration rows; the candidate contains 643 timestamped migration files. The new GCRA and policy-consolidation migrations remain unapplied. The project advisor still reports leaked-password protection disabled and insufficient MFA options.
- **Operations and legal:** no verified production backup/restore drill, dedicated worker and commercial scaling posture, independent TRON secondary RPC, or legal/compliance launch sign-off was evidenced.

No production deployment, migration, credential mutation, webhook activation, financial control change, wallet provisioning, transaction broadcast or customer-fund operation occurred during this Stage 4 pass.

## 5. Release decision

**NOT READY for commercial customer funds.** The local code hardening remains useful, and the runtime/KMS-label defects above are corrected in the candidate working tree, but custody, KYT, Didit, database, operational and legal gates still prevent safe commercial activation.
