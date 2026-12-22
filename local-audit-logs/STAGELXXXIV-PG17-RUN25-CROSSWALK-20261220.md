# Stage LXXXIV — PG17 run-25 and production-only crosswalk evidence

Date: 2026-12-20

## Hosted PG17 run 25

- Run ID `50572344210`, commit `b99ec3aa848aaebb7bd5ef7a38bf67dfaf675583`.
- PostgreSQL 17.12 full matrix: 34 executed, 33 passed, 1 failed, 0 skipped.
- Migration preflight 685/685; custody contracts 14/14; standalone custody runtime 1/1.
- The sole failure was a fixture changing `asset_networks.is_withdrawal_enabled` while set to `service_role`. The fixture now resets to postgres for the operator configuration change and restores `service_role` for the tested approval RPC.
- Worker-JWT rehearsal now uses an OS-assigned ephemeral TCP port; its previous fixed-port collision is resolved.
- Local typecheck and full production-hardening suite pass (92.99 seconds); final fixture syntax passes. Hosted run 26 is needed for full proof.

## Production-only migration source comparison

- All five named indexes from `20261103200547_index_missing_foreign_keys_and_remove_exact_duplicates.sql` and all 13 from `20261203035224_add_production_foreign_key_indexes.sql` exist in live production by exact name (18/18). This is only index-effect evidence.
- Live/local `pg_proc.prosrc` hashes differ for the profile wallet identity guard, account deletion finalizer/scheduler/invoker/ad-deactivation functions, and P2P reputation function. Those local files are not exact body equivalents of the production definitions.
- Production wallet identity triggers are structurally different: live `wayones_profile_wallet_identity_guard` on profiles; wallets uses `trg_wallets_identity_immutable` with another function. Local candidate defines `wayones_wallet_identity_guard`.
- Keep all four production-only migration ledger rows unmapped. Matching index effects cannot establish the separate auth/RLS optimization effects or whole-migration equivalence.

## Release boundary

Production Supabase remains at 370 migrations through `20261218122210`. No production or persistent staging migration, ACL update, cron change, secret change, deployment, signing, broadcast, balance action or release-control change was performed. Mainnet remains NOT READY.