import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const freeze = readFileSync('src/lib/user-freeze.ts', 'utf8');
const platformSettings = readFileSync('src/lib/platform-settings.ts', 'utf8');
const platformGuard = readFileSync('src/lib/platform-guard.ts', 'utf8');
const withdrawalSecurity = readFileSync('src/lib/withdrawal-security.ts', 'utf8');
const withdrawalService = readFileSync('src/lib/services/withdrawalService.ts', 'utf8');
const controlsRoute = readFileSync('src/app/api/admin/platform-settings/route.ts', 'utf8');
const eligibility = readFileSync('src/lib/withdrawal-validation.ts', 'utf8');

test('per-user emergency freeze fails closed when the profile cannot be authoritatively read', () => {
  assert.match(freeze, /class UserEmergencyFrozenError[\s\S]*statusCode = 403/);
  assert.match(freeze, /class UserFreezeStateUnavailableError[\s\S]*statusCode = 503/);
  assert.match(freeze, /if \(!userId\) throw new UserFreezeStateUnavailableError\(\)/);
  assert.match(freeze, /const \{ data: profile, error \} = await admin[\s\S]*maybeSingle\(\)/);
  assert.match(freeze, /typeof profile\.is_emergency_frozen !== "boolean"/);
  assert.match(freeze, /throw new UserFreezeStateUnavailableError\(\)/);
  assert.doesNotMatch(freeze, /Warning verifying freeze state/);
});

test('platform control reads throw on missing rows, invalid booleans and database errors', () => {
  assert.match(platformSettings, /const missingKeys = requiredKeys\.filter/);
  assert.match(platformSettings, /if \(missingKeys\.length > 0\)[\s\S]*throw new Error/);
  assert.match(platformSettings, /throw new Error/);
  assert.match(platformSettings, /invalidatePlatformSettingsCache\(\);[\s\S]*throw err instanceof Error/);
  assert.match(platformGuard, /PLATFORM_SERVICE_UNAVAILABLE[\s\S]*503/);
  assert.match(platformSettings, /prevented: true,[\s\S]*PLATFORM_SERVICE_UNAVAILABLE/);
});

test('withdrawal release requires explicit environment enablement and two independent DB control gates', () => {
  assert.match(withdrawalService, /process\.env\.ENABLE_WITHDRAWALS !== 'true'/);
  assert.match(withdrawalService, /await assertPlatformControlAllowed\('withdrawal'\)/);
  assert.match(withdrawalService, /if \(settingsError \|\| !settings\)/);
  assert.match(withdrawalService, /settings\.global_kill_switch_active \|\| !settings\.withdrawals_enabled/);
  assert.ok(withdrawalService.indexOf("process.env.ENABLE_WITHDRAWALS !== 'true'") < withdrawalService.indexOf(".from('platform_settings')"));
  assert.match(withdrawalService, /if \(profileError \|\| !userProfile\)/);
  assert.match(withdrawalService, /evaluateWithdrawalAccountEligibility\(userProfile/);
});

test('withdrawal governance helper defaults and null values fail closed', () => {
  assert.match(withdrawalSecurity, /withdrawalsEnabled: false,[\s\S]*globalKillSwitch: true/);
  assert.match(withdrawalSecurity, /withdrawalsEnabled: data\.withdrawals_enabled === true/);
  assert.match(withdrawalSecurity, /globalKillSwitch: data\.global_kill_switch_active !== false/);
  assert.match(withdrawalSecurity, /if \(!userId\) throw new Error\('Pending withdrawal approval state is unavailable\.'/);
  assert.match(withdrawalSecurity, /if \(onchainError\) throw new Error\('Pending withdrawal approval state is unavailable\.'/);
  assert.match(withdrawalSecurity, /Unable to verify pending withdrawal approval state\.[\s\S]*throw err instanceof Error/);
});

test('account eligibility denies every restriction, emergency freeze and unavailable profile state', () => {
  assert.match(eligibility, /if \(!profile \|\| typeof profile !== 'object'\)[\s\S]*ACCOUNT_STATUS_UNAVAILABLE/);
  for (const field of ['is_banned', 'is_restricted', 'is_suspended', 'is_on_hold', 'is_withdrawal_locked', 'is_emergency_frozen', 'is_minor_restricted', 'withdrawals_disabled']) {
    assert.ok(eligibility.includes('profile.' + field + ' === true'), field);
  }
  assert.match(eligibility, /ACCOUNT_RESTRICTED/);
  assert.match(eligibility, /kycStatus !== 'approved' && kycStatus !== 'verified'/);
});

test('only verified full administrators can change global freeze controls through atomic audited RPC', () => {
  assert.match(controlsRoute, /verifyServerAdmin\(req\)/);
  assert.match(controlsRoute, /auth\.supportAdmin === true/);
  assert.match(controlsRoute, /admin_set_platform_controls_authorized/);
  assert.match(controlsRoute, /p_actor_id: adminId/);
  assert.match(controlsRoute, /p_actor_email: adminEmail/);
  assert.match(controlsRoute, /if \(updateError \|\| !updateResult \|\| updateResult\.success !== true\)/);
  assert.match(controlsRoute, /No changes were committed/);
});
