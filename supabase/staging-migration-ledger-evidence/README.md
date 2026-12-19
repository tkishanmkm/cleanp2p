# Staging migration ledger evidence

The `.sql.recovered.sql` files in this folder are raw SQL statement strings recovered from `cleanp2p-staging.supabase_migrations.schema_migrations.statements` for migration versions `20261129025936` and `20261129030108`.

**Evidence only. Do not execute, replay, or apply these files to any database.** They do not contain the added fail-closed preflight checks in the guarded recovered-equivalent sources under `supabase/staging-migrations/`. The guarded equivalents are also reconstructions, not byte-identical originals, and are intended only for a disposable staging-schema clone. Neither source pair belongs in `supabase/migrations/`.
