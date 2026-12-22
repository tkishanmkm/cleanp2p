# P2P forward-migration preflight and transactional rehearsal

- **Audit date:** 2026-12-19
- **Repository:** `tkishanmkm/cleanp2p`
- **Branch:** `wayones/full-app-production-closure-20261219`
- **Production Supabase project:** `eaiwgfxoiwxepinvcykg`
- **Non-production rehearsal project:** `tazvjyrdondcrdrkggqe`
- **Original scope:** read-only production preflight, bounded PostgreSQL 17.11 transactional rehearsal, rollback verification. At the time, no production changes and no persistent staging changes were made. On 2026-12-20 five P2P/custody database hotfixes in this report and the companion custody audit were subsequently applied individually through the Supabase migration service.

## Executive decision

This document records the original 19 December preflight and subsequent isolated production hotfixes. All five original migrations are now applied under Supabase service-generated versions: appeal ownership (`20261220054417`), active-trade count (`20261220070217`), capacity/reputation trigger-context (`20261220073514`), pending-appeal uniqueness (`20261220073702`), and MFA search-path hardening (`20261220074816`). The overlapping helper-ACL/call-graph guard was also applied separately as `20261220073725`; the custody Vault RPC hotfix is `20261220053225` in the companion custody report. Hosted runs 61/62 on reconciled commit `62fdf275` verified the exact renamed files, MFA AAL2 rehearsal, P2P dual-source rewrite, and full 35-test matrix (zero failures/skips).

1. `20261220054417_harden_p2p_appeal_reference_ownership.sql`
2. `20261220074816_harden_mfa_security_definer_search_path.sql`
3. `20261220070217_fail_closed_active_trade_count_rpc.sql`
4. `20261220073514_fail_closed_p2p_capacity_rpc.sql`
5. `20261220073702_prevent_duplicate_pending_p2p_appeals.sql`

**This is not authorization to bulk-deploy the unrelated pending migration backlog to production.** The connected staging project has only nine migration-ledger entries and does not have the production P2P/MFA schema. The rehearsal therefore used temporary compatibility objects inside a single transaction. A production-equivalent staging restore, complete migration-history reconciliation, reviewed deployment path, and post-deploy regression remain mandatory. All production trade, ad, transfer, deposit-credit, and withdrawal controls must stay closed.

## Production preflight findings (read-only)

At the time of this original preflight, production PostgreSQL was 17.6 and the latest recorded migration was `20261218122210 use_aal2_session_helper_in_rls`. As of the 20 December reconciliation, all five original migrations and the separate helper ACL guard are applied under Supabase service-generated versions `20261220054417`, `20261220070217`, `20261220073514`, `20261220073702`, `20261220073725`, and `20261220074816`; the custody Vault RPC guard is `20261220053225`.

The exact live function and data checks at the original 19 December preflight returned the historical observations below. The current 20 December postflight supersedes the MFA search-path rows: migration `20261220074816` has now set both helper paths to empty while preserving their ACLs.

| Check | Observed result |
|---|---|
| `assert_current_session_aal2(boolean)` search path | `public, auth, pg_temp` (not empty) |
| `user_has_verified_supabase_totp(uuid)` search path | `public, auth, pg_temp` (not empty) |
| Reputation RPC's expected rewrite anchor | Present |
| Reputation RPC already trigger-aware | No at original preflight; fixed by production migration `20261220073514` |
| Active-trade count missing-subject guard | Missing at original preflight; fixed by production migration `20261220070217` |
| P2P capacity missing-subject guard | Missing at original preflight; fixed by production migration `20261220073514` |
| Pending duplicate appeal groups by restriction | 0 at original preflight; partial unique index now present (`20261220073702`) |
| Pending duplicate appeal groups by event | 0 at original preflight; partial unique index now present (`20261220073702`) |
| Pending duplicate appeal groups by trade | 0 at original preflight; partial unique index now present (`20261220073702`) |

The live `p2p_appeals` table contains the expected `user_id`, `restriction_id`, `event_id`, `trade_id`, `reason`, `evidence_refs`, and `status` columns. Existing ordinary lookup indexes are present; the three new partial unique pending-appeal indexes are not present.

At the time of the original 19 December preflight, the existing `submit_p2p_appeal(uuid,uuid,uuid,text,jsonb)` was the earlier implementation and did not perform full event/trade ownership and linkage checks. This gap was closed by the separately applied production migration `20261220054417_harden_p2p_appeal_reference_ownership.sql`.

## Intended application order and migration contracts

### 1. `20261220054417_harden_p2p_appeal_reference_ownership.sql`

