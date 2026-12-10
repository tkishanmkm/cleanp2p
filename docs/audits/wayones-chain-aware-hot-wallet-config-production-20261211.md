# WAYONES Production Migration Audit — Chain-Aware Hot-Wallet Configuration

Date: 2026-12-11
Project: paxonesflow (`eaiwgfxoiwxepinvcykg`)
Migration: `20261211120000_make_hot_wallet_config_chain_aware.sql`
Status: APPLIED AND VERIFIED

## Approval and scope
The user explicitly approved applying this single migration to production. The migration was applied through the Supabase migration operation. No other pending migrations were applied.

## Preflight
- `public.hot_wallet_config` existed and matched the seven-column contract.
- Existing configuration row count: 0.
- Existing primary key and legacy unique(asset_symbol) constraint matched.
- RLS enabled; deny-all policy `No public access` present.
- No anon/authenticated/PUBLIC table grants.
- Existing operational controls before migration: withdrawals disabled, global kill switch active, UTXO withdrawals disabled.
- Read-only reconciliation cron active at `*/5 * * * *`.

## Applied changes
- Replaced unique(asset_symbol) with unique(network, asset_symbol).
- Added supported network/asset-pair CHECK constraint for ERC20, BEP20, TRC20, BTC and LTC.
- Added nonnegative/ordered threshold CHECK constraint.
- Changed default for new `is_active` values from true to false.
- Added table/column comments describing read-only monitoring scope.
- No configuration rows seeded; no existing rows changed.

## Post-migration verification
- Migration history contains `make_hot_wallet_config_chain_aware`.
- Actual `public.hot_wallet_config` row count: 0.
- New unique(network, asset_symbol) constraint present.
- Supported network/asset CHECK present.
- Threshold CHECK present.
- `is_active` default is false.
- RLS remains enabled with deny-all policy.
- anon/authenticated/PUBLIC grants remain absent.
- withdrawals_enabled=false.
- global_kill_switch_active=true.
- utxo_withdrawals_enabled=false.
- `wayones-wallet-readonly-reconciliation` remains active every five minutes.

## Safety boundary
This migration only changes configuration schema/defaults. It does not create or activate wallets, configure key material, fund wallets, enable deposits/withdrawals, schedule financial workers, sign transactions, broadcast transactions, or sweep funds.

No Git commit/push, Render deployment, wallet activation, Vault changes, or financial action was performed.
