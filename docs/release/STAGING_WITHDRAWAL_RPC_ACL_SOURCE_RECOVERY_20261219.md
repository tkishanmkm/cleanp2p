# Staging Withdrawal RPC ACL Ledger Evidence — 2026-12-19

## Scope

Recovered the SQL statement strings recorded for two Step 51 migrations from the `cleanp2p-staging` project's `supabase_migrations.schema_migrations.statements` column using read-only queries:

- `20261129025936` — `step51_withdrawal_legacy_rpc_acl_lockdown`
- `20261129030108` — `step51_withdrawal_worker_rpc_acl_lockdown`

The two extracts and their SHA-256 manifest are stored in `supabase/staging-migration-ledger-evidence/`.

**These are ledger evidence extracts, not executable migration sources. Do not execute, replay, or apply them to any database.** They preserve the recorded SQL statements but do not include the additional fail-closed preflight checks contained in the guarded recovered-equivalent candidates under `supabase/staging-migrations/`.

## Catalog scope recovered from the staging records

The first record's SQL revokes `EXECUTE` from `PUBLIC`, `anon`, and `authenticated` for four legacy request signatures:

- `request_withdrawal(text,text,text,numeric,text)`
- `request_withdrawal(uuid,text,text,numeric,numeric,text)`
- `request_withdrawal_v2(uuid,text,text,numeric,numeric,text)`
- `process_withdrawal_request(uuid,numeric,numeric,numeric,text,text)`

The second record's SQL revokes `EXECUTE` from `PUBLIC`, `anon`, and `authenticated` for four legacy worker signatures:

- `complete_onchain_withdrawal(uuid,text)`
- `process_failed_withdrawal(uuid,text)`
- `lock_funds_for_withdrawal(uuid,text,numeric)`
- `allocate_hot_wallet_nonce(text,text,bigint)`

The staging catalog query confirmed all eight functions are postgres-owned `SECURITY DEFINER` routines and none is executable by `anon` or `authenticated`. `service_role` could execute seven at the observed post-Step-51/post-hardening state; it could not execute the obsolete text-based hot-wallet nonce allocator because a later staging hardening migration revoked that privilege.

## Guarded recovered-equivalent candidates

The repository separately contains the guarded staging-only recovered-equivalent candidates:

- `supabase/staging-migrations/20261129025936_step51_withdrawal_legacy_rpc_acl_lockdown.sql`
- `supabase/staging-migrations/20261129030108_step51_withdrawal_worker_rpc_acl_lockdown.sql`

Those candidates are not byte-identical originals. They add explicit fail-closed checks for exact function signatures, postgres ownership, and `SECURITY DEFINER` mode before changing ACLs. They are the only candidates covered by `tests/staging-acl-migration-recovery.test.mjs` and `tests/rehearsal-step51-acl-migrations.pg17.mjs`, and may be used only against a disposable staging-schema clone after review. Do not replay them against the already-migrated staging project or production.

## Transaction rehearsal and rollback

The recovered ledger statements were executed inside a staging transaction, and the resulting catalog privileges were checked inside the transaction. The transaction was rolled back. A separate catalog query afterward returned the same privilege matrix. No persistent staging change and no production change were made.

## Limitations

- The original operator source files were not recovered byte-for-byte; only the SQL statement strings stored in the migration ledger were obtained.
- The ledger evidence extracts do not prove the full original source-file contents, comments, encoding, or preflight process.
- Staging is not schema-compatible with production and does not contain the current application withdrawal worker RPC set.
- These extracts are audit evidence only. Never use them as migration inputs.
