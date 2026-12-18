# Staging-only migrations

This directory contains staging/test-only SQL and is deliberately outside the
default Supabase CLI production migration path.

**Do not move these files into supabase/migrations or run them against the
production paxonesflow project.** A routine production Supabase migration push
must not pick up scripts from this directory.

As of 2026-12-16 this directory contains seven staging/test-only scripts:
- Three earlier staging/test support migrations dated 2026-11-28.
- Four security reconciliation migrations applied to cleanp2p-staging
  (project tazvjyrdondcrdrkggqe):
  - 20261216071932_staging_schema_security_hardening
  - 20261216072056_tighten_user_wallets_view_grants
  - 20261216072249_consolidate_profile_read_policy
  - 20261216072848_optimize_wallet_rls_initplans

The four security versions remain recorded in the staging project's migration
history. Production paxonesflow has a separate 338-version history and is not
schema-equivalent to staging. These scripts are preserved as staging audit and
replay evidence only. Any production migration must be separately authored,
reviewed and rehearsed against a disposable production-schema clone.
