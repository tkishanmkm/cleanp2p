# WAYONES internal worker-table RLS production review

**Date:** 15 December 2026

**Production project:** `eaiwgfxoiwxepinvcykg` (paxonesflow)

**Applied production migration:** `20261215064453_enable_rls_on_internal_worker_tables`

**Scope:** Read-only catalog inspection, local migration hardening, disposable PostgreSQL 17 rehearsal, and the narrowly scoped production RLS migration. No financial records or balances were changed.

## Pre-migration production findings

The five target tables existed in the production `internal` schema, were owned by postgres, and had no RLS enabled or policies. Their direct table ACLs already denied application roles. The `internal` schema already denied USAGE to PUBLIC, anon, authenticated and service_role.

The five worker routines were postgres-owned, `SECURITY DEFINER`, configured with an empty `search_path`, executable by service_role, and not executable by anon/authenticated/PUBLIC.

## Source migration hardening

The hardened migration is now aligned to the exact applied production version:

`supabase/migrations/20261215064453_enable_rls_on_internal_worker_tables.sql`

Its transaction fails closed unless the five tables and five exact worker routines exist with the verified ownership, security and ACL boundaries. It enables RLS, installs restrictive deny-all policies, revokes direct application access, and verifies the final catalog state before commit.

## Verification

- Static migration contract tests: **2/2 passed**.
- Disposable PostgreSQL 17 rehearsal: **1/1 passed** under the temporary `NETWORK SERVICE` task. This covered transaction rollback, repeatable application, denied direct table access for anon/authenticated/service_role, denied unauthorized routine execution, valid service_role calls, replay rejection and preservation of postgres-owned SECURITY DEFINER/empty-search-path routines.
- Full Node regression suite: **831 passed, 0 failed, 16 skipped** across 847 reported cases.
- Bun-only regression suite: **6/6 passed**.
- Migration filename check: **625 valid, unique versions**.
- The temporary scheduled task, test directory and temporary NETWORK SERVICE ACL grant were removed after the rehearsal.

## Production application and postflight

Supabase recorded the migration as version `20261215064453`, name `enable_rls_on_internal_worker_tables`.

Post-application catalog checks confirmed all five tables now have RLS enabled, FORCE RLS remains off, and each table has exactly one expected restrictive `FOR ALL TO PUBLIC USING (false) WITH CHECK (false)` policy.

| Internal table | RLS enabled | Expected deny-all policy | Direct service_role access |
|---|---:|---:|---:|
| `wallet_cron_auth` | Yes | 1 | None |
| `wallet_cron_state` | Yes | 1 | None |
| `wallet_cron_runs` | Yes | 1 | None |
| `deposit_confirmation_worker_auth` | Yes | 1 | None |
| `deposit_confirmation_worker_requests` | Yes | 1 | None |

Public direct table DML is absent. service_role/anon/authenticated schema USAGE on `internal` remains denied. The five worker functions remain postgres-owned SECURITY DEFINER routines with empty search_path; service_role retains EXECUTE and anon/authenticated/PUBLIC do not.

The migration is recorded in the production ledger and the source migration file uses that exact version. No production wallet, deposit, withdrawal, ledger, trade, balance, setting, Vault secret, Cron job or signing key was changed by this migration.

## Remaining release gates

The production migration ledger still has **290 source-only migrations** requiring manual disposition. The comparison establishes filename/version divergence, not the actual absence of every historical SQL effect; do not bulk-replay these migrations.

The wider commercial launch is still blocked by the separately documented financial/custody gaps: wallet provisioning, active owned deposit addresses, hot-wallet configuration, independent non-exportable key custody and recovery, database-backed transaction E2E, chain testnet lifecycle evidence, and Didit workflow publication/configuration. Global withdrawal enablement remains false, the global kill switch remains active, UTXO withdrawals remain disabled, and deposit confirmation dispatch remains inactive.

**Decision:** The internal worker-table RLS hardening is applied and verified in production. WAYONES is **not yet certified for commercial live-funds operation**. Do not enable deposits, withdrawals, sweeps or signing based on this one security improvement.
