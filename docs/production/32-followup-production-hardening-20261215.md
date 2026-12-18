# WAYONES follow-up production hardening â€” 15 December 2026

Repository: `tkishanmkm/cleanp2p`
Release branch: `wayones/production-hardening-20261215`

## Changes applied in this follow-up

1. **Truthful AML and identity copy.** Replaced blanket claims of strict FATF/OFAC/global compliance with a risk-based, service- and jurisdiction-dependent disclosure in 11 localized policy files. Updated the identity-verification descriptions in all 11 locales that contain that text so an identity verification no longer claims certification under international AML regulations. Added `tests/aml-copy-truthfulness.test.mjs`.
2. **Production software-signing block.** Added a fail-closed guard in `src/lib/security/custody-vault.ts`. In `NODE_ENV=production`, the Vault accessor refuses to return the deposit HD mnemonic or any EVM/TRON/BTC/LTC private signing key. The guard rejects before issuing the Vault RPC. Public hot-wallet addresses and the TRON provider credential are not covered by this signing-material block. The error contains only the secret name and a stable code, never secret content.
3. **Regression coverage and operator guidance.** Expanded `tests/custody-vault-integration.test.ts` to verify production cannot retrieve exportable signing material and updated `.env.example` to state that Supabase Vault storage alone is not a non-exportable signer.

The targeted validation completed for this follow-up:
- AML/identity disclosure tests: 2 passed, 0 failed.
- Custody Vault integration tests: 10 passed, 0 failed.

## Why the custody guard is required

Supabase Vault encrypts stored values, but the current application calls a service-role RPC that returns decrypted signing material into the application process. Current EVM/TRON/UTXO signer paths then use those private-key strings to sign locally. That is not a non-exportable HSM/KMS/MPC signer model. This branch now prevents those exports in production until a remote non-exportable signer has been integrated and attested. Consequently, production sweep, hot-wallet and withdrawal signing will fail closed; this is intentional until the signer migration is finished.

Do not set a software-signing bypass or reintroduce direct secret reads. The next architecture step must replace each EVM, TRON, BTC and LTC signing path with a vetted remote signer, prove key/address binding and recovery/rotation procedures, and run isolated testnet signing/broadcast tests.

## Fresh live project observations

Read-only checks were performed against Supabase project `eaiwgfxoiwxepinvcykg` and Render service `srv-dc1eip942hec73a581n0`:

- Supabase's health advisor completed with no current health findings.
- Auth advisories still report insufficient MFA options and leaked-password protection disabled.
- The security advisor reports 10 authenticated-callable SECURITY DEFINER functions. The remaining nine were individually reviewed against live source/ACL fingerprints in `29-authenticated-rpc-review-remaining-nine-20261215.md`; the trade initiation function had already received its targeted identity/account-hold hardening. Do not revoke these authenticated grants indiscriminately: the RPCs are part of intended customer workflows and have source-bound authorization checks.
- The performance advisor reports 14 tables with multiple permissive authenticated SELECT policies and 108 unused-index findings (informational). These need query/policy-specific review; dropping indexes or merging policies without understanding owner/public/admin read semantics risks regressions.
- Render still points to `main`, auto-deploys commits, and is on the Free plan. The live deployment remains `445458fd1e053df2b6eb1213ad93d636576ac539`; this release branch has not been deployed.
- The Render key-name-only environment inventory includes legacy-looking wallet mnemonic/private-key variable names. Values were not read. The release source does not treat Render key-name presence as proof of secure custody, and this follow-up guard protects only the release-branch code until it is deployed.

No production secret values, financial rows, wallets, balances, provider credentials, or signing material were read or changed. No financial worker, cron dispatch, chain broadcast, balance operation, or deployment was run.

## Launch blockers that remain external or require additional implementation

