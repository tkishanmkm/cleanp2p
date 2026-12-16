# WAYONES legacy deposit-ingestion feature-gate hardening — 16 December 2026

Repository: tkishanmkm/cleanp2p
Release branch: wayones/production-hardening-20261215

## Finding and change

A source audit of every route invoking `runDepositIngestion()` found two compatibility endpoints that authenticated the worker credential but did not consult the centralized opt-in gate:

- `src/app/api/workers/deposit-worker/route.ts`
- `src/app/api/workers/deposit-listener/route.ts`

Although these endpoints only register pending deposit candidates and do not credit balances, leaving them outside the shared release switch created inconsistent behavior across cron, internal, and legacy ingestion entrypoints.

Both endpoints now:
1. Authenticate the configured deposit-worker credential first.
2. Require `resolveWorkerFeatureFlags(process.env).depositIngestion`.
3. Return HTTP 423 with `DEPOSIT_INGESTION_DISABLED` when the feature is closed.
4. Invoke the canonical ingestion scanner only after the gate passes.

The authorization behavior and scanner implementation were otherwise left unchanged. No direct credit, deposit confirmation, sweep, withdrawal, escrow settlement, wallet provisioning, database schema, or production secret behavior was changed.

## Regression coverage

Extended `tests/p2p-expiry-and-legacy-financial-entrypoint-gates.test.mjs` with a route-contract test for both compatibility endpoints. The test verifies worker authentication precedes the ingestion gate, the gate precedes the scanner invocation, and the disabled response is explicitly 423.

Consolidated `bun run test:production-hardening`: **43/43 passed**:
- Vault/custody and shared worker configuration: 19/19
- AML copy and deposit-confirmation/cron contracts: 11/11
- Production funds-release capability contracts: 3/3
- Legacy financial and deposit-ingestion route contracts: 10/10

## Build verification

- `bun run typecheck`: passed.
- `bun run build:worker`: passed; output bundle 472.5 KB.
- `bun run build`: passed; Next.js compiled and generated all 33 static pages.
- Existing advisory lint warnings remain (object-injection and unsafe-regex heuristics, React hook dependency advisories, and raw-image advisories). They did not fail the build and have not been represented as resolved.

These are local source, test, and build results. They are not live chain, testnet broadcast, provider, or production database settlement tests.

## Runtime and release safety

No production database rows, balances, wallet records, migration state, cron schedules, chain transactions, Render secret values, or production signing material were accessed or changed for this pass. The existing production financial feature flags remain fail-closed. The current Render process still runs its previously deployed `main` commit; branch changes are not live until a separately approved deployment.

The existing release PR remains draft and unmerged. Do not enable customer-fund operations until non-exportable signing/custody, on-chain sanctions and exposure screening, funded and verified identity onboarding, canonical production wallet/network configuration, schema-matched settlement/concurrency tests, and commercial operations readiness are independently complete.
