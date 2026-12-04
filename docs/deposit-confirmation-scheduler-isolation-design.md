# Deposit confirmation scheduler isolation design

Status: implemented in the migration source, but the Supabase Cron job is deliberately installed inactive. This document describes the current `main` contract; it is not authorization to activate deposit crediting.
Date reviewed: 2026-12-05

## Dispatch boundary

The dedicated Supabase Database Cron job `wayones-deposit-confirmation-worker` dispatches a fixed POST to `/api/workers/confirmations`. It is separate from `wallet-cron-runner`, which remains restricted to `read_only_reconciliation`. Do not reuse that runner's credentials, lease, task allowlist, or run history.

The source migration is `supabase/migrations/20261204180000_secure_deposit_confirmation_worker_dispatch.sql`. It creates a dedicated 256-bit worker token in Supabase Vault, stores only its SHA-256 hash and Vault secret ID in a private internal table, and installs the schedule with `active = FALSE`. The schedule cadence is one minute and the HTTP timeout is 55 seconds. A live schedule state must be checked from the target database; migration source alone does not prove activation or runtime health.

## Request authentication and replay protection

At each dispatch, the Cron command reads `wayones_app_base_url` and `wayones_deposit_confirmation_worker_token` from Vault. It creates a timestamp and fresh UUID request ID, signs `timestamp.request_id.deposit_confirmation` using HMAC-SHA256, and sends only the signature plus timestamp and request ID in dedicated headers. The raw token is not sent in the HTTP request and is not embedded in the URL, SQL command literal, or request body.

The body is exactly `{ "task": "deposit_confirmation", "request_id": "<uuid>" }`. The application route rejects GET with HTTP 405. POST validates the header formats, exact body shape, fixed task, and matching request ID, then calls the service-role-only `verify_deposit_confirmation_worker_signature` RPC. The database verifier checks a 120-second timestamp window, verifies the Vault token against its stored hash, compares the HMAC in constant time, and consumes each request ID once. Invalid configuration, missing RPC, and verification errors fail closed.

## Financial execution gates

Successful request authentication does not authorize financial execution. The application route also requires the deposit-confirmation worker feature approval resolved by `resolveWorkerFeatureFlags`. The underlying worker's bounded row claims, owner-token leases, lease-fenced credit RPC, transaction-output idempotency, and finality evidence remain mandatory. Cron delivery is at-least-once; it must not be treated as exactly-once execution.

The existing read-only wallet Cron runner must not be broadened to perform balance crediting. Do not enable the confirmation job or either financial approval flag as part of a documentation or test change.

## Operational preflight before activation

- Confirm the production application origin through approved deployment configuration and verify the corresponding Vault secret without displaying its value. Do not read or request `Paxones.env`.
- Verify the deployed application contains the HMAC-authenticated POST route and the deployed database contains the matching verifier RPC, Vault record, grants, and replay table.
- Verify the job name, command, cadence, and inactive state directly in `cron.job`; inspect recent `cron.job_run_details` and retained `net._http_response` data only as needed, avoiding secrets and sensitive response payloads.
- Keep all deposit-credit approval flags disabled during harmless dispatch testing. An authentication failure or disabled response is not evidence of successful financial processing.
- Complete a schema-matched disposable multi-session rehearsal for concurrent dispatch, request-ID replay rejection, timestamp expiry, lease expiry/retry, idempotent credit, and worker crash recovery.
- Require explicit operational approval before activating the Cron job or enabling either financial approval flag. Scheduling and authentication alone must never activate balance credits.

## Rollback

Deactivate or unschedule only `wayones-deposit-confirmation-worker`. Rotate or remove only its dedicated Vault credential after confirming no active request depends on it. Do not alter the read-only reconciliation schedule, shared worker credentials, or unrelated custody objects.

## Current blockers

Production activation state and end-to-end scheduled dispatch health must be rechecked when activation is explicitly considered. Production RPC parity and a schema-matched multi-session worker lease/retry rehearsal remain separate verification requirements. No activation, deposit credit, financial mutation, or worker enablement is implied by this design.