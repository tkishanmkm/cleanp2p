# CleanP2P staging schema reconciliation - 2026-11-28

## Environment identity

Verified through the connected Supabase project inventory and direct project lookup:

- Production: paxonesflows, project ref eaiwgfxoiwxepinvcykg, ACTIVE_HEALTHY, PostgreSQL 17.6.1.166.
- Staging: cleanp2p-staging, project ref tazvjyrdondcrdrkggqe, ACTIVE_HEALTHY, PostgreSQL 17.11.0.003.
- Both projects are in the same Supabase organization and region (ap-northeast-1).

100-step plan Step 7 is complete. No project was created, paused, reset, or modified during this audit.

## Schema and migration comparison

Read-only comparison on 2026-11-28:

- Production: 86 public tables, 156 recorded migration versions; latest applied version 20261123164252.
- Staging: 27 public tables, zero recorded migration versions.
- Public table/column comparison: 91 table-level presence/column-set differences.
- Several overlapping core tables differ materially: profiles (10 vs 115 columns), wallets (staging has provisioning status but lacks production chain/address/index columns), deposit_addresses, deposits, onchain_deposits, ledger_entries, trades, trade_messages, user_deposit_addresses, platform_settings, and hot_wallet_nonces.
- Staging lacks production modules/tables including ads, KYC, 2FA recovery, internal transfers, transfer/escrow ledgers, sweep operations, gas-funding operations, withdrawal broadcast/nonce reservations, trade attachments/files/events, support, notifications, and user-security tables.
- The staging migration list is empty and the supabase_migrations.schema_migrations relation is absent. Therefore the 27-table schema is not a replayable migration baseline.

## Security advisor comparison

Staging advisor findings (not to be copied to production):

- RLS disabled on public.platform_settings and public.hot_wallet_nonces.
- public.user_wallets is a view with default SECURITY DEFINER behavior (no security_invoker option).
- Seventeen SECURITY DEFINER routines are executable by anon and authenticated, including legacy deposit credit, withdrawal, trade, nonce, and admin routines.
- Several staging RLS policies still trust raw_user_meta_data for admin role checks.
- Staging has 21 auth_rls_initplan, 29 unindexed-FK, and 28 unused-index performance findings.

Production advisor findings:

- No ERROR-level security advisor findings on the 2026-11-28 check.
- Remaining warnings/info: RLS-enabled tables with no client policy (7), one anon-executable SECURITY DEFINER public-control-flags function, seven authenticated-executable SECURITY DEFINER functions requiring callsite/body review, 120 unused-index notices, and two expected multiple-permissive-policy notices on public/owner ad reads.
- These are not grounds for blanket grant revocation or index deletion; intended callers and execution paths must be reviewed individually.

## Safe use decision

cleanp2p-staging is an existing, active project but is currently an old, partial schema. It is not yet schema-faithful to production and must not be used for current financial integration tests or as the target for the full local-only migration backlog without a reconciled baseline.

Do not:
- run all 439 local migration files against staging;
- assume its zero migration ledger means it is an empty database;
- treat its old RLS grants/functions as the current production contract;
- copy its schema into production;
- test with production credentials or funds.

Next technical work:
1. Establish a recoverable staging baseline and reconstruct the migration lineage without dropping the existing 27-table schema.
2. Reconcile the 283 local-only migration versions against production history and objects.
3. Bring staging to the exact production migration head using only reviewed, correctly ordered migrations, then verify table/function/RLS parity.
4. Add staging-only credentials to the isolated integration-test environment only after verifying they point to tazvjyrdondcrdrkggqe.

## Verification limits

- The SQL checks were catalog/advisor reads only.
- No DDL/DML, migration, project reset, key retrieval, wallet operation, chain broadcast, production change, commit, push, or deployment occurred.
- Step 8 remains OPEN; Step 92 remains OPEN.
## Step 92 — staging parity reassessment (2026-11-29)

Read-only reassessment of existing Supabase projects. No schema changes or fixture writes were made.

- cleanp2p-staging (tazvjyrdondcrdrkggqe) currently has 29 public base tables and one view, with five migration-ledger entries through 20261129030108. This supersedes the 2026-11-28 snapshot that reported 27 tables and no ledger; the current ledger is present and contains five versions, not a replayable production baseline.
- Staging still lacks key wallet/custody modules including sweep_operations, gas_funding_operations, utxo_reservations, withdrawal_broadcasts, withdrawal_nonce_reservations, and kyc_webhook_events. Its core profiles, wallets and wallet_assets structures remain much smaller than production.
- The current staging security advisor reports ERROR-level findings: RLS disabled on platform_settings and hot_wallet_nonces, plus a SECURITY DEFINER user_wallets view. It also reports nine anon-executable SECURITY DEFINER functions and ten authenticated-executable SECURITY DEFINER functions. These findings are specific to the old staging project and must not be copied to production.
- The production security advisor currently reports no ERROR-level security findings, but does report 13 RLS-enabled/no-policy informational findings and seven authenticated-executable SECURITY DEFINER functions requiring call-site/body review. These broader findings need separate function-by-function disposition.
- No production/staging DDL or DML was run, no staging project reset/branch created, and no customer rows, wallet balances, keys or transactions were touched. The two projects remain separate.
- Decision: Step 92 remains OPEN. Do not bulk-replay local migrations or treat staging as a safe integration environment until a recoverable schema baseline, ordered migration lineage, RLS/grant cleanup and fixture strategy are independently verified.
