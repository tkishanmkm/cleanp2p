# Migration Review: `20261211180000_enable_rls_on_internal_worker_tables.sql`

Date: 2026-12-12
Migration file: `supabase/migrations/20261211180000_enable_rls_on_internal_worker_tables.sql`
Status: **Prepared locally and rehearsed on disposable PostgreSQL 17; NOT applied to staging or production.**

## 1. Exact SQL Changes
- Wraps all operations in `BEGIN; ... COMMIT;`.
- Preflights that `internal` schema and all five target tables exist, failing closed (`RAISE EXCEPTION`) if any prerequisite is missing.
- Executes `REVOKE ALL ON SCHEMA internal FROM PUBLIC, anon, authenticated, service_role;`.
- Enables Row Level Security (`ALTER TABLE ... ENABLE ROW LEVEL SECURITY`) on all five tables (without `FORCE ROW LEVEL SECURITY` so `postgres` table-owner/BYPASSRLS `SECURITY DEFINER` routines continue operating).
- Executes `REVOKE ALL ON TABLE ... FROM PUBLIC, anon, authenticated, service_role;`.
- Creates `AS RESTRICTIVE FOR ALL TO PUBLIC USING (false) WITH CHECK (false)` policies on all five tables.

## 2. Tables Affected
1. `internal.wallet_cron_auth` (owner: `postgres`, RLS currently `false` in production `eaiwgfxoiwxepinvcykg`)
2. `internal.wallet_cron_state` (owner: `postgres`, RLS currently `false`)
3. `internal.wallet_cron_runs` (owner: `postgres`, RLS currently `false`)
4. `internal.deposit_confirmation_worker_auth` (owner: `postgres`, RLS currently `false`)
5. `internal.deposit_confirmation_worker_requests` (owner: `postgres`, RLS currently `false`)

## 3. Function Dependencies (All 7 Production Catalog Callers)
Verified read-only on `eaiwgfxoiwxepinvcykg`:
1. `public.validate_wallet_cron_token(text)` — `postgres`, `SECURITY DEFINER`, `search_path=""`, `service_role` only.
2. `public.claim_wallet_cron_lease(text, integer)` — `postgres`, `SECURITY DEFINER`, `search_path=""`, `service_role` only.
3. `public.release_wallet_cron_lease(text)` — `postgres`, `SECURITY DEFINER`, `search_path=""`, `service_role` only.
4. `public.record_wallet_cron_run(text, text, jsonb, timestamptz, text)` — `postgres`, `SECURITY DEFINER`, `search_path=""`, `service_role` only.
5. `public.verify_deposit_confirmation_worker_signature(text, uuid, text, text)` — `postgres`, `SECURITY DEFINER`, `search_path=""`, `service_role` only.
6. `public.claim_pending_deposit_confirmations(text, integer, integer)` — `postgres`, `SECURITY DEFINER`, `search_path=""`, `service_role` only.
7. `public.process_deposit_atomic_with_lease(uuid, text, text, text, text, numeric, text, integer, bigint, text, text, integer, text, text)` — `postgres`, `SECURITY DEFINER`, `search_path=""`, `service_role` only.

Application/Edge Function callers (`supabase/functions/wallet-cron-runner/index.ts`, `src/app/api/workers/confirmations/route.ts`, `src/jobs/depositConfirmationWorker.ts`) invoke these routines via `service_role` RPCs (`/rest/v1/rpc/...`), never by querying `internal.*` directly.

## 4. Grants and Privileges
- `internal` schema ACL in production is already `{postgres=UC/postgres}` (`anon_usage=false`, `auth_usage=false`, `svc_usage=false`).
- Only `postgres` holds table grants on the 5 `internal.*` tables.
- Revoking `PUBLIC, anon, authenticated, service_role` on schema and tables preserves zero-trust defense in depth.

## 5. RLS Behavior
- `anon`, `authenticated`, and `service_role` are denied direct `SELECT/INSERT/UPDATE/DELETE` at both privilege and restrictive-RLS layers.
- `postgres`-owned `SECURITY DEFINER` routines execute as `postgres` (`rolbypassrls=true`) and continue reading/updating `internal.*` tables without disruption.
- An earlier Antigravity run reported a disposable PostgreSQL 17 rehearsal result of PASS 1/1. The fresh RDC rerun on 2026-12-12 was skipped because this workstation session uses an enabled Windows Administrators identity; see Section 9 for the reproduced startup error and current limitation.

