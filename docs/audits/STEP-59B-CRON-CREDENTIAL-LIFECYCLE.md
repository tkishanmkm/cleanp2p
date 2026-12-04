# Step 59B — Supabase cron credential lifecycle and rotation audit

Date: 2026-12-04  
Scope: read-only production inspection and local migration/handler contract tests. No credential rotation was performed.

## Production observations

- `internal.wallet_cron_auth` contains one active singleton row. Its `vault_secret_id` matches the Vault row named `wayones_wallet_cron_token`; the stored `rotated_at` is NULL. The token hash and decrypted Vault value were not read.
- Vault contains metadata rows for `wayones_wallet_cron_token`, `wayones_wallet_cron_apikey`, and `wayones_project_url`. Only names, IDs, and timestamps were inspected. The token row and auth row were created during the same bootstrap window; their timestamps are not identical, which is not treated as a mismatch.
- Both active Supabase Cron jobs read `wayones_wallet_cron_token` dynamically from `vault.decrypted_secrets` at execution time: `wayones-wallet-readonly-reconciliation` and `wayones-market-price-update`. Both are active on their expected five-minute schedules.
- Both Edge Function handlers call the same `validate_wallet_cron_token(p_token)` RPC. The validator has no task/endpoint argument, so the same credential authorizes both the read-only wallet reconciliation endpoint and the market-price update endpoint. This is broader than the bootstrap migration's token description, which says the credential authorizes only wallet reconciliation.
- No token-rotation function or application rotation workflow exists in the repository. The `rotated_at` column is present but no source path updates it. Vault exposes `update_secret(uuid,text,text,text,uuid)`; its inspected implementation updates the existing secret row in place, preserving its ID. `service_role` and `postgres` can execute it; `anon` and `authenticated` cannot. No privilege change was made.

## Safe rotation design (not executed)

The Vault update and `internal.wallet_cron_auth.token_hash`/`rotated_at` update should be committed in one PostgreSQL transaction using the existing Vault secret ID. Generate a fresh cryptographically random 256-bit token inside a trusted operator-controlled transaction; call `vault.update_secret` for the existing Vault row; update the SHA-256 digest of the exact UTF-8 token bytes and set `rotated_at`; verify the secret ID still matches and the hash length is 32 bytes; commit atomically. Do not emit the token, hash, or decrypted value in SQL results, logs, shell history, or chat. Since both Cron jobs read the Vault secret at invocation time and both handlers validate against the same database hash, an atomic transaction avoids a deliberate split-secret interval. A rehearsed rollback and a post-commit scheduled-run verification are required before calling rotation successful.

## Hardening decisions

1. Decide whether market-price refresh should have its own independent credential and hash, rather than sharing the wallet reconciliation token. If split, give each function a task-bound validator and distinct Vault secret; do not rely only on the JSON task name as credential scope.
2. Add a reviewed operator-only rotation runbook or narrowly scoped rotation RPC. Never expose secret material to browser roles or ordinary application logs.
3. Add a credential age/rotation alert based on metadata only; the current `rotated_at` NULL means no rotation event is recorded, not proof that the token is compromised.
4. Coordinate rotation with the still-open shared rate-limiting design from Step 59. A rotated credential does not substitute for ingress throttling.

## Validation and limits

- `node --test tests/supabase-wallet-cron-migrations.test.mjs tests/supabase-wallet-cron-runner-contract.test.mjs tests/market-price-runner-contract.test.mjs`: **17/17 PASS**.
- Production queries were SELECT-only and restricted to metadata, function definitions, grants, and cron job configuration. No secret values, token hashes, customer rows, or financial rows were read.
- No Vault secret was created/updated/deleted; no token was generated; no database writes, migrations, cron changes, Edge Function invocations, or deployments occurred.

**Status:** credential metadata and current dual-endpoint scope verified. Rotation procedure and endpoint credential separation remain OPEN until rehearsed and approved. Financial operations remain fail-closed.
