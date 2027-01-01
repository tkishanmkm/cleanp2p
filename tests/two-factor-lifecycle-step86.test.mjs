import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(path, 'utf8');

const userMigration = read('supabase/migrations/20261108031000_restore_atomic_user_2fa_contracts.sql');
const adminMigration = read('supabase/migrations/20261108032000_restore_atomic_admin_2fa_contracts.sql');
const rateLimitMigration = read('supabase/migrations/20261128175449_restore_2fa_rate_limit_contracts.sql');
const aliasMigration = read('supabase/migrations/20261129113848_user_2fa_recovery_alias_consumption.sql');
const userCrypto = read('src/lib/user-2fa-crypto.ts');
const adminCrypto = read('src/lib/admin-2fa-crypto.ts');
const adminSession = read('src/lib/admin-2fa-session.ts');
const userSession = read('src/lib/user-2fa-session.ts');
const edgeSession = read('src/lib/2fa-session-edge.ts');
const userVerify = read('src/app/api/auth/2fa/verify/route.ts');
const userDisable = read('src/app/api/auth/2fa/disable/route.ts');
const userLoginVerify = read('src/app/api/auth/2fa/login-verify/route.ts');
const userGenerate = read('src/app/api/auth/2fa/generate/route.ts');
const adminEnroll = read('src/app/api/admin/security/2fa/enroll/route.ts');
const adminEnable = read('src/app/api/admin/security/2fa/verify-enable/route.ts');
const adminDisable = read('src/app/api/admin/security/2fa/disable/route.ts');
const adminRecover = read('src/app/api/admin/security/2fa/recover/route.ts');
const adminChallenge = read('src/app/api/admin/auth/2fa-challenge/route.ts');

