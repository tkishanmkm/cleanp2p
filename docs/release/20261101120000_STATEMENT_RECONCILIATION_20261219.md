# Statement-level reconciliation: 20261101120000_fix_database_advisor_findings

- **Audit date:** 2026-12-19
- **Repository:** `tkishanmkm/cleanp2p`
- **Branch:** `wayones/full-app-production-closure-20261219`
- **Production Supabase project:** `eaiwgfxoiwxepinvcykg`
- **Scope:** read-only comparison of the complete local migration source with the live PostgreSQL catalog. No SQL or migration-ledger changes were made.

## Decision

**Do not apply or mark the complete migration as semantically satisfied.** Its effects are mixed: most index and service-table controls are already present in production, but its platform-ledger admin-policy rewrite adds an authorization path that bypasses the active-admin predicate used by the live policy. The original migration also contains a precondition that will fail against the current service-table policies.

The migration must remain excluded from any bulk replay. Its individual statements are classified below.

## Statement-by-statement result

### 1. Five foreign-key indexes — already satisfied

All five expected index names and definitions were found on their intended tables:

| Index | Live definition |
|---|---|
| `idx_deposits_user_id` | `deposits(user_id)` |
| `idx_platform_ledger_entries_related_user_id` | `platform_ledger_entries(related_user_id)` |
| `idx_profiles_emergency_frozen_by` | `profiles(emergency_frozen_by)` |
| `idx_sweep_queue_user_id` | `sweep_queue(user_id)` |
| `idx_utxo_reservations_sweep_id` | `utxo_reservations(sweep_id)` |

The observed catalog definitions match the expected ordinary B-tree indexes. No index DDL is required for these five objects.

### 2. Auth-function initplan optimization — no-op

The migration explicitly skips rewriting these predicates because the earlier `20261031120000_remediate_live_database_advisors` migration already performed the optimization. This section makes no live change and is not a reason to replay the migration.

### 3. Platform-ledger admin policy — unsafe authorization expansion

The local migration would change `Admins can view platform ledger` to:

```sql
public.is_admin()
OR EXISTS (
  SELECT 1
  FROM auth.users AS u
  WHERE u.id = (SELECT auth.uid())
    AND (u.raw_app_meta_data ->> 'role') = 'admin'
)
```

The live policy currently uses only `public.is_admin()`. The live helper is SECURITY DEFINER with an empty search path and evaluates:

- `auth.role() = 'service_role'`, or
- `public.is_active_admin_identity(auth.uid())`.

The live `is_active_admin_identity(uuid)` checks profile and account state before granting administrator identity. It rejects banned, suspended, restricted, on-hold, emergency-frozen, minor-restricted, non-active, and other closed/deletion-pending accounts. It recognizes trusted administrator attributes only inside that active-account boundary.

The proposed extra `EXISTS` branch reads the trusted, server-managed `raw_app_meta_data` value directly and does **not** call `is_active_admin_identity` or apply the associated profile-status restrictions. This is not the user-editable `raw_user_meta_data` field; nevertheless, an account whose app-metadata admin role remains set could pass this additional policy branch even when its profile/account status should make it ineligible.

**Classification: reject this policy rewrite.** Preserve the live `is_admin()`-only policy unless a separately designed, reviewed change proves equivalent active-account enforcement. Do not weaken the live policy to make this historical migration fit.

### 4. Explicit deny policies for three service-only security tables — already satisfied

All three expected tables exist, have RLS enabled, and already have one policy with the equivalent browser-role denial semantics:

| Table | Existing policy | Roles | USING | WITH CHECK |
|---|---|---|---|---|
| `user_2fa_pending_enrollments` | `deny_anon_authenticated_access` | anon, authenticated | false | false |
| `user_2fa_recovery_codes` | `deny_anon_authenticated_access` | anon, authenticated | false | false |
| `user_security_audit_logs` | `deny_anon_authenticated_access` | anon, authenticated | false | false |

The local migration's DO block requires each table to have **zero** existing policies before adding its own explicit deny policy. The production tables currently have one deny policy each. Therefore the migration's own precondition would raise an exception at this step if the migration were run as written.

There is no need to add another deny policy: the current policy already denies all rows and writes for both browser roles. Preserve service-role access as currently configured.

## Safe reconciliation outcome

| Statement group | Classification | Action |
|---|---|---|
| Five B-tree indexes | Already satisfied exactly | No DDL |
| Auth-initplan optimization | Explicit no-op | No DDL |
| Platform-ledger policy expansion | Security regression risk | Reject and keep current live policy |
| Three service-table deny policies | Semantically satisfied under different policy names | No DDL |

This proves neither that the entire migration was applied nor that it should be marked applied. The live database has a different but stronger policy state for the three service-only tables, all five indexes already exist, and the proposed platform-ledger rewrite must not be installed. Do not use `migration repair`, manually insert a migration-ledger row, or otherwise claim whole-file equivalence.

## Verification evidence

Read-only production catalog queries confirmed:
- All five index names and exact table/column definitions exist.
- `platform_ledger_entries` has RLS enabled.
- `Admins can view platform ledger` has the live predicate `(SELECT is_admin())` and is scoped to `authenticated`.
- `is_admin()` calls `is_active_admin_identity(auth.uid())` for user sessions.
- `is_active_admin_identity` performs the active/banned/suspended/restricted/frozen/hold/deletion-state checks before recognizing trusted administrator identity.
- Each of the three service-only tables has RLS enabled and one explicit deny-all policy for `anon` and `authenticated`.
- No production schema, policy, privilege, migration ledger, secret, or application setting was changed.

**Final classification: mixed historical migration; do not replay as a whole.** Its already-satisfied effects should remain documented as semantic matches; the policy branch must remain excluded until a separately reviewed secure design is approved.
