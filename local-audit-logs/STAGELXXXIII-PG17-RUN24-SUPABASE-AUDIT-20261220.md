# Stage LXXXIII — PG17 run-24 diagnostics and live Supabase audit

Date: 2026-12-20

## Run 24

- GitHub Actions run `50571904784`, source commit `53f0a9a2d4aae87b1958634690185a53de41b1df`.
- PostgreSQL 17.12 matrix: 34 tests executed, 32 passed, 2 failed, zero skipped.
- Passed: 685 valid/unique migration prefixes; custody approval lock-order contracts 14/14; isolated custody migration rehearsal 1/1; P2P 3-trade/reputation/fraud rehearsal; account-deletion lease/maintenance rehearsal; remaining matrix tests.
- Failure A: withdrawal test `count(*) FILTER` expressions returned int8 strings, not JavaScript numbers. Current test diff casts filtered counts to integer.
- Failure B: worker JWT test port `59800 + (process.pid % 80)` collided with another parallel PG17 cluster. Current test diff reserves an OS-assigned ephemeral loopback port using `node:net`.
- Both changes are currently uncommitted in the isolated reconciliation tree. Hosted run 25 must validate them.
- Connected Windows PG17 harnesses are guarded from running under Administrator identities; no attempt was made to bypass the guard.

## Production Supabase advisor/catalog snapshot

- Security: 18 authenticated-executable `SECURITY DEFINER` functions; 4 RLS-enabled/no-policy findings (`private.production_p2p_release_gate`, `public.account_deletion_cleanup_queue`, `public.onchain_kyt_screenings`, `public.trade_chat_limit_requests`); leaked-password protection disabled; insufficient MFA methods warning.
- Performance: 132 unused-index notices. This is informational for a project with very low/zero row volume; do not drop indexes without query/load evidence.
- P2P reputation RPC checks `auth.uid()` against `p_user_id` internally but still grants authenticated EXECUTE; the newer local hardening restricts browser RPC execution and uses a narrowly scoped trigger-depth path for internal counterparty evaluation.
- Wallet identity objects: profile guard and trigger present; wallet index sequence and allocator/provisioning RPCs present with service-role-only execute for allocator functions. Wallet and address identity triggers exist but use distinct legacy trigger/function definitions, and exact unique-index effects differ from local `20261118154249`; classify as partial until every required index, trigger and preflight condition is compared.
- Account deletion: grace-period columns, due-deletion index, queue base table, ad-deactivation trigger and finalizer present. Queue lease/retry fields and claim RPC absent; Cron jobs remain inactive/absent. The no-cron production migration is not equivalent to the complete lease-backed cleanup path.
- Production-only crosswalk entries remain unresolved; do not mark them applied from naming or a subset of matching objects.

## Release boundary

Render still runs the older `main` deployment. Didit remains blocked by unminimised workflow output, disabled webhook, missing compliance profile and transaction-monitoring configuration. Production kill switches and financial controls remain closed. No database write, migration, Auth setting, grant, index, policy, Cron, deployment, secret or financial action occurred.