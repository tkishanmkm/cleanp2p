# Step 84 - Deposit confirmation HMAC replay and expiry rehearsal (2026-12-05)

## Scope

Rehearsed the exact `public.verify_deposit_confirmation_worker_signature(TEXT, UUID, TEXT, TEXT)` function body extracted from `20261204180000_secure_deposit_confirmation_worker_dispatch.sql` in an isolated local PostgreSQL 17 database. The database used minimal Vault/auth/internal fixture schemas and a deterministic test-only signing key. This did not apply the complete Supabase migration or create/activate Cron.

## Runtime assertions

Result: `STEP84_HMAC_VALID_REPLAY_EXPIRY_AUTHZ_PASS`.

- Correct HMAC, exact `deposit_confirmation` task and current timestamp: accepted once.
- Exact duplicate request ID and signature: rejected; replay ledger remains one accepted request.
- Wrong HMAC: rejected.
- Wrong task: rejected.
- Timestamp 121 seconds in the future: rejected.
- Timestamp 121 seconds old: rejected.
- Vault secret digest mismatch against the stored private token hash: rejected.
- Inactive credential record: rejected.
- Authenticated role: receives insufficient-privilege error.
- Function EXECUTE ACL: service_role allowed; anon and authenticated denied.
- Invalid requests do not create replay-ledger rows.

The test fixture stores only synthetic local key material and is not a production secret. The function body was extracted from the checked-in migration, while its ACL was applied as in the migration.

## Regression checks

The focused confirmation worker regression suite passed **36/36**. This includes route HMAC dispatch contracts, exact payload shape, POST-only behavior, provider timeout, chain evidence, credit RPC response, lease fencing, approval gates, health telemetry and inactive scheduler isolation. `git diff --check` passed.

## Limits

This is a function-level runtime rehearsal with a minimal Vault-compatible fixture, not a full Supabase migration replay. It does not verify Supabase Vault permissions/decryption behavior, pg_net header delivery, deployed HTTP route execution, or simultaneous concurrent duplicate requests against Supabase. The unique primary key plus `INSERT ... ON CONFLICT DO NOTHING` provides the database-level one-time claim, but concurrency should be verified in the target Supabase environment before activation. Full TypeScript/build was not run because the isolated worktree has no `node_modules`.

## Safety

Disposable PostgreSQL cluster was stopped and removed. The existing Windows PostgreSQL service remained running. No production/staging SQL, Vault, Cron, flags, deployment or financial state changed. No secrets were read. Confirmation Cron and deposit credit remain gated; withdrawals remain disabled and the global kill switch remains active.

## Next

Perform a schema-matched Supabase-compatible integration rehearsal for concurrent request-ID replay, Vault access and pg_net dispatch receipt without activating the schedule. Then run the locked TypeScript/build checks in a dependency-complete isolated worktree.
