# Staging-only migrations

This directory contains staging/test-only SQL and is deliberately outside the
default Supabase CLI production migration path.

**Do not move these files into supabase/migrations or run them against the
production paxonesflow project.** A routine production Supabase migration push
must not pick up scripts from this directory.

As of 2026-12-19 this directory contains nine staging/test-only scripts:
- Three earlier staging/test support migrations dated 2026-11-28.
- Two recovered-equivalent Step 51 withdrawal ACL migrations (2026-11-29):
  - 20261129025936_step51_withdrawal_legacy_rpc_acl_lockdown
  - 20261129030108_step51_withdrawal_worker_rpc_acl_lockdown
- Four security reconciliation migrations applied to cleanp2p-staging
  (project tazvjyrdondcrdrkggqe):
  - 20261216071932_staging_schema_security_hardening
  - 20261216072056_tighten_user_wallets_view_grants
  - 20261216072249_consolidate_profile_read_policy
  - 20261216072848_optimize_wallet_rls_initplans

The two Step 51 source files are explicitly reconstructed equivalents, not
byte-for-byte originals. Their original operator artifacts were not recovered
from Git or this checkout. The reconstructions use the staging ledger names,
the contemporaneous Step 51 progress record, and surviving live ACL state.
They are guarded by exact function-signature, SECURITY DEFINER and postgres
owner preflights, and are covered by a local regression test.

All nine versions are recorded in the cleanp2p-staging migration history.
Do not replay them against that already-migrated project. They are retained
for lineage completeness and disposable-clone rehearsal only. Production
paxonesflows has a separate migration history and is not schema-equivalent to
staging. Any production migration must be separately authored, reviewed and
rehearsed against a disposable production-schema clone.

Raw SQL statement strings independently extracted from the staging migration ledger are archived under supabase/staging-migration-ledger-evidence/ for provenance/audit evidence only. That directory is not a migration source and must not be executed. The guarded recovered-equivalent scripts in this directory remain the only candidates for disposable-clone rehearsal.
