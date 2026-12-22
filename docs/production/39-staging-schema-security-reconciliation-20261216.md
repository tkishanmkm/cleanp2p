# WAYONES staging schema security reconciliation - 2026-12-16

## Scope and outcome

This work was performed only against the separate `cleanp2p-staging` Supabase project (`tazvjyrdondcrdrkggqe`). Production `paxonesflow` (`eaiwgfxoiwxepinvcykg`) was queried read-only and not modified.

The old staging security baseline had public RLS disabled on `platform_settings` and `hot_wallet_nonces`, a SECURITY DEFINER `user_wallets` view, publicly callable legacy financial SECURITY DEFINER RPCs, broad public access to base profiles, and no `public_profiles` projection. Four versioned SQL migrations were applied successfully and recorded by Supabase:

- `20261216071932_staging_schema_security_hardening`
- `20261216072056_tighten_user_wallets_view_grants`
- `20261216072249_consolidate_profile_read_policy`
- `20261216072848_optimize_wallet_rls_initplans`

The local migration filenames now use those exact server-recorded versions.

## Applied controls

- Enabled RLS on `platform_settings` and `hot_wallet_nonces`; the platform table exposes no rows to anon/authenticated roles, while nonce rows have a restrictive deny-all policy and no API-role table grants.
- Restricted `app_admins` to service-role access.
- Enabled RLS on `wallets` and `wallet_assets`; authenticated owner/admin SELECT policies use statement-level identity checks, and service_role retains an explicit ALL policy. Anonymous wallet reads and authenticated wallet writes are denied.
- Converted the legacy `user_wallets` view to `security_invoker=true`. Its effective grants are SELECT only to authenticated/service roles; anon SELECT and authenticated INSERT/UPDATE/DELETE are all false.
- Created the missing allowlisted `public_profiles` table and a server-owned trigger to synchronize only public trader-card fields. Email, DOB, postal address, KYC, 2FA, admin-security and wallet fields are not copied.
- Restricted the legacy base `profiles` table to owner/admin row reads and a small self-update allowlist. Both table-level and column-level grants to anon/authenticated were revoked before the reviewed grants were reissued.
- Removed API execution on legacy `credit_user_deposit`, `process_confirmed_deposit`, `ingest_and_credit_deposit`, `complete_trade` and other old helper signatures. These legacy financial RPCs are now owner-only except the specifically retained service-role internal helpers.
- Restricted the old `allocate_hot_wallet_nonce(text,text,bigint)` to owner-only. It is not the production leased nonce allocator.
- Combined owner/admin profile SELECT predicates into one policy to remove duplicate permissive policy evaluation without changing the authorization rule.

## Verification after apply

- All **30/30** public base tables in staging now have RLS enabled. No public base table remains with RLS disabled.
- Supabase security advisor no longer reports an exposed SECURITY DEFINER view, RLS-disabled public table, or anon-executable SECURITY DEFINER function.
- Remaining security advisor WARNs: `pg_net` is installed in `public` (not moved because existing `net` callers may depend on its namespace), and two authenticated SECURITY DEFINER helpers remain: `is_admin()` and `set_my_presence(boolean)`. Their current definitions bind access to `auth.uid()` and their `search_path` is empty. They are retained because policies and the presence flow depend on those identity-bound helpers.
- Effective permission checks: anon cannot read `profiles.username` or `user_wallets`; authenticated can read only its permitted profile fields and own rows; authenticated cannot read `is_banned`, update `is_banned`, read `app_admins`, or mutate `user_wallets`; anon/authenticated cannot execute the legacy credit/deposit RPCs; service_role cannot invoke the legacy nonce allocator.
- The wallet view reports `security_invoker=true`. Existing `platform_settings` row count remains 1, `hot_wallet_nonces` remains 4, and staging profile/public projection row counts are both 0. No test user, wallet, balance, trade, deposit or withdrawal was created.
- The staging performance advisor still lists 29 unindexed-FK INFO findings, 29 unused-index INFO findings and 18 RLS-initplan WARN findings. The duplicate-permissive-profile-policy finding was removed. Do not drop unused indexes blindly; test with representative data first.

## Production isolation check

A read-only production check after the staging work still shows zero public base tables with RLS disabled, zero wallet rows, zero canonical user deposit addresses, zero hot-wallet configuration rows and one platform-settings row. No SQL/DDL write was issued to production.

## Important remaining limitation

Staging is **not** schema-equivalent to production. Before this work it had five migration records with zero version overlap against production's 338 applied records; production's 338 applied migration files are all present in the repository, but staging is a separate standalone project, not a Supabase development branch. These security migrations do not recreate the hundreds of missing production tables, triggers, RPCs or constraints. Do not run a blanket reset/replay on the existing staging database or call it production-faithful. A safe schema-faithful staging environment still needs a fresh Supabase branch or a controlled rebuild with cost/data handling approved; production data remains untouched.

After these migrations, staging has 9 migration records (the original five plus these four), while production remains at 338. There are still zero migration-version overlaps between the standalone staging project and production. The repository contains 631 standard production migration files; all 338 production-applied versions are present locally, but the remaining local migrations must be individually classified and must not be replayed wholesale.

## Deployment boundary

The four migrations and all source changes remain local to `wayones/production-hardening-20261215`; no Git commit, push, merge, application deployment, wallet provisioning, chain broadcast, or production financial write was performed. Keep deposits, transfers, escrow/P2P settlement, sweep broadcasts and withdrawals disabled until the full schema-parity, custody signer, KYT, end-to-end financial and operational release gates pass.


## Final source/test snapshot - 2026-12-16

The local branch's current final checks passed after the staging work: TypeScript, test:all (with the explicit disposable-financial-database skip), production-hardening contracts 51/51, Next.js 15.5.31 build with 31/31 pages, worker bundle 483.3 KB, frozen-lockfile dry run and git diff --check. The latest source also removes all unsafe-regex errors, uses a bounded off-platform phone scanner and own-data-property reads for production capability/HD asset allowlists. Direct parser/prototype/wallet-dictionary tests pass 9/9. These are local source changes; no application deploy or production database write occurred.


## Production migration-path isolation

The four 2026-12-16 staging security migrations are stored under supabase/staging-migrations, not supabase/migrations. The same folder also holds three earlier staging/test-only scripts. The staging-migrations README marks all seven scripts as staging/test-only and prohibits moving them into the default production CLI migration directory. The standard supabase/migrations directory now contains 631 files; a fresh comparison confirms all 338 production-applied migration versions remain present there. An automated test asserts all seven staging/test-only scripts stay outside the standard directory.
