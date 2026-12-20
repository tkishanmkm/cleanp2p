# Recovered production migration statements — audit archive only

**Recovered:** 2026-12-19
**Source:** Read-only extraction from `supabase_migrations.schema_migrations.statements` in production project `eaiwgfxoiwxepinvcykg` (`paxonesflows`).
**Purpose:** Preserve the exact SQL statement text recorded by the live production migration ledger for five production versions that had no matching local migration filename.

These files are intentionally stored outside `supabase/migrations/`. They are **not** part of the default Supabase CLI migration chain and must not be moved into that directory or applied through `supabase db push`.

| Production version | Ledger name | Recorded SQL characters | Rollback statements |
|---|---|---:|---:|
| `20261218120848` | `restore_account_deletion_grace_period_no_cron` | 8,943 | 0 |
| `20261218121435` | `profile_wallet_identity_guard_current_schema` | 4,971 | 0 |
| `20261218121925` | `optimize_auth_rls_and_index_new_foreign_keys` | 4,027 | 0 |
| `20261218122121` | `enforce_self_scope_p2p_reputation_rpc` | 6,608 | 0 |
| `20261218122210` | `use_aal2_session_helper_in_rls` | 1,627 | 0 |

Each ledger row contained one recorded SQL statement and an empty rollback array. The files preserve the statement strings returned by the database ledger; they do not reconstruct the operator's original shell history or prove that a separately named local migration is semantically equivalent.

**Safety rules**
- Do not replay these files against production or the existing staging project; these versions are already recorded as applied in production.
- The staging project has only nine migration records and is not schema-equivalent to production.
- Before any future schema rollout, compare the recovered SQL with the current live schema and local candidate migrations, then use a new forward-only migration after an external backup/restore drill and disposable PostgreSQL 17 rehearsal.
- The SHA-256 manifest records local archive integrity only.
- A bounded scan found no PEM private-key block, JWT literal, AWS access-key pattern, or obvious long credential assignment. This is not a comprehensive secrets audit.


## Crosswalk refresh — 2026-12-20

The live production ledger now confirms these four archived statements remain production-only. The current crosswalk marks each as production_only_unmapped_source_recovered: exact statement text is preserved in this audit archive, but none is semantically mapped to a local migration. They are not normal Supabase migrations, must not be moved into supabase/migrations/, and must never be replayed. Archive presence proves source recovery only, not effect equivalence.
