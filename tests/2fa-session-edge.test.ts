import assert from 'node:assert/strict';
import {
  createAdmin2FASessionToken,
  verifyAdmin2FASessionToken,
} from '../src/lib/admin-2fa-session';
import {
  createUser2FASessionToken,
  verifyUser2FASessionToken,
} from '../src/lib/user-2fa-session';
import {
  verifyAdmin2FASessionTokenEdge,
  verifyUser2FASessionTokenEdge,
} from '../src/lib/2fa-session-edge';

async function main() {
  process.env.ADMIN_2FA_ENCRYPTION_KEY = 'a'.repeat(64);
  process.env.USER_2FA_ENCRYPTION_KEY = 'b'.repeat(64);

  // ISO timestamps contain colons; they must be encoded in the token format.
  const adminId = '00000000-0000-4000-8000-000000000001';
  const adminVersion = '2026-10-17T17:12:34.567Z';
  const adminToken = createAdmin2FASessionToken(adminId, adminVersion);
  assert.equal(verifyAdmin2FASessionToken(adminToken, adminId, adminVersion).valid, true);
  assert.equal((await verifyAdmin2FASessionTokenEdge(adminToken, adminId, adminVersion)).valid, true);
  assert.equal((await verifyAdmin2FASessionTokenEdge(adminToken, '00000000-0000-4000-8000-000000000002', adminVersion)).valid, false);
  assert.equal((await verifyAdmin2FASessionTokenEdge(adminToken, adminId, '2026-10-17T17:12:35.000Z')).valid, false);

  const userId = '00000000-0000-4000-8000-000000000003';
  const userVersion = '2026-10-17T17:13:14.159Z';
  const userToken = createUser2FASessionToken(userId, userVersion);
  assert.equal(verifyUser2FASessionToken(userToken, userId, userVersion).valid, true);
  assert.equal((await verifyUser2FASessionTokenEdge(userToken, userId, userVersion)).valid, true);
  assert.equal((await verifyUser2FASessionTokenEdge(userToken, userId, '2026-10-17T17:13:15.000Z')).valid, false);

  // Canonical Base64 encoding of exactly 32 bytes must work identically in
  // Node session signing and Edge middleware verification.
  const adminBase64Key = Buffer.alloc(32, 0x41).toString('base64');
  const userBase64Key = Buffer.alloc(32, 0x52).toString('base64');
  assert.equal(adminBase64Key.length, 44);
  assert.equal(userBase64Key.length, 44);
  process.env.ADMIN_2FA_ENCRYPTION_KEY = adminBase64Key;
  process.env.USER_2FA_ENCRYPTION_KEY = userBase64Key;

  const adminBase64Token = createAdmin2FASessionToken(adminId, adminVersion);
  assert.equal(verifyAdmin2FASessionToken(adminBase64Token, adminId, adminVersion).valid, true);
  assert.equal((await verifyAdmin2FASessionTokenEdge(adminBase64Token, adminId, adminVersion)).valid, true);

  const userBase64Token = createUser2FASessionToken(userId, userVersion);
  assert.equal(verifyUser2FASessionToken(userBase64Token, userId, userVersion).valid, true);
  assert.equal((await verifyUser2FASessionTokenEdge(userBase64Token, userId, userVersion)).valid, true);

  // Reject malformed 44-character strings that permissive decoders might
  // otherwise partially consume, without accepting noncanonical key bytes.
  process.env.ADMIN_2FA_ENCRYPTION_KEY = `!${adminBase64Key.slice(1)}`;
  process.env.USER_2FA_ENCRYPTION_KEY = `!${userBase64Key.slice(1)}`;
  assert.throws(() => createAdmin2FASessionToken(adminId), /canonical Base64/);
  assert.throws(() => createUser2FASessionToken(userId), /canonical Base64/);

  console.log('2FA session signing checks passed (Node/Edge, hex/Base64, canonical encoding, user binding, and rotation invalidation).');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
