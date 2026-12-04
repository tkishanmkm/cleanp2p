# Step 60 — application worker endpoint credential-scope audit

Date: 2026-12-04  
Scope: static source review of the CleanP2P Next.js worker/cron route surface and regression tests. This does not establish which endpoints are currently scheduled or reachable in the deployed Render service.

## Positive controls

- `src/lib/security/worker-auth.ts` rejects empty/placeholder/whitespace-bearing secrets and requires at least 32 UTF-8 bytes. Comparisons use Node `crypto.timingSafeEqual` after equal-length checks.
- Shared worker authentication reads Bearer and configured headers; first-party route inventory contains no `checkQueryParam: true` use. `tests/worker-auth-no-query-secrets.test.mjs` confirms the covered route set does not accept URL query credentials.
- Wallet provisioning, gas-oracle, chain-ingest, account-cleanup, and trade-expiry have dedicated secret names in their route/config contracts. `.env.example` contains blank values only; `.env` and `.env.*` are ignored; no tracked `.env` or private-key/certificate file was found.
- The retired legacy withdrawal processor routes authenticate and return 410 without dispatch/sign/broadcast side effects. Canonical withdrawal dispatch delegates to the lease-aware worker.

## Findings requiring remediation

1. Credential aliases remain shared across financial worker routes. The canonical withdrawal dispatch route accepts `WORKER_SECRET`, `CRON_SECRET`, `CRON_SECRET_KEY`, and `WITHDRAWAL_WORKER_SECRET`. The `/api/workers/withdrawals` compatibility route accepts the same set. The deposit sweep and confirmation routes accept overlapping cron/deposit-worker aliases. This creates a broader credential blast radius than service-specific credentials.
2. `src/app/api/cron/sweeper/route.ts` is an active source-level entry point: GET authenticates using `CRON_SECRET_KEY`, `CRON_SECRET`, or `WORKER_SECRET`, then runs market-price refresh and `runDepositSweeper()`. `src/app/api/workers/deposit-sweep/route.ts` also executes `runDepositSweeper()` on GET using cron/deposit worker aliases; its POST alone returns 410. These are distinct from the Supabase-managed read-only wallet cron audited in Steps 57–59. Source presence does not prove a live Render scheduler invokes them, but they are potentially active financial execution surfaces if deployed and enabled.
3. `src/app/api/workers/confirmations/route.ts` accepts the same cron/deposit worker aliases and invokes `runConfirmationsWorker()`. The separate Supabase Edge Function cron inventory did not include this Next.js route; no claim is made about an external scheduler.
4. The existing secret hygiene report documents local credential aliases sharing values and missing dedicated encryption/provisioning keys, but deployed Render environment names/presence still cannot be read through the available read-only metadata interface. Do not infer deployed state from local files; the local `Paxones.env` was not accessed.

## Safety decision

Do not remove compatibility aliases or disable the GET routes in this documentation-only step. Doing so without an approved inventory of deployed Render environment keys and external schedules could break operations or leave a stale scheduler retrying. Before changing route credentials, enumerate all deployed scheduler callers, provision independent high-entropy secrets in the approved secret store, migrate callers and handlers in a coordinated window, verify the new credential paths, then revoke old aliases. Until then, keep the global financial kill switch and worker feature approvals closed; do not treat route authentication as proof that financial execution is disabled.

## Validation

- `node --test tests/internal-service-secret-boundaries-step84.test.mjs tests/worker-auth-no-query-secrets.test.mjs tests/legacy-withdrawal-worker-disabled.test.mjs tests/legacy-withdrawal-dispatch-disabled.test.mjs tests/withdrawal-dispatch-method-safety.test.mjs`: **14/14 PASS**.
- An additional direct `node --test` attempt including `tests/worker-auth-deposit-routes.test.ts` could not load the TypeScript source module under plain Node (`ERR_MODULE_NOT_FOUND`); this TS test is not counted as passing or failing product behavior. No TS runner was installed.
- `git diff --check`: PASS. No code, environment, secret, database, schedule, or deployment changes.

**Status:** source-level route/credential scope audit complete. Shared aliases and potentially active Next.js sweeper entry points remain OPEN pending deployed scheduler inventory and coordinated secret rotation. Financial operations remain fail-closed.
