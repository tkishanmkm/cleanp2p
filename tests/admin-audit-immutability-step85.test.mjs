import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(path, 'utf8');

const migration = read('supabase/migrations/20261129164500_admin_audit_append_only_and_atomic_admin_audits.sql');
const telemetry = read('src/lib/telemetry.ts');
const adminUnblockHelper = read('src/lib/platform-bulk-actions.ts');
const adminUserBlocksRoute = read('src/app/api/admin/user-blocks/route.ts');
const adminAlertsRoute = read('src/app/api/admin/alerts/route.ts');
const adminAuth = read('src/lib/server-admin-auth.ts');
const adminAuditLayout = read('src/app/adminnarayan/layout.tsx');
const adminAuditExport = read('src/app/adminnarayan/audit-logs/actions.ts');
const roleMigration = read('supabase/migrations/20261129165000_align_atomic_admin_role_audit.sql');
const settingsMigration = read('supabase/migrations/20261129165500_atomic_admin_settings_audit.sql');
const adminUserActions = read('src/app/adminnarayan/users/actions.ts');
const adminSettingsActions = read('src/app/adminnarayan/settings/actions.ts');

test('admin audit rows require actor, timestamp and action; actor FK prevents cascading audit loss', () => {
  assert.match(migration, /ALTER COLUMN admin_id SET NOT NULL/);
  assert.match(migration, /ALTER COLUMN created_at SET NOT NULL/);
  assert.match(migration, /ALTER COLUMN action SET NOT NULL|action_nonempty_check/);
  assert.match(migration, /REFERENCES public\.profiles\(id\) ON DELETE RESTRICT/);
  assert.match(migration, /CHECK \(length\(btrim\(action\)\) > 0\)/);
});

