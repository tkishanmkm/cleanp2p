# Step 88 - Confirmation dispatch observability contract review (2026-12-05)

## Scope

Static review of the main-branch confirmation dispatch migration, API route and dispatch/scheduler regression tests. Ran focused Node tests without installing dependencies. No database, Vault, Cron, branch, deployment or financial state was changed.

## Confirmed contracts

- Supabase Cron is intended to invoke `/api/workers/confirmations` using timestamped HMAC headers and a request ID; the raw Vault credential is not sent.
- The API route accepts signed POST only, checks the exact task/request payload, calls the service-only verifier RPC, and fails closed if the RPC is absent or errors.
- Deposit confirmation feature flag is checked before `runConfirmationsWorker()`; disabled state returns HTTP 423.
- Worker response is aggregate-only and omits deposit IDs, addresses and transaction hashes.
- The migration explicitly installs the Cron job inactive.
- The read-only reconciliation schedule is isolated from deposit confirmation.

## Focused tests

Command:
```powershell
node --test tests/deposit-confirmation-worker-dispatch.test.mjs tests/deposit-confirmation-scheduler-isolation.test.mjs
```
Result: 9/9 passed.

## Remaining observability defect

The hosted production pg_net catalog reports `net.http_post(...)` returning a bigint request identifier. The current dispatch migration calls it using `PERFORM`, discarding that identifier. As a result, after a request is enqueued, there is no durable application-level correlation key connecting:
- the generated HMAC `request_id`,
- the pg_net request queue identifier,
- the eventual `net._http_response` status/body/error, and
- the corresponding Cron invocation.

The asynchronous HTTP response can arrive after the Cron SQL command has finished. Therefore, Cron job-run success alone cannot prove the HTTP endpoint returned 2xx. Synchronous enqueue exceptions should surface as Cron failures, but asynchronous HTTP errors need separate response correlation and alerting. This is an observability gap; it does not prove current requests are failing.

## Safe remediation design to test on a disposable branch

Before the dispatch migration is production-applied:
1. Capture `net.http_post`'s returned bigint in a local variable.
2. Persist only minimal non-secret correlation metadata in a private, service/postgres-only dispatch ledger: generated request UUID, pg_net request bigint, enqueue timestamp, and bounded status fields.
3. Add a bounded, idempotent collector that joins the ledger to the exact pg_net response relation and records HTTP status / transport error without retaining response bodies or request headers.
4. Define retention and alert thresholds for missing responses, non-2xx responses, queue backlog and stale pending rows.
5. Add SQL rehearsal tests for successful response, non-2xx response, transport error, response not yet available, duplicate collector execution and retention.
6. Preserve inactive Cron and feature-flag-off state during all tests.

Do not assume the response relation's columns or JSON shape: the installed pg_net version is 0.20.4, so inspect the exact branch catalog and extension definition before writing the collector. Do not persist response bodies, signed headers, Vault values, user IDs, deposit IDs, wallet addresses or transaction hashes.

## Environment/cost gate

Supabase quoted a development branch under Paxones organization at USD $0.01344/hour (approximately $9.81 for 30 days of continuous runtime). The quote has been shown to the user. No branch has been created. Explicit user agreement to this nonzero cost is still required before branch creation.

## Decision

Static code contracts pass, but actual pg_net request/response integration remains unverified. Do not apply the dispatch migration to production, create or activate the confirmation Cron job, or enable deposit confirmations. Continue only with local/static work until a branch is explicitly approved or a no-cost equivalent is available.
