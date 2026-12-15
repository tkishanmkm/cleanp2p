# WAYONES internal worker-table RLS production review

**Date:** 15 December 2026

**Production project:** `eaiwgfxoiwxepinvcykg` (paxonesflow)

**Scope:** Read-only production catalog inspection and local source hardening. No hosted DDL or data changes.

## Production catalog findings

The five tables targeted by `20261211180000_enable_rls_on_internal_worker_tables.sql` all exist in the production `internal` schema:

| Internal table | Owner | RLS enabled | Existing policies | Direct grants to app roles |
|---|---|---:|---:|---|
| `wallet_cron_auth` | postgres | No | 0 | None |
| `wallet_cron_state` | postgres | No | 0 | None |
| `wallet_cron_runs` | postgres | No | 0 | None |
| `deposit_confirmation_worker_auth` | postgres | No | 0 | None |
| `deposit_confirmation_worker_requests` | postgres | No | 0 | None |

All five table ACLs currently show only the postgres owner. `internal` schema USAGE is already denied to PUBLIC, anon, authenticated, and service_role.

The read-only catalog search found these five routines referencing the protected tables:

- `claim_wallet_cron_lease(text,integer)`
- `record_wallet_cron_run(text,text,jsonb,timestamptz,text)`
- `release_wallet_cron_lease(text)`
- `validate_wallet_cron_token(text)`
- `verify_deposit_confirmation_worker_signature(text,uuid,text,text)`

Each is postgres-owned, `SECURITY DEFINER`, configured with an empty `search_path`, executable by `service_role`, and not executable by anon or authenticated. This matches the intended access boundary for the proposed RLS hardening.

## Source migration hardening

Updated the un-applied migration:

`supabase/migrations/20261211180000_enable_rls_on_internal_worker_tables.sql`

The transaction now fails closed unless:

1. All five expected internal tables exist, are postgres-owned, and are not configured with FORCE ROW LEVEL SECURITY.
2. All five expected worker routines exist with exact signatures.
3. Every routine remains postgres-owned, SECURITY DEFINER, and has `search_path=""`.
4. service_role retains EXECUTE, while anon/authenticated/PUBLIC do not have EXECUTE.

After revoking schema/table grants and installing the five restrictive deny-all policies, the migration verifies:

- RLS is enabled on every target table and FORCE RLS is still off.
- The expected restrictive `FOR ALL TO PUBLIC USING (false) WITH CHECK (false)` policy exists on each table.
- service_role/anon/authenticated have no direct table access.
- PUBLIC/anon/authenticated/service_role have no USAGE on schema `internal`.
- The five worker routines retain the service-only EXECUTE boundary.

The migration is transactional. The existing worker routines remain postgres-owned SECURITY DEFINER routines; the service role calls those routines rather than directly accessing the internal tables.

## Verification

- Static migration contract tests: **2/2 passed**.
- The dedicated PostgreSQL 17 disposable-cluster rehearsal was detected but **skipped** because the connected Windows account has enabled local Administrators membership; PostgreSQL refuses to run its server under that account. No successful live rehearsal is claimed.
- The migration is not recorded in production. Production's latest recorded migration is `20261211171845`; this RLS migration is `20261211180000`.
- Staging records only five migrations through `20261129030108`, so it is not a schema-matched rehearsal target.
- No production/staging migration, table, policy, grant, secret, Cron job, setting, balance, or wallet state was changed.

## Release decision

**The RLS migration is better guarded in source, but is not approved for production application by this pass.** It needs a real disposable schema-matched PostgreSQL 17/Supabase rehearsal (including worker routine execution) and a reviewed migration-history reconciliation. The migration-ledger reconciliation report is `24-production-migration-ledger-reconciliation-20261215.md`.

Do not open deposits, withdrawals, sweeps, or customer signing based on this RLS change alone.