test('user 2FA enrollment and disable are atomic, locked, and require encrypted secrets/eight recovery hashes', () => {
  assert.match(userMigration, /CREATE OR REPLACE FUNCTION public\.enable_user_2fa_atomic\(/);
  assert.match(userMigration, /CREATE OR REPLACE FUNCTION public\.disable_user_2fa_atomic\(/);
  assert.match(userMigration, /SECURITY DEFINER\s+SET search_path = ''/);
  assert.match(userMigration, /Trusted user 2FA server execution required/);
  assert.match(userMigration, /encrypted_secret = p_encrypted_secret[\s\S]*expires_at > v_now[\s\S]*FOR UPDATE/);
  assert.match(userMigration, /Exactly eight unique SHA-256 recovery-code hashes are required/);
  assert.match(userMigration, /UPDATE public\.user_2fa_recovery_codes[\s\S]*invalidated_at = v_now/);
  assert.match(userMigration, /DELETE FROM public\.user_2fa_pending_enrollments/);
  assert.match(userMigration, /INSERT INTO public\.user_security_audit_logs/);
  assert.match(userMigration, /REVOKE ALL ON FUNCTION public\.enable_user_2fa_atomic[\s\S]*FROM PUBLIC, anon, authenticated/);
  assert.match(userMigration, /GRANT EXECUTE ON FUNCTION public\.enable_user_2fa_atomic[\s\S]*TO service_role, postgres/);
  assert.match(userMigration, /p_method NOT IN \('totp', 'recovery_code'\)/);
  assert.match(userMigration, /p_method = 'recovery_code'[\s\S]*used_at = v_now/);
});

test('user recovery-code hashes are purpose-separated and current/legacy aliases consume as one logical credential', () => {
  assert.match(userCrypto, /PAXONES_USER_2FA_RECOVERY_HMAC_V1/);
  assert.match(userCrypto, /hashLegacyUserRecoveryCode/);
  assert.match(userCrypto, /timingSafeEqual/);
  assert.match(userCrypto, /consume_user_2fa_recovery_code_with_audit/);
  assert.match(aliasMigration, /code_hash IN \(p_code_hash, p_legacy_code_hash\)/);
  assert.match(aliasMigration, /IF v_rows = 0 THEN\s+RETURN false/);
  assert.match(aliasMigration, /IF v_rows > 2 THEN/);
  assert.match(aliasMigration, /matched_alias_count/);
  assert.match(aliasMigration, /INSERT INTO public\.user_security_audit_logs/);
  assert.match(aliasMigration, /REVOKE ALL ON FUNCTION public\.consume_user_2fa_recovery_code_with_audit[\s\S]*FROM PUBLIC, anon, authenticated/);
  assert.match(aliasMigration, /GRANT EXECUTE ON FUNCTION public\.consume_user_2fa_recovery_code_with_audit[\s\S]*TO service_role, postgres/);
});

test('user-facing 2FA routes derive actor from session and use atomic lifecycle RPCs', () => {
  assert.match(userVerify, /supabase\.auth\.getUser\(\)/);
  assert.match(userVerify, /enable_user_2fa_atomic/);
  assert.match(userVerify, /consumeUserRecoveryCodeAtomic/);
  assert.match(userVerify, /p_user_id:\s*user\.id/);
  assert.match(userDisable, /supabase\.auth\.getUser\(\)/);
  assert.match(userDisable, /disable_user_2fa_atomic/);
  assert.match(userDisable, /p_user_id:\s*user\.id/);
  assert.match(userGenerate, /Current authenticator OTP code or valid recovery code is required/);
  assert.match(userGenerate, /consumeUserRecoveryCodeAtomic/);
});

test('user login challenge does not duplicate the audit already written by recovery-code consume RPC', () => {
  assert.match(userLoginVerify, /consumeUserRecoveryCodeAtomic\(adminClient, user\.id, rawCredential, 'login_challenge'\)/);
  assert.match(userLoginVerify, /if \(!usedRecovery\)[\s\S]*action: '2fa_login_successful'/);
  assert.doesNotMatch(userLoginVerify, /action: usedRecovery \? '2fa_recovery_code_used'/);
});

test('administrator TOTP enable/disable/recover/rotate RPCs bind active admin, lock profile and audit atomically', () => {
  for (const name of [
    'enable_admin_2fa_atomic',
    'disable_admin_2fa_atomic',
    'recover_admin_2fa_atomic',
    'rotate_admin_2fa_recovery_atomic',
  ]) {
    assert.ok(adminMigration.includes(`CREATE OR REPLACE FUNCTION public.${name}(`), name);
    assert.ok(adminMigration.includes(`REVOKE ALL ON FUNCTION public.${name}(`), name);
    assert.ok(adminMigration.includes(`GRANT EXECUTE ON FUNCTION public.${name}(`), name);
  }
  assert.match(adminMigration, /public\.verify_admin_login\(p_admin_id, NULL\)/);
  assert.match(adminMigration, /FROM public\.profiles[\s\S]*WHERE id = p_admin_id[\s\S]*FOR UPDATE/);
  assert.match(adminMigration, /Disabled administrator cannot change 2FA/);
  assert.match(adminMigration, /INSERT INTO public\.admin_audit_logs/);
  assert.match(adminMigration, /p_expected_recovery_hash = p_new_recovery_hash/);
});

test('administrator routes require a verified active administrator and call canonical lifecycle RPCs', () => {
  assert.match(adminEnroll, /verifyServerAdmin\(req, \{ allowSupportReadOnly: true, allowUnenrolled2FA: true \}\)/);
  assert.match(adminEnroll, /encryptAdminTOTPSecret/);
  assert.match(adminEnable, /verifyServerAdmin\(req, \{ allowSupportReadOnly: true, allowUnenrolled2FA: true \}\)/);
  assert.match(adminEnable, /checkAdmin2FARateLimit\(adminId\)/);
  assert.match(adminEnable, /enable_admin_2fa_atomic/);
  assert.match(adminDisable, /disable_admin_2fa_atomic/);
  assert.match(adminRecover, /verify_admin_login/);
  assert.match(adminRecover, /recover_admin_2fa_atomic/);
  assert.match(adminChallenge, /checkAdmin2FARateLimit\(adminId\)/);
  assert.match(adminChallenge, /rotate_admin_2fa_recovery_atomic/);
  assert.match(adminChallenge, /setAdmin2FACookie\(response, sessionToken\)/);
});

test('persistent user/admin rate limits fail closed and reserve attempts atomically', () => {
  for (const name of ['check_user_2fa_rate_limit', 'reset_user_2fa_rate_limit']) {
    assert.ok(rateLimitMigration.includes(`CREATE OR REPLACE FUNCTION public.${name}(`), name);
  }
  for (const name of ['check_admin_2fa_rate_limit', 'reset_admin_2fa_rate_limit']) {
    assert.ok(rateLimitMigration.includes(`CREATE OR REPLACE FUNCTION public.${name}(`), name);
  }
  assert.match(rateLimitMigration, /INTERVAL '15 minutes'/i);
  assert.match(rateLimitMigration, /'allowed', v_failures <= 5/i);
  assert.match(rateLimitMigration, /ON CONFLICT \(user_id\) DO UPDATE/i);
  assert.match(rateLimitMigration, /ON CONFLICT \(admin_id\) DO UPDATE/i);
  assert.match(rateLimitMigration, /auth\.role\(\)[\s\S]*service_role/i);
  assert.match(rateLimitMigration, /FROM PUBLIC, anon, authenticated/i);
});

test('user/admin TOTP encryption keys are separate 256-bit keys with AES-GCM and HKDF purpose separation', () => {
  assert.match(userCrypto, /USER_2FA_ENCRYPTION_KEY/);
  assert.match(userCrypto, /keyBuffer\.length !== 32/);
  assert.match(userCrypto, /cleanKey\.length === 44/);
  assert.match(userCrypto, /keyBuffer\.toString\('base64'\) !== cleanKey/);
  assert.match(userCrypto, /isBoundedCiphertextHex/);
  assert.doesNotMatch(userCrypto, /\(\?:\[A-Za-z0-9\+\/\]\{4\}\)\*/);
  assert.match(userCrypto, /createCipheriv\('aes-256-gcm'/);
  assert.match(userCrypto, /createDecipheriv\('aes-256-gcm'/);
  assert.match(adminCrypto, /ADMIN_2FA_ENCRYPTION_KEY/);
  assert.match(adminCrypto, /keyBuffer\.length !== 32/);
  assert.match(adminCrypto, /cleanKey\.length === 44/);
  assert.match(adminCrypto, /keyBuffer\.toString\('base64'\) !== cleanKey/);
  assert.match(adminCrypto, /isBoundedCiphertextHex/);
  assert.doesNotMatch(adminCrypto, /\(\?:\[A-Za-z0-9\+\/\]\{4\}\)\*/);
  assert.match(adminCrypto, /createCipheriv\('aes-256-gcm'/);
  assert.match(adminCrypto, /createDecipheriv\('aes-256-gcm'/);
  assert.match(userCrypto, /PAXONES_USER_2FA_RECOVERY_HMAC_V1/);
  assert.match(adminCrypto, /PAXONES_ADMIN_2FA_RECOVERY_HMAC_V1/);
  assert.match(adminSession, /PAXONES_ADMIN_2FA_SESSION_HMAC_V1/);
  assert.match(userSession, /PAXONES_USER_2FA_SESSION_HMAC_V1/);
});

test('Node and Edge session validators share key names, expiry bounds, signature and version binding', () => {
  assert.match(adminSession, /ADMIN_2FA_SESSION_MAX_AGE_SECONDS = 12 \* 60 \* 60/);
  assert.match(userSession, /USER_2FA_SESSION_MAX_AGE_SECONDS = 12 \* 60 \* 60/);
  assert.match(adminSession, /crypto\.timingSafeEqual/);
  assert.match(userSession, /crypto\.timingSafeEqual/);
  assert.match(edgeSession, /ADMIN_2FA_ENCRYPTION_KEY/);
  assert.match(edgeSession, /USER_2FA_ENCRYPTION_KEY/);
  assert.match(edgeSession, /PAXONES_ADMIN_2FA_SESSION_HMAC_V1/);
  assert.match(edgeSession, /PAXONES_USER_2FA_SESSION_HMAC_V1/);
  assert.match(edgeSession, /currentSecurityVersion/);
  assert.match(edgeSession, /cleanKey\.length !== 44/);
  assert.match(edgeSession, /binary\.length !== 32 \\|\\| btoa\(binary\) !== cleanKey/);
  assert.doesNotMatch(edgeSession, /\(\?:\[A-Za-z0-9\+\/\]\{4\}\)\*/);
});
