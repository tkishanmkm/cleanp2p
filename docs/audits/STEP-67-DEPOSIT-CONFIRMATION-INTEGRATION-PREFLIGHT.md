# Step 67 — Deposit confirmation integration preflight

Date: 2026-12-04

## Scope and method

Read-only inspection of the Supabase projects connected to this workspace and the current main source. Project identifiers were selected from the connected Supabase project list:

- Production: eaiwgfxoiwxepinvcykg (paxonesflows)
- Staging: tazvjyrdondcrdrkggqe (cleanp2p-staging)

Only migration metadata, extension/function metadata, table/column catalog, Cron job metadata, Vault secret names, and the readiness function definition were inspected. No decrypted Vault values, signing keys, token hashes, customer rows, or financial records were queried.

## Staging result: not schema-matched

Staging is ACTIVE_HEALTHY, PostgreSQL 17.11, but its migration history contains only five entries, ending with the Step 51 withdrawal ACL migrations from 2026-11-29. The public.onchain_deposits table exists, but it does not have:

- confirmation_worker_id
- confirmation_lease_expires_at
- output_index

The prerequisite public.claim_pending_deposit_confirmations function and the newer public.get_wallet_custody_runtime_readiness() function are absent. Staging has no active cron.job entries and none of the checked confirmation-dispatch Vault secret names exist.

Installed extension versions include pg_cron 1.6.4, pg_net 0.20.4, supabase_vault 0.3.1, and pgcrypto 1.3. Its catalog exposes extensions.hmac(bytea, bytea, text) and net.http_post(url, body, params, headers, timeout_milliseconds). These capabilities do not make the staging schema migration-ready: the required application tables/functions and migration lineage are missing.

Decision: do not apply the Step 65/66 migrations to staging. The health migration's preflight is expected to reject this incomplete lease schema.

## Production result: schema prerequisites present, dispatch not installed

Production is ACTIVE_HEALTHY, PostgreSQL 17.6. Its live catalog contains:

- public.onchain_deposits.output_index
- public.onchain_deposits.confirmation_worker_id
- public.onchain_deposits.confirmation_lease_expires_at
- public.get_wallet_custody_runtime_readiness()
- pg_cron, pg_net, Vault, and extensions.hmac(bytea, bytea, text)

The current Cron inventory includes the read-only wallet reconciliation job but no wayones-deposit-confirmation-worker job. The following new-dispatch objects are absent:

- public.verify_deposit_confirmation_worker_signature(...)
- public.get_deposit_confirmation_worker_health()

Vault metadata confirms the existing wayones_project_url and wayones_wallet_cron_token names. The new wayones_app_base_url and wayones_deposit_confirmation_worker_token names are not present. Only names were checked; no secret contents or hashes were read.

Decision: production has the required database lineage for the reviewed new migrations, but they have not been applied. Before scheduling, the app origin must be added to Vault and the new route must be deployed and smoke-tested in a non-financial mode. Do not enable deposit credit, sweeps, or withdrawals as part of this preflight.

## pg_net credential exposure finding and hardening

Supabase documents that pg_net queues outbound request headers while requests await dispatch. Therefore a raw worker token in an HTTP header would unnecessarily expose that token to database-side queue inspection during that interval.

The Step 65 dispatch source was hardened before any database application:

- Cron now sends a timestamp, a unique request UUID, and an HMAC-SHA256 signature.
- The HMAC key remains in Vault; the raw key is not placed in pg_net request headers.
- The database validator enforces a 120-second timestamp window.
- A private, one-time request-ID table rejects duplicate/replayed requests and prunes records older than one day.
- The endpoint remains POST-only and fails closed when validation cannot run.

The database catalog confirmed the HMAC and HTTP function signatures on both projects. No live request was sent.

## Outstanding deployment gates

1. Bring staging migration lineage/schema to the current application contract; do not skip prerequisite migrations or force this health migration onto the old schema.
2. Configure wayones_app_base_url in Vault with the approved production HTTPS app origin.
3. Deploy the route commit and verify GET returns 405, an unsigned POST returns 401, and a signed test request is accepted exactly once without running real financial credits.
4. Apply the migrations only after the above gates and an explicit production migration review.
5. Confirm Cron run history and aggregate health metrics before considering deposits ready.

## Changes in this step

- Updated the un-applied confirmation-dispatch migration and route to use signed timestamped requests with replay protection.
- Updated route/migration contract tests.
- Added this read-only integration preflight report.

No Supabase migrations were applied, no Vault secret values were created or read, no Cron jobs were changed, no financial worker was invoked, and no production or staging configuration was modified. Vault secret names were inspected as metadata only.


## Additional default-off financial approval gate

The integration review found that a direct route invocation would call the confirmation worker without evaluating its existing two-part feature flag. This could have bypassed the intended default-off worker configuration once the Cron job was activated.

The source is now additionally guarded in two places:

- The HTTP route returns 423 and does not run the worker unless both WAYONES_WORKER_ENABLE_DEPOSIT_CONFIRMATIONS and WAYONES_WORKER_DEPOSIT_CREDIT_APPROVED evaluate to true (case-insensitive after trimming).
- The worker itself performs the same check before claiming any pending deposit, protecting non-route callers such as the optional interval runner.

The Supabase Cron job is now created or updated as inactive (active = false). The readiness function intentionally continues to report the inactive schedule as missing until an operator explicitly activates it after the separate approvals and smoke tests. Merely applying the migrations will not start deposit credits.
