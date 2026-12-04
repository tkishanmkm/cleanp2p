# Step 59 — Supabase cron endpoint rate-limiting design review

Date: 2026-12-04  
Scope: `tkishanmkm/cleanp2p`, production Supabase Edge Function ingress only. This is a design and regression-evidence step; it does not deploy or modify production.

## Findings

- `wallet-cron-runner` and `market-price-runner` both have `verify_jwt=false`; their custom `x-wayones-cron-token` check is the application authentication boundary. Both enforce POST, a fixed task, a bounded JSON body, and token length 32–256 before calling the service-role-only `validate_wallet_cron_token` RPC.
- The two handlers have no shared, cross-isolate request limiter or bounded invalid-token attempt counter. A syntactically valid invalid token therefore still causes a service-role RPC call.
- Repository inspection found no Upstash/Redis client, shared rate-limit store, or configured rate-limit integration. Deno is not installed in the audit worktree, so Edge Runtime type-check/serve tests cannot be run locally here.
- Supabase's published Edge Function rate-limiting example uses Redis and specifically points to Upstash's HTTP/REST client for serverless use. Supabase's documented recursive/nested function-call limits are not an inbound per-endpoint request limiter; they do not mitigate repeated direct requests to these public function URLs. References: https://supabase.com/docs/guides/functions/examples/rate-limiting and https://supabase.com/docs/guides/functions/recursive-functions.

## Security decision

Do not add a process-local in-memory counter: Edge Function isolates can scale/restart independently, so such a counter cannot provide a dependable shared limit. Do not key a limiter from arbitrary caller-supplied `x-forwarded-for`, `x-real-ip`, or similar headers; a spoofable identity would let an attacker evade or poison the quota. Do not add a single global pre-authentication quota that an unauthenticated caller could exhaust to deny the legitimate five-minute cron schedules.

A production-safe mitigation needs a trusted client identity at the gateway plus a shared atomic limiter, or a provider-enforced ingress rule. Supabase's documented Redis pattern is a viable candidate, but no Redis/Upstash integration is present or approved in this repo. Introducing it requires an explicit provider/secret setup and a reviewed per-function policy that cannot let invalid traffic consume the scheduled workers' reserved quota. A database-backed limiter would require new reviewed schema/RPC migration work; that is not safe to apply while the production/staging migration lineage and missing source files recorded in Steps 56 remain unresolved.

## Required follow-up before closure

1. Select and approve a shared limiter/provider or verified gateway-level ingress control.
2. Verify the source-IP/identity field is supplied by trusted infrastructure and cannot be overridden by the caller; otherwise use a different provider-enforced identity.
3. Use separate keys/quotas for each function and reserve capacity for the known five-minute scheduled invocations. Invalid traffic must be throttled before the expensive service-role token-validation RPC.
4. Return `429` with a bounded `Retry-After`; fail closed if the limiter is unavailable without disabling or starving the legitimate scheduled invocation path.
5. Test concurrency across independent isolates, spoofed identity headers, distributed invalid-token floods, limiter outage, valid cron calls at schedule boundaries, and both function-specific quotas.
6. Deploy only after local Edge Runtime tests and a reviewed production change window; verify successful cron runs and no financial worker activation.

## Validation and outcome

- `node --test tests/supabase-wallet-cron-runner-contract.test.mjs tests/market-price-runner-contract.test.mjs`: **12/12 PASS**.
- `git diff --check`: required before commit.
- Deno CLI unavailable; no Edge Runtime integration test is claimed.
- No source handler was changed, no dependency or external service was added, no secret values were read, no database writes/migrations were run, and no Edge Function was invoked or deployed.

**Status:** design review complete; rate limiting remains an explicit OPEN production-hardening item. Do not mark the cron endpoints fully hardened. Existing financial controls remain fail-closed.