## 6. Rollback Considerations
- If rollback is ever required, run `ALTER TABLE internal.<table_name> DISABLE ROW LEVEL SECURITY;` and drop the `internal_*_deny_all` policies inside a transaction. Note: disabling RLS re-exposes the Security Advisor `rls_disabled` finding and is not recommended.

## 7. Staging Verification Procedure
1. Do **not** apply to `cleanp2p-staging` (`tazvjyrdondcrdrkggqe`) until staging has the full schema-matched migration baseline (currently only 5 migrations are applied in staging).
2. Once staging is schema-synced, apply `20261211180000_enable_rls_on_internal_worker_tables.sql` via `supabase db push` or `apply_migration`.
3. Verify `relrowsecurity = true` on all 5 `internal.*` tables and confirm `wallet-cron-runner` read-only reconciliation continues succeeding.

## 8. Production Application Prerequisites
1. Explicit owner approval for remote production migration execution.
2. Confirm `wayones-wallet-readonly-reconciliation` cron is healthy before and after applying.
3. Re-run Supabase Security Advisor (`get_advisors`) to confirm the 5 `internal.*` `rls_disabled` warnings are cleared.

## 9. Windows RDC rehearsal reproducibility note — 2026-12-12
- The connected RDC session's `whoami /groups` output showed `BUILTIN\Administrators` (`S-1-5-32-544`) as an enabled group.
- A direct disposable PostgreSQL 17 startup diagnostic returned: `Execution of PostgreSQL by a user with administrative permissions is not permitted.` The fresh rehearsal therefore could not run from this RDC identity; the first attempt surfaced as `ECONNREFUSED` because the harness previously discarded PostgreSQL stderr.
- Updated `tests/rehearsal-internal-rls.pg17.mjs` to skip explicitly when run under an enabled Windows Administrators identity and to retain startup stderr / fail fast if the server cannot become ready in a non-admin context. The current RDC run records **6 source/contract tests PASS, 1 runtime rehearsal SKIPPED**.
- Antigravity's earlier run reported PG17 rehearsal PASS 1/1, but that result was not independently reproduced in this RDC session. Run the rehearsal from a standard non-admin Windows account to obtain a fresh local runtime result.
- This workstation constraint does not justify applying the migration remotely. Staging remains schema-mismatched and the migration remains unapplied in both staging and production.

## 10. Production Supabase Advisor and authenticated SECURITY DEFINER review — 2026-12-12
- The live Supabase issue scan returned **0 critical** findings. Four warning groups remain: insufficient MFA options, leaked-password protection disabled, 10 authenticated-callable `SECURITY DEFINER` functions, and 14 multiple-permissive-policy performance findings. Informational findings also include 24 RLS-enabled tables with no policies and unused indexes.
- Read-only catalog inspection of all 10 functions named by the advisor found every one is owned by `postgres`, is `SECURITY DEFINER`, has `search_path=""`, denies anon `EXECUTE`, and references `auth.uid()` in its definition. The functions remain authenticated-callable because the product intentionally uses them for ad creation, trade initiation, dispute submission, device sessions, presence, and admin identity checks. `service_role` EXECUTE varies by function. This catalog check supports intentional actor-bound use but does not replace a code-level review of each argument/row ownership path; do not blanket-revoke these grants.
- Read-only inspection of the 14 multiple-permissive-policy warnings shows expected combinations of owner-row reads, public-active-ad reads, and full-admin read predicates on financial records. Several policy names include `service_role` access, while the admin SELECT policies call `is_admin()`. The advisor is reporting multiple permissive policy evaluation paths; it does not by itself establish a data leak. No RLS policy was altered in this review.
- The current scan found **zero critical** advisor findings, but two owner-controlled Auth warnings remain (`auth_insufficient_mfa_options`, `auth_leaked_password_protection`). Verify available Supabase plan features before enabling leaked-password protection; do not incur a plan upgrade without owner approval.
- Production `list_migrations` reports 333 applied versions through `20261211171845`; `20261211180000_enable_rls_on_internal_worker_tables` is absent. Catalog metadata confirms all five target `internal.*` tables still have `relrowsecurity=false` and zero policies. The service-role-only custody-readiness RPC rejects the connector's SQL execution role with `42501 Service role required`; no role-bypass attempt was made.
- No production or staging DDL/ACL/RLS, Auth configuration, Vault secret, Cron schedule, environment value, financial record, or wallet state was modified by this audit.