test('admin audit history is append-only, including for service_role', () => {
  assert.match(migration, /CREATE OR REPLACE FUNCTION public\.prevent_admin_audit_log_mutation\(\)/);
  assert.match(migration, /BEFORE UPDATE OR DELETE ON public\.admin_audit_logs/);
  assert.match(migration, /RAISE EXCEPTION 'Administrator audit history is append-only/);
  assert.match(migration, /REVOKE UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER[\s\S]*FROM service_role/);
  assert.match(migration, /GRANT SELECT, INSERT ON TABLE public\.admin_audit_logs TO service_role/);
});

test('system alert resolution validates full admin actor and audits in the same transaction', () => {
  const resolver = migration.slice(
    migration.indexOf('CREATE OR REPLACE FUNCTION public.resolve_system_alert'),
    migration.indexOf('-- Atomic administrator unblock'),
  );
  assert.match(resolver, /auth\.role\(\).*service_role/);
  assert.match(resolver, /public\.verify_admin_login\(p_admin_id, NULL::uuid\)/);
  assert.match(resolver, /FOR UPDATE/);
  assert.match(resolver, /UPDATE public\.system_alerts/);
  assert.match(resolver, /INSERT INTO public\.admin_audit_logs/);
  assert.match(resolver, /SYSTEM_ALERT_RESOLVED/);
  assert.match(resolver, /REVOKE ALL ON FUNCTION public\.resolve_system_alert[\s\S]*FROM PUBLIC, anon, authenticated/);
  assert.match(resolver, /GRANT EXECUTE ON FUNCTION public\.resolve_system_alert[\s\S]*TO service_role, postgres/);
});

test('user unblock validates actor and commits block deletion, profile mirror and audit atomically', () => {
  const unblock = migration.slice(migration.indexOf('CREATE OR REPLACE FUNCTION public.admin_unblock_user_block_atomic'));
  assert.match(unblock, /public\.verify_admin_login\(p_admin_id, NULL::uuid\)/);
  assert.match(unblock, /DELETE FROM public\.user_blocks/);
  assert.match(unblock, /UPDATE public\.profiles/);
  assert.match(unblock, /array_remove/);
  assert.match(unblock, /INSERT INTO public\.admin_audit_logs/);
  assert.match(unblock, /USER_UNBLOCKED_BY_ADMIN/);
  assert.match(unblock, /'audit_logged', true/);
  assert.match(unblock, /GRANT EXECUTE ON FUNCTION public\.admin_unblock_user_block_atomic[\s\S]*TO service_role, postgres/);
  assert.match(unblock, /REVOKE ALL ON FUNCTION public\.admin_unblock_user_block_atomic[\s\S]*FROM PUBLIC, anon, authenticated, service_role/);
});

test('ordinary user security telemetry is never inserted as a privileged admin action', () => {
  assert.match(telemetry, /from\('user_security_audit_logs'\)\.insert/);
  assert.doesNotMatch(telemetry, /from\(['"]admin_audit_logs['"]\)/);
  assert.doesNotMatch(telemetry, /00000000-0000-0000-0000-000000000000/);
});

test('admin unblock endpoint and helper use only the verified admin actor and the atomic RPC', () => {
  assert.match(adminUserBlocksRoute, /!auth\.authorized \|\| !auth\.adminId/);
  assert.match(adminUserBlocksRoute, /adminUnblockUserBlock\(blockId, blockerId, blockedId, adminId\)/);
  assert.match(adminUserBlocksRoute, /uuidPattern\.test/);
  assert.match(adminUnblockHelper, /admin_unblock_user_block_atomic/);
  assert.match(adminUnblockHelper, /p_admin_id: adminId/);
  assert.doesNotMatch(adminUnblockHelper, /from\(["']user_blocks["']\)\.delete/);
  assert.doesNotMatch(adminUnblockHelper, /from\(["']admin_audit_logs["']\)\.insert/);
});

test('system alert route has no unaudited direct-update fallback', () => {
  assert.match(adminAlertsRoute, /resolve_system_alert/);
  assert.match(adminAlertsRoute, /could not be resolved and audited/);
  assert.doesNotMatch(adminAlertsRoute, /from\(['"]system_alerts['"]\)[\s\S]*\.update\(/);
});

test('role, suspension and ban actions use actor-bound atomic audit RPCs, not direct profile writes', () => {
  assert.match(roleMigration, /public\.admin_update_user_role\(/);
  assert.match(roleMigration, /public\.is_active_admin_identity\(p_admin_id\)/);
  assert.match(roleMigration, /INSERT INTO public\.admin_audit_logs/);
  assert.match(roleMigration, /'audit_logged'/);
  assert.doesNotMatch(roleMigration, /target_type/);

  assert.match(adminUserActions, /rpc\("admin_update_user_role"/);
  assert.match(adminUserActions, /rpc\("admin_update_user_status_secure"/);
  assert.match(adminUserActions, /p_admin_id:\s*auth\.adminId/);
  assert.match(adminUserActions, /A ban reason and explicit withdrawal policy are required/);
  assert.doesNotMatch(adminUserActions, /\.from\("profiles"\)[\s\S]*?\.update\(/);
  assert.doesNotMatch(adminUserActions, /logAdminAction\(/);
});

test('marketplace and withdrawal-governance setting mutations are atomic with audit records', () => {
  assert.match(settingsMigration, /public\.admin_update_app_settings_atomic\(/);
  assert.match(settingsMigration, /public\.admin_update_withdrawal_governance_atomic\(/);
  assert.match(settingsMigration, /INSERT INTO public\.admin_audit_logs/);
  assert.match(settingsMigration, /UPDATE public\.platform_settings[\s\S]*max_single_withdrawal_usd/);
  assert.doesNotMatch(settingsMigration, /SET[\s\S]{0,500}withdrawals_enabled\s*=/);
  assert.doesNotMatch(settingsMigration, /SET[\s\S]{0,500}global_kill_switch_active\s*=/);

  assert.match(adminSettingsActions, /rpc\("admin_update_app_settings_atomic"/);
  assert.match(adminSettingsActions, /rpc\("admin_update_withdrawal_governance_atomic"/);
  assert.match(adminSettingsActions, /auth\.supportAdmin === true \|\| auth\.supportReadOnly === true/);
  assert.doesNotMatch(adminSettingsActions, /\.from\("app_settings"\)/);
  assert.doesNotMatch(adminSettingsActions, /\.from\("platform_settings"\)/);
  assert.doesNotMatch(adminSettingsActions, /logAdminAction\(/);
});

test('audit page and export actions run behind server-side full-admin verification', () => {
  assert.match(adminAuth, /verify_admin_login/);
  assert.match(adminAuditLayout, /verifyServerAdmin\(\)/);
  assert.match(adminAuditLayout, /auth\.supportAdmin === true/);
  assert.match(adminAuditExport, /verifyServerAdmin\(\)/);
  assert.match(adminAuditExport, /!auth\.adminId/);
  assert.match(adminAuditExport, /auth\.supportAdmin === true/);
});
