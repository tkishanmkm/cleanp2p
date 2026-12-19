# Admin RPC authentication reconciliation

- **Audit date:** 2026-12-19
- **Repository:** `tkishanmkm/cleanp2p`
- **Branch:** `wayones/full-app-production-closure-20261219`
- **Production Supabase project:** `eaiwgfxoiwxepinvcykg`
- **Non-production rehearsal project:** `tazvjyrdondcrdrkggqe`
- **Scope:** read-only production catalog inspection, forward-only source migration, bounded PostgreSQL 17.11 transactional rehearsal. No production writes.

## 1. Admin-login service-role identity

Production function `public.verify_admin_login(uuid,uuid)` is SECURITY DEFINER, owned by `postgres`, and has `search_path = ''`. Its current ACL is:
- `anon`: no execute.
- `authenticated`: execute.
- `service_role`: execute.

The live function already contains both self-identity comparisons (the two optional target IDs must equal `auth.uid()` for non-service callers) and calls `public.is_active_admin_identity(v_uid)` before returning administrator access. It also returns a denial if the authenticated subject is missing.

However, its service-role branch currently accepts either `auth.role() = 'service_role'` **or** `current_setting('role', true) = 'service_role'`. That second alternative is not a signed JWT claim. The role catalog shows that the `authenticated` and `anon` database roles do not have SET membership in `service_role`; the connected SQL audit session itself runs as `postgres`, so a role-setting probe from that session is not proof of what a normal hosted REST client can set. No direct client exploit has been established.

A narrow forward migration was added:

`supabase/migrations/20261219201000_harden_admin_login_service_role_jwt.sql`

It replaces only the dual JWT/session-role condition with the JWT-only condition `IF auth.role() = 'service_role' THEN`. A whitespace-tolerant exact pattern requires exactly one legacy condition; a literal text count verifies exactly one hardened condition. The post-patch checks also require the absence of the session-role GUC reference, both existing self-scope comparisons, and the active-admin helper call. Unexpected function drift aborts the migration. No ACL statements are changed.

### Rehearsal result

The exact committed migration body was run twice within one transaction against a temporary PostgreSQL 17.11 function fixture representing the live guard and self-scope logic.

Passed assertions:
- Authenticated JWT with no subject is rejected even when the test session role setting is `service_role`.
- Authenticated caller supplying their own ID succeeds.
- Authenticated caller supplying another user's ID is denied.
- A service-role JWT can inspect an explicitly supplied target.
- The active-admin helper call and both self-scope checks remain in the function definition.
- Existing execute privileges remain: anon denied; authenticated and service_role allowed.
- Reapplying the migration is idempotent.

The first two rehearsal attempts stopped at intentionally strict verification checks because the temporary fixture omitted a live helper call / used a brittle literal-pattern check. Those attempts rolled back. The assertions were corrected without weakening the production migration; the successful run then passed.

Post-rollback check:
- Staging migration ledger remains **9** rows, latest `20261216072848 optimize_wallet_rls_initplans`.
- Temporary `verify_admin_login` function: absent.
- Temporary `is_active_admin_identity` helper: absent.
- Staging `profiles` rows: 0.
- Staging `trades` rows: 0.

This is a bounded function-body and authorization-branch rehearsal, not a full production-equivalent database integration test.

## 2. Related historical migration semantic matches

### `20261019130000_remove_user_metadata_admin_trust_from_trade_rpcs.sql`

The migration targets five trade functions:
- `mark_p2p_trade_paid(uuid,uuid,text)`
- `raise_trade_dispute(uuid,uuid,text)`
- `resolve_trade_dispute(uuid,text,uuid,uuid)`
- `expire_p2p_trade(uuid)`
- `cancel_expired_p2p_trades()`

All five functions exist in production and have **zero** `raw_user_meta_data` references. The targeted user-editable metadata admin decision has already been removed from the current definitions. `cancel_expired_p2p_trades()` still has one `raw_app_meta_data` reference; that is the separate server-managed Auth metadata field and must not be confused with user-editable `raw_user_meta_data`.

**Classification:** targeted effect semantically satisfied; do not replay the historical function rewrite.

### `20261019150000_harden_security_definer_search_paths.sql`

All six target functions exist and have `search_path = ''`:
- `cancel_p2p_trade(uuid,uuid,text)`
- `get_emergency_mode()`
- `get_user_2fa_status(uuid)`
- `initiate_didit_kyc(uuid,text)`
- `mark_p2p_trade_paid(uuid,uuid,text)`
- `raise_trade_dispute(uuid,uuid,text)`

**Classification:** targeted search-path effects semantically satisfied; do not replay the historical ALTER statements.

## 3. Relationship to trade RPC caller fallback migration

The related local-only migration `20261019100100_restrict_trusted_caller_id_fallback_to_service_role.sql` expects a legacy regex anchor immediately before the caller-ID NULL check. That anchor does not match the current four live trade RPCs because those definitions contain a separate session-role/JWT guard before the null check.

The new forward migration `20261219200000_harden_trade_rpc_service_role_jwt_fallback.sql` patches the actual current guard in these four functions:
- `initiate_trade_with_escrow(..., p_caller_id uuid)`
- `mark_p2p_trade_paid(uuid,uuid,text)`
- `cancel_p2p_trade(uuid,uuid,text)`
- `raise_trade_dispute(uuid,uuid,text)`

Its PostgreSQL 17.11 transaction passed the exact committed migration body twice, checked no `current_setting('role', true)` remained in the four targets, preserved grants, denied an authenticated JWT on the two authenticated-callable functions when subject was missing, retained the service-role JWT fallback for all four, and rolled back with the staging ledger unchanged at nine rows.

## 4. Production deployment status

No production function, grant, policy, migration record, setting, or secret was changed.

Both new JWT-only migrations remain **local branch source only**. Do not apply manually or use migration history repair. They must go through the reviewed forward-only release route only after complete migration-history reconciliation and a production-equivalent staging rehearsal.

**Classification: admin RPC migration source and bounded rehearsal PASS; production deployment BLOCKED; mainnet NOT READY.** Keep all financial and P2P release controls closed until the full production release gate passes.