1. A production non-exportable signer (remote KMS/HSM/MPC or a qualified custody provider) integrated for all four signing families and HD deposit sweep lifecycle. Current release branch intentionally blocks raw production signing keys.
2. A supported on-chain address/transaction sanctions and exposure-screening provider integrated and enforced before deposit credit and withdrawal approval/broadcast. Didit person-level AML is not a substitute for chain screening.
3. Didit live onboarding: registered app URLs, legally reviewed region-specific workflow with the required features, funded account, Render API/workflow/webhook configuration, signed webhook delivery, and verified end-to-end callbacks. Keep the KYC disable gate until all are proven.
4. Production wallet/address/custody readiness: canonical wallets and assets, owned active deposit-address registry, validated xpub fixtures, hot-wallet configuration through the approved signer, and authenticated deposit-confirmation Cron. Do not reactivate legacy orphan addresses or write placeholder rows.
5. Network configuration: production lacks `public.asset_networks`, so per-network deposit/withdrawal parameters cannot be treated as active/verified. Create and rehearse a source-matching migration against a disposable, schema-equivalent database before any production application.
6. Database-backed financial E2E: the current staging project is not schema-equivalent; obtain a disposable database matching production's applied schema/migration ledger, then run isolated EVM/TRON/BTC/LTC testnet fixtures and concurrency/replay tests.
7. Auth configuration: enable appropriate MFA factors and resolve the leaked-password protection advisory through supported Supabase Auth plan/settings. No SMS factor or paid upgrade was purchased or enabled.
8. Commercial operations: move the Render service and Supabase project to an appropriate paid plan with backups/PITR, monitored capacity, alerts, recovery objectives, and a written incident/key-rotation plan.

## Release disposition

The source/UI/test hardening work is useful, but WAYONES is **not ready to accept or move customer funds**. Keep deposit credit, sweeping, withdrawal, broadcast and dispute settlement approval gates closed. Do not merge or deploy this branch as a commercial funds-enabled launch until the blockers above are independently completed and verified.


## Additional deposit-credit release gate

The confirmation daemon and signed HTTP/Cron route share `resolveWorkerFeatureFlags`. In this release, `PRODUCTION_ONCHAIN_SCREENING_ADAPTER_RELEASED` is deliberately `false`; the production `depositConfirmations` capability therefore remains false even if both `WAYONES_WORKER_ENABLE_DEPOSIT_CONFIRMATIONS` and `WAYONES_WORKER_DEPOSIT_CREDIT_APPROVED` are true. Pending candidate ingestion remains a separate non-crediting function. The signed confirmation route returns a clear 423 disabled response before calling the credit worker. This hard stop may be removed only in a later release that includes a real provider adapter, fail-closed screening/timeout/retry/false-positive tests, and operations attestation.

## Latest branch validation

- `bun run typecheck`: passed.
- `bun run build:worker`: passed (472.3 KB bundle).
- `bun run build`: passed; all 33 static pages generated. Existing ESLint advisory warnings remain for object-injection heuristics, unsafe-regex heuristics, hook dependencies, and unoptimized images.
- Localization suite: 62 tests passed across the four language/layout suites (34 + 18 + 8 + 2).
- Playwright UI E2E: 15/15 passed using the local mocked app/Supabase server, in 3.4 minutes. The app log included expected fail-closed errors for missing privileged service configuration and unavailable platform/emergency state; tests were not connected to production and did not exercise real settlement.
- Production-hardening focused suite now includes the custody Vault, worker-config, AML/identity, and confirmation-route gate contracts.

The final `bun run test:production-hardening` run passed **33/33** checks: 19 TypeScript custody/worker tests, 11 AML/confirmation-route contracts, and 3 production funds-release interlock contracts.


## Unified production financial release interlock

`src/lib/security/production-funds-readiness.ts` is now the source-controlled release capability registry. In this branch, both `nonExportableSigner` and `onchainScreening` are explicitly false. Production cannot override them with environment variables. The same functions are consumed by the Vault private-key accessor, worker feature resolver and canonical withdrawal service. This closes the request-reservation edge case: production withdrawal requests are rejected before the service-role database client is created or any balance reservation/idempotency record can occur. Production sweep and withdrawal workers cannot start, and deposit confirmation cannot credit balances. Read-only health/price/ingestion capabilities remain independently gated. The registry must be changed only after real integrations and evidence are merged, not by changing environment values.

Final unified-gate build: un run typecheck, un run build:worker (472.3 KB), and un run build all passed; Next.js generated all 33 static pages.