Replaces `submit_p2p_appeal` with a self-service ownership boundary. It requires an authenticated subject, validates the reason and evidence payload shape/size, checks restriction ownership, responsibility-event ownership, trade participation, and linkage between supplied restriction/event/trade references. It revokes execution from PUBLIC, anon and service_role, and grants EXECUTE only to authenticated users. The application route uses the caller's authenticated Supabase client; it does not use the service-role client for the insert.

**Applied 2026-12-20:** Supabase recorded this migration as `20261220054417`. The production baseline had 17/17 expected columns, zero existing appeals, and postflight confirmed postgres owner, SECURITY DEFINER, empty search_path, authenticated EXECUTE true, and service_role/anon EXECUTE false. Hosted PG17 run 49/50 passed the P2P safety rehearsal including valid self-owned and cross-user/reference-link rejection scenarios.

### 2. `20261220074816_harden_mfa_security_definer_search_path.sql`

Sets `search_path = ''` for the two existing SECURITY DEFINER helpers:
- `public.assert_current_session_aal2(boolean)`
- `public.user_has_verified_supabase_totp(uuid)`

**Preconditions:** both exact function signatures must exist. Their bodies must continue to use schema-qualified object references and catalog-qualified built-ins.

**Applied 2026-12-20:** Supabase recorded version `20261220074816`. Postflight confirms both functions remain postgres-owned SECURITY DEFINER routines with `search_path=""`; authenticated and service_role EXECUTE remain true and anon EXECUTE remains false. Hosted branch run 61 and PR run 62 on the then-current reconciled commit passed the MFA AAL2 rehearsal and full 35-test PG17 migration matrix.

### 3. `20261220070217_fail_closed_active_trade_count_rpc.sql`

Replaces `count_user_active_trades(uuid)`. Authenticated calls require a non-null JWT subject. A user may request their own count directly inside trusted trigger evaluation; counterparty evaluation is permitted only while a database trigger is on-stack. Other callers must be the trusted service/database roles. The function has an empty search path and tightly scoped grants.

**Applied 2026-12-20:** Supabase recorded version `20261220070217`. Postflight confirms postgres ownership, SECURITY DEFINER, empty search_path, authenticated/anon EXECUTE false, service_role/postgres EXECUTE true, and the existing postgres-owned ad-enforcement trigger can still call the helper. Hosted runs 51/52 passed the P2P rehearsal with the SQL body before final migration-filename reconciliation; the current branch is being rerun with the renamed file and expanded assertions.

### 4. `20261220073514_fail_closed_p2p_capacity_rpc.sql`

Replaces `get_user_p2p_trade_capacity(uuid)` with non-null subject/self-scope checks, revokes direct authenticated/anon execution and retains the service-role server route. It also patches `compute_user_p2p_30d_reputation(uuid)` to permit counterparty evaluation only while a database trigger is on-stack, and revokes direct authenticated/anon execution while preserving service-role and postgres-owned trigger access. The dynamic preflight recognizes either of two reviewed declaration generations and pairs each only with its complete matching identity block. The production-generation anchor includes both its null-ID check and its later self-only role/UID predicate; both are replaced together. Unknown or mixed generations abort. Postflight checks postgres ownership, SECURITY DEFINER, empty search_path, final ACLs, the caller-boundary marker, the trigger-depth rule, removal of the old `IF v_role NOT IN ('service_role','postgres')` predicate, and the postgres-owned trigger call path. The disposable P2P rehearsal now applies the migration on both generations and repeats the production-generation rewrite to verify idempotency.

**Applied 2026-12-20:** Supabase recorded version `20261220073514`. Postflight confirms capacity and reputation routines are postgres-owned SECURITY DEFINER with empty search_path, authenticated/anon EXECUTE false and service_role/postgres EXECUTE true. The reputation trigger-depth boundary is present, the old self-only predicate is absent, and the three trusted postgres-owned trigger callers remain intact. Hosted run 59 on commit `17421616` passed the full PG17 matrix 35/35, including both supported source-generation rewrites.

### 5. `20261220073702_prevent_duplicate_pending_p2p_appeals.sql`

Checks for existing duplicate pending appeal groups and aborts if any exist. It then creates three partial unique indexes enforcing one pending appeal per user/reference for restriction, event, and trade. Production preflight reported zero duplicate groups and zero appeal rows. Applied 2026-12-20 as Supabase version `20261220073702`; independent postflight confirms all three partial unique indexes exist and the appeal table remains empty.

### 6. `20261220073725_restrict_p2p_helper_rpc_acl.sql` (separate applied helper-ACL guard)

