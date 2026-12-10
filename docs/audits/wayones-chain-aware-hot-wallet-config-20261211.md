# WAYONES chain-aware hot-wallet configuration audit

Date: 2026-12-11
Scope: local-only implementation and read-only production inspection
Production project: `eaiwgfxoiwxepinvcykg`

## Production observations

The existing `public.hot_wallet_config` table is present in production and currently has zero rows. Its inspected columns are `id`, `asset_symbol`, `network`, `min_refill_threshold`, `target_operational_balance`, `is_active` and `updated_at`. The current uniqueness constraint is on `asset_symbol` alone, which prevents separate USDT settings for ERC20, BEP20 and TRC20.

RLS is enabled and the inspected live policy is `No public access` (`USING false`). Browser-role table grants are revoked; `service_role` has the necessary table privileges. The new migration leaves the existing RLS policy and grants unchanged.

A search of the 326 production migration-history entries and tracked migration files did not find a corresponding original `CREATE TABLE hot_wallet_config` migration. The table predates the tracked migration history or was introduced outside the tracked migration chain. The new forward migration therefore checks for the inspected table shape and deliberately fails if the table is missing or differs; it does not silently create a competing schema.

The production table remains empty. No configuration rows were inserted or activated. The platform withdrawal controls remain disabled and the global kill switch remains active.

## Canonical network/asset inventory

| Network | Monitored assets | Address/key source |
|---|---|---|
| ERC20 (Ethereum mainnet) | ETH, USDT | EVM hot-wallet address from Vault |
| BEP20 (BNB Smart Chain mainnet) | BNB, USDT | Same EVM hot-wallet address from Vault |
| TRC20 (TRON mainnet) | TRX, USDT | TRON hot-wallet address from Vault |
| BTC (Bitcoin mainnet) | BTC | BTC hot-wallet address from Vault |
| LTC (Litecoin mainnet) | LTC | LTC hot-wallet address from Vault |

This inventory represents read-only reserve monitoring. The EVM private key/address binding is checked by the Vault helper. TRON uses the Vault-backed TronWeb client and fixed mainnet USDT contract. BTC/LTC use the Vault-backed address helper and allowlisted public explorer hostnames. No signing credential is loaded by the monitor.

## Local changes

- `hot_wallet_config` uniqueness is changed from `asset_symbol` to `(network, asset_symbol)`.
- Only the five canonical network codes and their supported native/token symbols are accepted.
- Refill thresholds must be nonnegative and the configured target must not be below its refill threshold.
- Newly inserted configuration rows default to inactive. Existing `is_active` values are preserved.
- The migration contains preflight checks for schema mismatch, unsupported network/asset pairs, invalid thresholds and duplicates. It contains no seed insert and no update of existing configuration rows.
- The hot-wallet monitor now reads every active configuration and checks the correct chain/address/token path. It never refills gas, signs, broadcasts, sweeps, withdraws or writes to the database.
- The canonical worker and deprecated scheduler both call the all-config read-only monitor.

## Validation

- Focused sweep, withdrawal, worker-auth, finality and custody tests: 35/35 passed.
- TypeScript type-check: passed.
- `git diff --check`: passed.
- Production Next.js build: passed; all 33 static pages generated.
- The build emitted existing warnings elsewhere in the repository. The two dynamic-lookup warnings introduced by the new monitor were removed after that build; final targeted lint/type/test checks are recorded separately.

## Not done

- The migration was not applied to production or staging.
- No hot-wallet config row was inserted or activated.
- No hot-wallet balance was moved or funded.
- No Supabase Cron financial worker was created or enabled.
- No Render environment variable was changed and no deployment was triggered.
- No commit or push was made.

## Remaining gates

1. Reconcile the missing historical `hot_wallet_config` table-creation DDL before relying on a clean-room migration replay.
2. Independently attest the four Vault hot-wallet key/address pairs in the production runtime without displaying keys or addresses.
3. Verify mainnet provider connectivity and token contracts from the actual production runtime.
4. Create explicit operator-reviewed per-network thresholds; do not accept table defaults as production operating policy.
5. Keep deposits, sweeps, withdrawals and financial Cron dispatch disabled until the complete runtime-readiness gate passes.

## Historical DDL reconciliation and exact live-catalog snapshot

The original table-creation migration remains unresolved. A repository-wide search across the locally available Git refs (including remote-tracking branches), SQL history and the 326 previously inspected applied-migration history entries did not locate an original `CREATE TABLE public.hot_wallet_config` or the introduction of the refill-threshold columns. The tracked history consumes and secures the table after it already exists. The evidence is consistent with the table having been created outside the retained migration chain; it is not proof that no external backup or dashboard export exists.

A read-only catalog inspection captured the complete current table contract in `docs/production-catalog-snapshots/hot_wallet_config.production-catalog-2026-12-11.json`. The table has exactly seven NOT NULL columns: `id uuid DEFAULT gen_random_uuid()`, `asset_symbol text`, `network text`, `min_refill_threshold numeric(28,8) DEFAULT 1000.0`, `target_operational_balance numeric(28,8) DEFAULT 10000.0`, `is_active boolean DEFAULT true`, and `updated_at timestamptz DEFAULT now()`. Its only constraints are `PRIMARY KEY (id)` and `UNIQUE (asset_symbol)`. RLS is enabled (not forced), with the `No public access` ALL policy using `false`; there are no user triggers or table comments. Only `postgres` and `service_role` have table-level grants in the inspected catalog. The table currently contains zero rows.

The candidate migration's preflight was tightened to require the full seven-column contract (types, nullability, defaults and no extra columns), both legacy constraints, enabled RLS with the deny-all policy, and no `anon`, `authenticated` or `PUBLIC` table grants. A mismatch stops the transaction before the schema change. This does not reconstruct or register the missing historical create migration; it makes the forward migration fail closed against the exact existing production object.

## Isolated SQL rehearsal

The exact candidate migration was executed successfully in a disposable local PGlite 0.6.3 database using a synthetic legacy table built from the live catalog snapshot. PGlite was installed under the Windows temporary directory only; no project dependency, package manifest or lockfile was changed. The isolated rehearsal passed:

- Positive upgrade of the catalog-shaped legacy table.
- Preservation of existing `is_active=true` and `is_active=false` values.
- Default `is_active=false` for newly inserted rows.
- Same asset symbol allowed on different networks; duplicate network/asset pair rejected.
- Supported network/asset and threshold constraints enforced.
- Existing deny-all RLS policy preserved.
- Unsupported and invalid-threshold legacy rows rejected, with transaction rollback preserving the old constraint.
- Unexpected extra legacy column rejected by the exact-schema guard, with the pre-existing table left unchanged.

This is an isolated SQL semantics rehearsal, not a Supabase production/staging execution or a complete clean-room migration replay. The original create DDL is still missing, and the candidate migration has not been applied to either project. No production/staging data, configuration or privileges were changed.
