# WAYONES deposit-registration ingress release-gate hardening — 16 December 2026

Repository: tkishanmkm/cleanp2p  
Release branch: wayones/production-hardening-20261215

## Finding

A second ingress audit identified signed webhook and wallet API routes that could still register *pending* deposit candidates while the centralized deposit-ingestion feature flag was disabled. These routes do not independently credit balances; customer balance credit remains reserved for the separately gated chain-confirmation worker. Nevertheless, leaving pending registration active while ingestion was explicitly disabled made the production control inconsistent and allowed unneeded privileged DB traffic.

## Changes

Added the shared `resolveWorkerFeatureFlags(process.env).depositIngestion` gate to:

- `src/app/api/webhooks/deposit/route.ts` (also covers the plural `/api/webhooks/deposits` alias)
- `src/app/api/webhooks/alchemy/route.ts`
- `src/app/api/webhooks/blockcypher/route.ts`
- `src/app/api/webhooks/litecoin/route.ts`
- `src/app/api/wallet/deposit/route.ts`

Each route authenticates or validates its signed webhook/worker credential first, then returns HTTP 423 with `DEPOSIT_INGESTION_DISABLED` when the central feature flag is closed. The new guard runs before privileged Supabase client creation, chain-provider queries, and `register_pending_deposit` calls.

The routes' signature algorithms, chain evidence validation, pending-registration RPC payloads, and balance-credit behavior were not changed. The alias is covered through the shared singular webhook route. This is a candidate-ingestion hold only, not a change to the separately gated deposit-credit worker.

## Regression coverage

Extended `tests/p2p-expiry-and-legacy-financial-entrypoint-gates.test.mjs` to statically verify authentication/signature check before the feature gate and the gate before privileged DB client creation and pending registration across all five routes. The test also verifies the plural webhook alias points to the guarded shared implementation.

## Safety and scope

No production balances, deposits, wallet records, secrets, database schema, migrations, webhook provider settings, chain transactions, cron schedules, or Render deployment were changed. The production feature flag remains false. These results are local source-level regression checks, not live webhook/provider callbacks, testnet broadcasts, or database settlement evidence.


## Validation result

- Consolidated `bun run test:production-hardening`: **44/44 passed**.
  - Vault custody and worker config: 19/19.
  - AML, deposit-confirmation and Cron contracts: 11/11.
  - Production funds-release capability contracts: 3/3.
  - Legacy financial and deposit-ingress entrypoint contracts: 11/11.
- `bun run typecheck`: passed.
- `bun run build:worker`: passed (472.5 KB).
- `bun run build`: passed; Next.js compiled and generated all 33 static pages.
- Existing advisory lint warnings remain for object-injection heuristics, unsafe-regex heuristics, React hook dependencies and image optimization. They did not fail the build and are not marked resolved.

This verification uses local source tests and builds. It does not represent live chain, testnet, provider or production DB settlement tests.