Checks the production call graph for the three reviewed postgres-owned SECURITY DEFINER trigger helpers that invoke active-trade count/reputation, and confirms no database function directly invokes the capacity RPC. It accepts either original or already-revoked authenticated grant state as its starting point, then enforces the final least-privilege ACL: authenticated/anon EXECUTE false and service_role/postgres execution true for the three helper RPCs. Unknown callers or altered ownership/SECDEF state abort rather than silently broadening the allowlist.

**Applied 2026-12-20:** Supabase recorded version `20261220073725`. Independent production postflight confirms all three helper RPCs are postgres-owned SECURITY DEFINER with empty `search_path`, authenticated/anon EXECUTE false, service_role/postgres EXECUTE true; the three reviewed postgres-owned trigger callers remain installed. Hosted run 59 validated the migration in the complete PG17 P2P rehearsal after the function-boundary and pending-appeal migrations.

## PostgreSQL 17.11 transactional rehearsal

The connected non-production project is intentionally incomplete: it has nine migration-ledger entries, latest `20261216072848 optimize_wallet_rls_initplans`, and does not contain the P2P appeal/restriction/event tables or MFA functions found in production.

A bounded rehearsal was therefore run in one explicit transaction. It:
- Added only transaction-local compatibility columns to the staging `trades` table.
- Created temporary minimal P2P support tables and MFA helper signatures.
- Applied the SQL bodies for the five original migrations in their dependency order, followed by the helper-ACL guard (the file-level BEGIN/COMMIT wrappers were omitted so the whole rehearsal remained one transaction).
- Verified empty MFA helper search paths and successful execution of the reputation patch anchor.
- Tested authenticated self-access success and cross-user/missing-subject denial for active-trade count, capacity, and reputation.
- Tested a trigger-depth path evaluating both buyer and seller while the JWT role remained authenticated. A purpose-built rehearsal trigger table was used instead of inserting a trade into the incomplete staging `trades` table; this avoided bypassing its foreign-key dependency on `auth.users`.
- Tested valid self-owned appeal submission, cross-user restriction denial, and duplicate pending appeal rejection.
- Confirmed all three partial unique indexes were created inside the transaction.
- Applied the helper-ACL migration after function hardening and verified the final backend-only ACLs and the reviewed trigger-side caller graph.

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

Do not run `supabase db push`, `supabase migration repair`, raw production SQL, or manual migration-ledger edits as a shortcut. The six isolated security migrations were sent individually through the Supabase migration-apply service after exact preflight and hosted PostgreSQL rehearsal; each service-generated version was then reconciled to its local filename and test references.

The broader reconciliation remains unresolved: production currently has **376** migration-ledger rows. The historical repository inventory includes local-only unmatched migrations and alternate-timestamp/name matches, alongside recovered production-only migration statements. The exact current inventory must be regenerated before any broader rollout. These files require semantic reconciliation before selecting any production deployment route. A normal bulk push could apply unrelated historical schema changes.

Before deployment:
1. Finish statement/object-level reconciliation of the remaining migration-history differences.
2. Restore a dedicated staging database from a scrubbed, production-equivalent baseline.
3. Run the complete current P2P PostgreSQL 17 regression suite against that baseline, including the actual `trg_sync_user_ad_capacity_visibility` trigger and its security-definer call chain.
4. Run Supabase security/performance advisors and review function owners, `search_path`, ACLs, RLS policies, trigger depth assumptions, and partial-index query plans.
5. Apply only through a reviewed forward-only migration release process after the history is reconciled.
6. Verify the production migration ledger and all function definitions, grants, search paths, trigger behavior, unique indexes, and application tests after deployment.

No production changes were made during the original 19 December preflight. On 20 December, the following targeted database-only migrations were applied separately: appeal ownership `20261220054417`, active-trade count `20261220070217`, capacity/reputation `20261220073514`, pending-appeal uniqueness `20261220073702`, and helper ACL/call-graph `20261220073725`; the custody Vault RPC hotfix is `20261220053225` in the companion custody audit. No secret values, environment variables, feature flags, app deployments or financial controls were changed.

## Current release status

**All seven targeted custody/P2P/MFA database hardening migrations are applied and independently postflight verified. The MFA helper search paths are empty; authenticated/service-role grants are preserved and anon remains denied. Mainnet release: NOT READY.**

Keep trading, advertising, transfers, deposit credit, withdrawals, signer dispatch, and other financial release gates closed until the complete database, signer, KYT, backup/restore, worker, and application release gates have passed.
