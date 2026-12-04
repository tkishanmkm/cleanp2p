# Step 68 — Staging migration-lineage recovery audit

Date: 2026-12-04
Scope: read-only comparison of current repository migration files, staging migration history, and staging/production catalog contracts.

## Summary

Staging is not a schema-matched rehearsal target for current main. Its migration history contains only five rows, none of whose version numbers exists in the current repository migration directory. The five recorded entries therefore cannot be repaired by simply assuming the current source migration files have already run.

The current repository has 611 migration files with valid 14-digit version prefixes. All 611 version prefixes are absent from staging's migration history. Two staging migration names have similarly named current-main files but different version numbers; three staging records have no corresponding migration filename in current main.

## Staging recorded history compared with current main

| Staging version | Staging migration name | Current main version match | Name match |
|---|---|---:|---:|
| 20261128175038 | restore_2fa_rate_limit_contracts | No | Yes, at a different version |
| 20261128175530 | prepare_profile_presence_columns_for_rpc_test | No | No |
| 20261128175538 | restore_authenticated_presence_rpc | No | Yes, at a different version |
| 20261129025936 | step51_withdrawal_legacy_rpc_acl_lockdown | No | No |
| 20261129030108 | step51_withdrawal_worker_rpc_acl_lockdown | No | No |

The source file count and migration filename validation were checked against the repository main directory. The mismatch is not a single missing tail migration: the entire migration ledger is out of sync.

## Staging database contract gaps

Read-only catalog checks found:

- public.onchain_deposits exists, but exposes log_index rather than the current production output_index column.
- confirmation_worker_id and confirmation_lease_expires_at are absent from public.onchain_deposits.
- Staging lacks the current public.process_deposit_atomic(...) signature, public.register_pending_deposit(...), public.claim_pending_deposit_confirmations(...), public.release_pending_deposit_confirmation_claim(...), public.process_deposit_atomic_with_lease(...), and public.get_wallet_custody_runtime_readiness().
- The expected HD-wallet/address-registry columns visible in production are also missing from staging, including the current wallet derivation index and deposit-address xpub fingerprint/active-state fields.
- Staging has pg_cron, pg_net, Vault and pgcrypto extensions installed, but no Cron jobs were listed.

The absence of these function signatures was confirmed by catalog lookup. The database was not invoked through application routes and no financial function was called.

## Production comparison

Production has the current confirmation lease columns, output index, core registration/claim/release/leased-credit RPCs and wallet custody readiness function. Production does not yet have the new Step 65/66 confirmation signature validator or health RPC, and the wayones-deposit-confirmation-worker Cron job is not scheduled.

## Why migration repair or ordinary db push is unsafe

supabase migration repair changes the migration-history ledger; it does not execute SQL. Marking the current main migration files as applied would therefore falsely claim that the missing schema/function contracts exist.

A normal migration push would see all 611 current-main versions as unrecorded and could attempt to replay foundational migrations against pre-existing staging objects. The schema has already diverged from current main, so blindly running the full chain is not safe.

No migration repair, db push, reset, schema DDL, or data writes were executed.

## Safe recovery path

1. Preserve a database backup of staging before any destructive action.
2. Validate the complete current-main migration chain against a fresh disposable PostgreSQL/Supabase database, including the project-specific migrations and seed-free bootstrap.
3. Choose one of two deliberate staging recovery paths:
   - Prefer a clean staging target created from the current-main migration chain, retaining the existing staging database for forensic comparison until cutover; or
   - Only if the existing staging data is explicitly declared disposable and a tested backup is available, authorize a destructive staging reset/rebuild.
4. After rebuild, verify migration history parity, core RPC signatures, key wallet/address columns, RLS and function grants, Cron prerequisites, and application integration before treating staging as a test gate.
5. Keep production untouched and keep all customer deposit credits, sweep broadcasts and withdrawals disabled.

## Actions performed

- Compared all 611 current-main migration filenames to the five staging migration-history entries.
- Queried staging and production catalog metadata for wallet/deposit columns and core RPC signatures.
- Confirmed that staging is missing required deposit worker/lease contracts.
- Consulted current Supabase migration guidance; migration repair is a history-only operation, while remote reset is destructive.

No secrets or decrypted Vault values were read. No customer rows, balances, transaction records or seed data were queried. No migrations or SQL DDL were applied. No Cron jobs were modified. No production or staging configuration changed.


## Production migration ledger comparison — additional finding

A separate read-only comparison of production's migration ledger against the same 611 current-main filenames found:

- Production has 325 recorded migration versions, from 20261011152650 through 20261203115634.
- 319 production records match a current-main migration by exact version.
- Six production records have no corresponding file/version in current main:
  - 20261202171253 wayones_wallet_readonly_reconciliation_every_five_minutes
  - 20261203034937 harden_device_session_rpc_search_path
  - 20261203035224 add_production_foreign_key_indexes
  - 20261203070832 restore_atomic_admin_dispute_settlement
  - 20261203074809 separate_wallet_probe_config_from_readiness
  - 20261203115634 report_utxo_withdrawal_release_gate_accurately
- 292 current-main source versions are absent from production history: 107 predate production's first recorded version (possibly part of an older baseline, but not verified); 183 lie within production's recorded timestamp range; and two are newer than its latest recorded version (the Step 65 and Step 66 migrations).
- Among those 183 within-range source versions, 46 have a same-name production entry under a different version, while 137 do not have a same-name production record.

This ledger comparison is not proof that all those SQL changes are absent from the live schema: later corrective migrations, version renames, rebasing, or a prior baseline may account for some of them. It is equally not proof that they are present. A complete schema/function/policy/trigger/extension diff against the current migration chain is required before any migration push or history repair is approved.

The production catalog does confirm the key current deposit confirmation lease and claim/release contracts checked in this step. That focused contract check does not establish full repository-to-production schema parity. Production remains unchanged; no schema diff, migration repair, db push, reset, or DDL was run.
