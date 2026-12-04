# Step 83 - Confirmation worker and HTTP integration audit (2026-12-05)

## Scope and result

Audited the current `main` confirmation HTTP route, confirmation worker, provider-evidence helpers, HMAC dispatch migration, approval gate, lease contract, and scheduler-isolation tests. No production or staging configuration was changed.

Focused Node regression run:
- `confirmation-worker-chain-verification`: 7 assertions passed.
- `deposit-confirmation-worker-lease-migration`: 3 passed.
- `confirmation-worker-credit-rpc-response`: 3 passed.
- HTTP method, HMAC dispatch, approval gate, health, and scheduler isolation: 19 passed.
- Total: **32/32 passed**.

## Verified safeguards

- The route is POST-only; the GET path is non-executing and returns 405.
- The POST body is constrained to the exact fixed task and request ID; signature headers are format-checked.
- The database verifier is responsible for HMAC validation, timestamp freshness and one-time request-ID consumption. The route fails closed if the verifier is unavailable.
- The route separately checks worker approval; the worker checks approval again before claiming deposits.
- Chain verification checks exact transaction/output/event identity, canonical block evidence, network chain ID and fixed confirmation thresholds before the credit RPC.
- The worker claims bounded rows using owner-token leases and uses the lease-fenced credit wrapper. Provider-unavailable and invalid-evidence paths do not call the credit RPC and release the lease for retry.
- The confirmation Cron migration creates the job inactive and uses dedicated Vault HMAC material. The read-only wallet Cron runner remains isolated.
- HTTP responses disable caching and health output is aggregate-only.

## Release blocker found

The EVM path in `src/jobs/confirmationsWorker.ts` uses `Promise.all` over `getTransactionReceipt`, `getTransaction`, `getBlockNumber` and `getNetwork` without an explicit worker-side deadline. The canonical block lookup also lacks a deadline. Unlike the HTTP dispatch timeout, this does not bound the provider work inside the worker. A stalled provider can therefore keep a row lease occupied until lease expiry and may outlive the HTTP request.

The EVM transport deadline and cleanup behavior need a tested implementation. The current test suite is predominantly source-contract coverage; it does not simulate a stalled EVM provider, live RPC failure/recovery, HMAC replay against a running database, or a deployed Cron request. Do not interpret 32/32 as runtime integration proof.

## Operational status

- No production/staging SQL, RPC, Vault, Cron, feature-flag, deployment or financial state was changed.
- No secrets were read.
- No provider-backed worker invocation or customer credit occurred.
- Confirmation scheduling and deposit credit remain gated; withdrawals remain disabled and the global kill switch remains active.

## Next

Implement and test a bounded EVM provider request deadline with transport cleanup, including timeout -> no credit -> lease release -> later retry. Then extend deterministic worker integration tests for provider failures, invalid finality evidence and HMAC replay/expiry. Keep all production activation gates closed.
