# Staging Withdrawal RPC ACL Migration Source Recovery — 2026-12-19

## Scope
Recovered the two missing Step 51 staging migration SQL statement sources from `cleanp2p-staging` (`tazvjyrdondcrdrkggqe`) using read-only reads of `supabase_migrations.schema_migrations.statements`.

## Recovered records
- `20261129025936` — `step51_withdrawal_legacy_rpc_acl_lockdown`
- `20261129030108` — `step51_withdrawal_worker_rpc_acl_lockdown`

The SQL files are stored under `supabase/recovered-staging-migrations/`, outside the default Supabase migration chain. Each file is explicitly labeled as reconstructed from recorded statements; neither is represented as byte-identical to its unavailable original source file. SHA-256 values and byte counts are recorded in `RECOVERY_MANIFEST.json`.

## Verified catalog scope
The legacy RPC migration covers four overloads: `request_withdrawal(text,text,text,numeric,text)`, `request_withdrawal(uuid,text,text,numeric,numeric,text)`, `request_withdrawal_v2(uuid,text,text,numeric,numeric,text)`, and `process_withdrawal_request(uuid,numeric,numeric,numeric,text,text)`.

The worker RPC migration covers `complete_onchain_withdrawal(uuid,text)`, `process_failed_withdrawal(uuid,text)`, `lock_funds_for_withdrawal(uuid,text,numeric)`, and `allocate_hot_wallet_nonce(text,text,bigint)`.

All eight are `SECURITY DEFINER` functions owned by `postgres`. Catalog checks show `anon` and `authenticated` cannot execute any of them. `service_role` can execute seven; it cannot execute `allocate_hot_wallet_nonce(text,text,bigint)`. This existing privilege distinction is preserved and is not silently widened.

## Rehearsal and rollback
Both sets of `REVOKE EXECUTE` statements were run in a single staging transaction. Inside the transaction, catalog checks confirmed no `anon` or `authenticated` execution. The transaction was rolled back. A separate post-rollback catalog query returned the same ACL matrix. No persistent staging change and no production change were made.

## Limitations / next checks
- The exact recorded SQL statement text was recovered, not the original filesystem bytes, comments outside the recorded statements, or original source-file encoding.
- This recovery does not establish that the worker's current call graph requires or should receive service-role access to the nonce allocator. That requires a separate code-path and function-body review.
- Do not replay these historical records into production. Do not enable withdrawals, signing, cron workers, or financial release controls as part of this recovery.
