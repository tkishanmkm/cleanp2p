import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const migration = readFileSync(
  'supabase/migrations/20261201040122_harden_active_admin_identity_for_privileged_rpcs.sql',
  'utf8',
);
const loginMigration = readFileSync(
  'supabase/migrations/20261201040646_harden_verify_admin_login_account_eligibility.sql',
  'utf8',
);

test('canonical active-admin identity rejects all restricted and inactive account states', () => {
  for (const flag of [
    'is_banned',
    'is_suspended',
    'is_restricted',
    'is_on_hold',
    'is_emergency_frozen',
    'is_minor_restricted',
  ]) {
    assert.ok(migration.includes(`coalesce(p.${flag}, false) = false`));
  }
  assert.match(migration, /lower\(coalesce\(p\.status::text, ''\)\) = 'active'/i);
  assert.match(migration, /p\.account_status[\s\S]*'deletion_pending'/i);
  assert.match(migration, /raw_app_meta_data->>'role'/i);
  assert.match(migration, /public\.app_admins/i);
});

test('withdrawal approval and rejection both require canonical active-admin verification', () => {
  const approve = migration.split('CREATE OR REPLACE FUNCTION public.approve_withdrawal')[1]
    ?.split('$function$;')[0] || '';
  const reject = migration.split('CREATE OR REPLACE FUNCTION public.reject_withdrawal_pending_approval')[1]
    ?.split('$function$;')[0] || '';
  assert.match(approve, /NOT public\.is_active_admin_identity\(p_admin_id\)/i);
  assert.match(reject, /NOT public\.is_active_admin_identity\(p_admin_id\)/i);
  assert.match(approve, /FOR UPDATE/i);
  assert.match(reject, /FOR UPDATE/i);
  assert.match(reject, /wreject_/i);
  assert.match(reject, /admin_audit_logs/i);
});

test('privileged withdrawal RPCs remain service-role only and use an empty search path', () => {
  for (const signature of [
    'public.approve_withdrawal(uuid, uuid)',
    'public.reject_withdrawal_pending_approval(uuid, uuid, text)',
  ]) {
    const section = migration.slice(migration.indexOf(`REVOKE ALL ON FUNCTION ${signature}`));
    assert.match(section, /FROM PUBLIC, anon, authenticated/i);
    assert.match(section, /TO service_role, postgres/i);
  }
  assert.match(migration, /SECURITY DEFINER[\s\S]*?SET search_path = ''/i);
  assert.match(migration, /REVOKE ALL ON FUNCTION public\.is_active_admin_identity\(uuid\) FROM PUBLIC, anon, authenticated, service_role/i);
});

test('verify_admin_login denies every restricted account state and preserves self-identity binding', () => {
  for (const flag of [
    'is_banned',
    'is_suspended',
    'is_restricted',
    'is_on_hold',
    'is_emergency_frozen',
    'is_minor_restricted',
  ]) {
    assert.ok(loginMigration.includes(`coalesce(p.${flag}, false)`));
  }
  assert.match(loginMigration, /lower\(coalesce\(p\.status::text, ''\)\) <> 'active'/i);
  assert.match(loginMigration, /public\.is_active_admin_identity\(v_uid\)/i);
  assert.match(loginMigration, /p_user_uuid IS NOT NULL AND p_user_uuid <> v_auth_uid/i);
  assert.match(loginMigration, /user_uuid IS NOT NULL AND user_uuid <> v_auth_uid/i);
  assert.match(loginMigration, /p_user_uuid uuid DEFAULT NULL::uuid,[\s\S]*user_uuid uuid DEFAULT NULL::uuid/i);
  assert.match(loginMigration, /REVOKE ALL ON FUNCTION public\.verify_admin_login\(uuid, uuid\) FROM PUBLIC, anon/i);
  assert.match(loginMigration, /GRANT EXECUTE ON FUNCTION public\.verify_admin_login\(uuid, uuid\) TO authenticated, service_role, postgres/i);
});
