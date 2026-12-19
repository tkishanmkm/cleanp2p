# P2P forward-migration preflight and transactional rehearsal

- **Audit date:** 2026-12-19
- **Repository:** `tkishanmkm/cleanp2p`
- **Branch:** `wayones/full-app-production-closure-20261219`
- **Production Supabase project:** `eaiwgfxoiwxepinvcykg`
- **Non-production rehearsal project:** `tazvjyrdondcrdrkggqe`
- **Scope:** read-only production preflight, bounded PostgreSQL 17.11 transactional rehearsal, rollback verification. No production changes and no persistent staging changes.

## Executive decision

The five forward migrations below are now source-inspected and have passed a bounded transactional rehearsal on the connected PostgreSQL 17.11 non-production project:

1. `20261219170000_harden_p2p_appeal_reference_ownership.sql`
2. `20261219180000_harden_mfa_security_definer_search_path.sql`
3. `20261219190000_fail_closed_active_trade_count_rpc.sql`
4. `20261219191000_fail_closed_p2p_capacity_rpc.sql`
5. `20261219192000_prevent_duplicate_pending_p2p_appeals.sql`

**This is not authorization to deploy these migrations to production.** The connected staging project has only nine migration-ledger entries and does not have the production P2P/MFA schema. The rehearsal therefore used temporary compatibility objects inside a single transaction. A production-equivalent staging restore, complete migration-history reconciliation, reviewed deployment path, and post-deploy regression remain mandatory. All production trade, ad, transfer, deposit-credit, and withdrawal controls must stay closed.

## Production preflight findings (read-only)

Production PostgreSQL is 17.6. The latest recorded migration remains `20261218122210 use_aal2_session_helper_in_rls`. None of the five migration versions above is recorded as applied.

The exact live function and data checks returned:

| Check | Observed result |
|---|---|
| `assert_current_session_aal2(boolean)` search path | `public, auth, pg_temp` (not empty) |
| `user_has_verified_supabase_totp(uuid)` search path | `public, auth, pg_temp` (not empty) |
| Reputation RPC's expected rewrite anchor | Present |
| Reputation RPC already trigger-aware | No |
| Active-trade count missing-subject guard | Missing |
| P2P capacity missing-subject guard | Missing |
| Pending duplicate appeal groups by restriction | 0 |
| Pending duplicate appeal groups by event | 0 |
| Pending duplicate appeal groups by trade | 0 |

The live `p2p_appeals` table contains the expected `user_id`, `restriction_id`, `event_id`, `trade_id`, `reason`, `evidence_refs`, and `status` columns. Existing ordinary lookup indexes are present; the three new partial unique pending-appeal indexes are not present.

The existing `submit_p2p_appeal(uuid,uuid,uuid,text,jsonb)` is still the earlier implementation in production. It checks authenticated identity and a restriction owner, but does not yet perform the full event/trade ownership and linkage checks in migration `20261219170000`.

## Intended application order and migration contracts

### 1. `20261219170000_harden_p2p_appeal_reference_ownership.sql`

Replaces `submit_p2p_appeal` with a self-service ownership boundary. It requires an authenticated subject, validates the reason and evidence payload shape/size, checks restriction ownership, responsibility-event ownership, trade participation, and linkage between supplied restriction/event/trade references. It revokes public/anonymous execution and grants the intended authenticated/service roles.

**Preconditions:** the current `p2p_appeals`, `p2p_user_restrictions`, and `p2p_responsibility_events` schema, including `evidence_event_ids`, and the current trade participant identifiers must be verified against the production baseline.

### 2. `20261219180000_harden_mfa_security_definer_search_path.sql`

Sets `search_path = ''` for the two existing SECURITY DEFINER helpers:
- `public.assert_current_session_aal2(boolean)`
- `public.user_has_verified_supabase_totp(uuid)`

**Preconditions:** both exact function signatures must exist. Their bodies must continue to use schema-qualified object references and catalog-qualified built-ins.

### 3. `20261219190000_fail_closed_active_trade_count_rpc.sql`

Replaces `count_user_active_trades(uuid)`. Authenticated calls require a non-null JWT subject. A user may request their own count directly; counterparty evaluation is permitted only while a database trigger is on-stack. Other callers must be the trusted service/database roles. The function has an empty search path and tightly scoped grants.

### 4. `20261219191000_fail_closed_p2p_capacity_rpc.sql`

Replaces `get_user_p2p_trade_capacity(uuid)` with strict self-only/missing-subject checks, and patches `compute_user_p2p_30d_reputation(uuid)` to permit counterparty evaluation only while a database trigger is on-stack. The migration contains a fail-closed text-anchor guard: if the expected existing reputation function body is not found and the trigger-depth guard is not already present, the migration aborts rather than applying an uncertain rewrite.

**Production preflight specifically verified that the expected old anchor is present and that the trigger-depth condition is not already present.** Recheck this immediately before application because any intervening function replacement can change the patch input.

### 5. `20261219192000_prevent_duplicate_pending_p2p_appeals.sql`

Checks for existing duplicate pending appeal groups and aborts if any exist. It then creates three partial unique indexes enforcing one pending appeal per user/reference for restriction, event, and trade. Production preflight currently reports zero duplicate groups for all three dimensions.

## PostgreSQL 17.11 transactional rehearsal

The connected non-production project is intentionally incomplete: it has nine migration-ledger entries, latest `20261216072848 optimize_wallet_rls_initplans`, and does not contain the P2P appeal/restriction/event tables or MFA functions found in production.

A bounded rehearsal was therefore run in one explicit transaction. It:
- Added only transaction-local compatibility columns to the staging `trades` table.
- Created temporary minimal P2P support tables and MFA helper signatures.
- Applied the SQL bodies for all five migrations in the order above (the file-level BEGIN/COMMIT wrappers were omitted so the whole rehearsal remained one transaction).
- Verified empty MFA helper search paths and successful execution of the reputation patch anchor.
- Tested authenticated self-access success and cross-user/missing-subject denial for active-trade count, capacity, and reputation.
- Tested a trigger-depth path evaluating both buyer and seller while the JWT role remained authenticated. A purpose-built rehearsal trigger table was used instead of inserting a trade into the incomplete staging `trades` table; this avoided bypassing its foreign-key dependency on `auth.users`.
- Tested valid self-owned appeal submission, cross-user restriction denial, and duplicate pending appeal rejection.
- Confirmed all three partial unique indexes were created inside the transaction.

**Rehearsal result: PASS.** Returned assertions: both MFA search paths empty; reputation trigger-depth patch installed; one pending test appeal present inside the transaction; all three partial unique indexes present.

A first fixture attempt against the staging `trades` table correctly failed its foreign-key check because the table requires existing `auth.users` records. That attempt was rolled back. The successful rehearsal did not disable or bypass the constraint and did not create synthetic Auth users.

### Post-rollback verification

A separate read-only query after the successful rehearsal returned:
- Staging migration ledger still exactly **9 rows**, latest `20261216072848`.
- Staging trade row count still **0**.
- **0** temporary P2P tables.
- **0** compatibility columns added to `trades`.
- **0** rehearsal functions and triggers.
- **0** temporary MFA helper functions.

The staging rehearsal is deliberately classified as a **bounded SQL-body and authorization-path rehearsal**, not a full production-schema integration rehearsal. It does not establish that the entire live trigger graph, all RLS policies, all grants, and all application flows work on a restored production-equivalent database.

## Production application blockers

Do not run `supabase db push`, `supabase migration repair`, raw production SQL, or manual migration-ledger edits as a shortcut.

The broader reconciliation remains unresolved: production has 370 migration-ledger rows, while the repository inventory includes 181 local-only unmatched migrations and 26 alternate-timestamp/name matches, alongside recovered production-only migration statements. These files require semantic reconciliation before selecting any production deployment route. A normal bulk push could apply unrelated historical schema changes before reaching these five new versions.

Before deployment:
1. Finish statement/object-level reconciliation of the remaining migration-history differences.
2. Restore a dedicated staging database from a scrubbed, production-equivalent baseline.
3. Run the complete current P2P PostgreSQL 17 regression suite against that baseline, including the actual `trg_sync_user_ad_capacity_visibility` trigger and its security-definer call chain.
4. Run Supabase security/performance advisors and review function owners, `search_path`, ACLs, RLS policies, trigger depth assumptions, and partial-index query plans.
5. Apply only through a reviewed forward-only migration release process after the history is reconciled.
6. Verify the production migration ledger and all function definitions, grants, search paths, trigger behavior, unique indexes, and application tests after deployment.

No production SQL, migration state, secrets, environment variables, feature flags, or service deployments were changed during this work.

## Current release status

**P2P migration source and bounded rehearsal: PASS. Production deployment: BLOCKED. Mainnet release: NOT READY.**

Keep trading, advertising, transfers, deposit credit, withdrawals, signer dispatch, and other financial release gates closed until the complete database, signer, KYT, backup/restore, worker, and application release gates have passed.
