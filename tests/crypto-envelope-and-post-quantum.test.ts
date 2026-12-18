import test from 'node:test';
import assert from 'node:assert/strict';
import Module from 'node:module';
import crypto from 'node:crypto';

const origLoad = Module._load;
Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'server-only') return {};
  return origLoad.call(this, request, parent, isMain);
};

test('2FA and B2 AES-256-GCM modules support zero-downtime key rotation and fail closed on tampering', async () => {
  const user2fa = await import('../src/lib/user-2fa-crypto.ts');
  const admin2fa = await import('../src/lib/admin-2fa-crypto.ts');
  const b2Priv = await import('../src/lib/private-b2-encryption.ts');
  const b2Mod = await import('../src/lib/b2.ts');

  const k1 = '11'.repeat(32);
  const k2 = '22'.repeat(32);
  const kAdmin1 = '33'.repeat(32);
  const kAdmin2 = '44'.repeat(32);
  const kB2_1 = '55'.repeat(32);
  const kB2_2 = '66'.repeat(32);
  const kKyc1 = '77'.repeat(32);
  const kKyc2 = '88'.repeat(32);

  const savedEnv = { ...process.env };
  try {
    process.env.USER_2FA_ENCRYPTION_KEY = k1;
    process.env.ADMIN_2FA_ENCRYPTION_KEY = kAdmin1;
    process.env.B2_PRIVATE_DATA_ENCRYPTION_KEY = kB2_1;
    process.env.KYC_DATA_ENCRYPTION_KEY = kKyc1;

    const sampleTotp = 'JBSWY3DPEHPK3PXP';
    const userEncV1 = user2fa.encryptUserTOTPSecret(sampleTotp);
    const adminEncV1 = admin2fa.encryptAdminTOTPSecret(sampleTotp);
    assert.ok(userEncV1.startsWith('v1:enc:'));
    assert.ok(adminEncV1.startsWith('v1:enc:'));
    assert.notEqual(user2fa.encryptUserTOTPSecret(sampleTotp), userEncV1, 'Unique random IV per encryption');

    const privPayload = Buffer.from('sensitive-dispute-evidence-pdf');
    const privEncV1 = b2Priv.encryptPrivateB2Data(privPayload);
    const kycEncV1 = b2Mod.encryptKycData(Buffer.from('{"status":"verified"}'));

    // Tampered authTag / ciphertext must fail closed
    const parts = userEncV1.split(':');
    parts[3] = 'ff'.repeat(16);
    assert.equal(user2fa.decryptUserTOTPSecret(parts.join(':')), '');
    assert.equal(user2fa.decryptUserTOTPSecret('v1:enc:bad'), '');

    const tamperedPriv = Buffer.from(privEncV1);
    tamperedPriv[tamperedPriv.length - 1] ^= 0x01;
    assert.throws(() => b2Priv.decryptPrivateB2Data(tamperedPriv));

    // Rotate all four primary keys while keeping *_PREVIOUS active
    process.env.USER_2FA_ENCRYPTION_KEY = k2;
    process.env.USER_2FA_ENCRYPTION_KEY_PREVIOUS = k1;
    process.env.ADMIN_2FA_ENCRYPTION_KEY = kAdmin2;
    process.env.ADMIN_2FA_ENCRYPTION_KEY_PREVIOUS = kAdmin1;
    process.env.B2_PRIVATE_DATA_ENCRYPTION_KEY = kB2_2;
    process.env.B2_PRIVATE_DATA_ENCRYPTION_KEY_PREVIOUS = kB2_1;
    process.env.KYC_DATA_ENCRYPTION_KEY = kKyc2;
    process.env.KYC_DATA_ENCRYPTION_KEY_PREVIOUS = kKyc1;

    assert.equal(user2fa.decryptUserTOTPSecret(userEncV1), sampleTotp);
    assert.equal(admin2fa.decryptAdminTOTPSecret(adminEncV1), sampleTotp);
    assert.deepEqual(b2Priv.decryptPrivateB2Data(privEncV1), privPayload);
    assert.equal(b2Mod.decryptKycData(kycEncV1).toString('utf8'), '{"status":"verified"}');
  } finally {
    process.env = savedEnv;
  }
});

test('EnvelopeKeyProvider seals/unseals with per-record DEKs, AAD context binding, key rotation & fail-closed KMS boundary', async () => {
  const {
    LocalEnvEnvelopeKeyProvider,
    UnconfiguredExternalKmsEnvelopeProvider,
    loadKeyRingFromEnv,
    sealEnvelopeString,
    openEnvelopeString,
    sealEnvelopeBuffer,
    openEnvelopeBuffer,
    rotateEnvelopeStringKey,
  } = await import('../src/lib/crypto/envelope-encryption.ts');

  const k1Hex = 'aa'.repeat(32);
  const k2Hex = 'bb'.repeat(32);

  const ringV1 = loadKeyRingFromEnv({
    primaryEnvName: 'PRIMARY_TEST_KEK',
    defaultPrimaryKeyId: 'kek-2026-01',
    env: { PRIMARY_TEST_KEK: k1Hex },
  });
  const providerV1 = new LocalEnvEnvelopeKeyProvider('wayones:totp', ringV1);

  const envelope = await sealEnvelopeString('JBSWY3DPEHPK3PXP', 'user:uid-1', providerV1);
  assert.ok(envelope.startsWith('v2:env:aes256gcm:kek-2026-01:'));

  const opened = await openEnvelopeString(envelope, 'user:uid-1', providerV1);
  assert.equal(opened.plaintext, 'JBSWY3DPEHPK3PXP');
  assert.equal(opened.keyId, 'kek-2026-01');

  // Cross-context / AAD substitution attack must fail closed
  await assert.rejects(() => openEnvelopeString(envelope, 'user:uid-2', providerV1));

  // Rotate to new KEK version while verifying old key remains in keyring
  const ringV2 = loadKeyRingFromEnv({
    primaryEnvName: 'PRIMARY_TEST_KEK',
    keyringEnvName: 'TEST_KEK_RING',
    defaultPrimaryKeyId: 'kek-2026-02',
    env: {
      PRIMARY_TEST_KEK: k2Hex,
      TEST_KEK_RING: JSON.stringify({ 'kek-2026-01': k1Hex, 'kek-2026-02': k2Hex }),
    },
  });
  const providerV2 = new LocalEnvEnvelopeKeyProvider('wayones:totp', ringV2);
  const rotatedEnvelope = await rotateEnvelopeStringKey(envelope, 'user:uid-1', providerV2, providerV2);
  assert.ok(rotatedEnvelope.startsWith('v2:env:aes256gcm:kek-2026-02:'));
  const openedRotated = await openEnvelopeString(rotatedEnvelope, 'user:uid-1', providerV2);
  assert.equal(openedRotated.plaintext, 'JBSWY3DPEHPK3PXP');

  // Binary buffer envelope with AAD
  const binProvider = new LocalEnvEnvelopeKeyProvider('wayones:b2', ringV2);
  const rawBytes = crypto.randomBytes(128);
  const sealedBin = await sealEnvelopeBuffer(rawBytes, 'b2:kyc-documents/u1/id.enc', binProvider);
  const openedBin = await openEnvelopeBuffer(sealedBin, 'b2:kyc-documents/u1/id.enc', binProvider);
  assert.deepEqual(openedBin.plaintext, rawBytes);
  await assert.rejects(() => openEnvelopeBuffer(sealedBin, 'b2:kyc-documents/u2/id.enc', binProvider));

  // An unconfigured provider is never represented as a hardware-backed implementation.
  // It fails closed loudly until a real vendor transport is provisioned and attested.
  const unconfiguredKms = new UnconfiguredExternalKmsEnvelopeProvider();
  assert.equal(unconfiguredKms.isHardwareBacked, false);
  await assert.rejects(() => sealEnvelopeString('secret', 'ctx', unconfiguredKms), /KMS_ENVELOPE_UNCONFIGURED/);
});

test('Post-quantum hybrid ML-KEM-768+X25519 and FIPS 204/205 off-chain signatures verify runtime and reject tampering', async () => {
  const pq = await import('../src/lib/crypto/post-quantum.ts');

  assert.equal(pq.isExperimentalLiveFinancialPqBlocked(), true);
  assert.match(pq.POST_QUANTUM_CONSENSUS_LIMITATION, /secp256k1/);

  const caps = pq.getPostQuantumRuntimeCapabilities();
  assert.equal(caps.hybridKemReady, true, 'Node 24.20 + OpenSSL 3.5.7 must support ML-KEM-768 + encapsulate/decapsulate');
  assert.equal(caps.supportsMlKem768, true);
  assert.equal(caps.supportsMlDsa65, true);
  assert.equal(caps.supportsSlhDsa128s, true);

  const kpV1 = pq.generateHybridPqKemKeyPair('pq-k1');
  const kpV2 = pq.generateHybridPqKemKeyPair('pq-k2');

  const aad = 'wayones:custody-backup:manifest-001';
  const payload = Buffer.from('{"vault":"manifest-digest-only-no-raw-keys"}');
  const sealed = pq.sealHybridPqEnvelope({
    plaintext: payload,
    mlKemPublicKeyPem: kpV1.mlKemPublicKeyPem,
    x25519PublicKeyPem: kpV1.x25519PublicKeyPem,
    keyVersion: 'pq-k1',
    aad,
  });

  const opened = pq.openHybridPqEnvelope({
    envelope: sealed,
    mlKemPrivateKeyPem: kpV1.mlKemPrivateKeyPem,
    x25519PrivateKeyPem: kpV1.x25519PrivateKeyPem,
    expectedKeyVersion: 'pq-k1',
    expectedAad: aad,
  });
  assert.deepEqual(opened, payload);

  // Adversarial KEM / AAD / keyVersion tamper tests
  // 1. Wrong AAD
  assert.throws(() =>
    pq.openHybridPqEnvelope({
      envelope: sealed,
      mlKemPrivateKeyPem: kpV1.mlKemPrivateKeyPem,
      x25519PrivateKeyPem: kpV1.x25519PrivateKeyPem,
      expectedKeyVersion: 'pq-k1',
      expectedAad: 'wrong-aad',
    }),
  );

  // 2. Key version mismatch
  assert.throws(() =>
    pq.openHybridPqEnvelope({
      envelope: sealed,
      mlKemPrivateKeyPem: kpV2.mlKemPrivateKeyPem,
      x25519PrivateKeyPem: kpV2.x25519PrivateKeyPem,
      expectedKeyVersion: 'pq-k2',
      expectedAad: aad,
    }),
  );

  // 3. Bit-flipped ML-KEM-768 ciphertext
  const kemBytes = Buffer.from(sealed.mlKemCiphertextB64u, 'base64url');
  kemBytes[10] ^= 0x80;
  assert.throws(() =>
    pq.openHybridPqEnvelope({
      envelope: { ...sealed, mlKemCiphertextB64u: kemBytes.toString('base64url') },
      mlKemPrivateKeyPem: kpV1.mlKemPrivateKeyPem,
      x25519PrivateKeyPem: kpV1.x25519PrivateKeyPem,
      expectedAad: aad,
    }),
  );

  // 4. Truncated ML-KEM ciphertext
  assert.throws(() =>
    pq.openHybridPqEnvelope({
      envelope: { ...sealed, mlKemCiphertextB64u: kemBytes.subarray(0, 64).toString('base64url') },
      mlKemPrivateKeyPem: kpV1.mlKemPrivateKeyPem,
      x25519PrivateKeyPem: kpV1.x25519PrivateKeyPem,
      expectedAad: aad,
    }),
  );

  // 5. Swapped X25519 ephemeral key
  const rogueX25519 = crypto.generateKeyPairSync('x25519');
  assert.throws(() =>
    pq.openHybridPqEnvelope({
      envelope: {
        ...sealed,
        ephemeralX25519SpkiB64u: rogueX25519.publicKey.export({ format: 'der', type: 'spki' }).toString('base64url'),
      },
      mlKemPrivateKeyPem: kpV1.mlKemPrivateKeyPem,
      x25519PrivateKeyPem: kpV1.x25519PrivateKeyPem,
      expectedAad: aad,
    }),
  );

  // FIPS 204 ML-DSA-65 & FIPS 205 SLH-DSA-SHA2-128s off-chain attestations
  for (const alg of ['ml-dsa-65', 'slh-dsa-sha2-128s'] as const) {
    const sigKeys = pq.generateOffchainPqSigningKeyPair(alg, 'att-v1');
    const att = pq.signOffchainPqAttestation({
      payload: 'release-receipt-42',
      privateKeyPem: sigKeys.privateKeyPem,
      algorithm: alg,
      domain: 'wayones:custody:receipt',
      keyVersion: 'att-v1',
    });
    assert.equal(
      pq.verifyOffchainPqAttestation({
        payload: 'release-receipt-42',
        envelope: att,
        publicKeyPem: sigKeys.publicKeyPem,
        expectedDomain: 'wayones:custody:receipt',
        expectedAlgorithm: alg,
        expectedKeyVersion: 'att-v1',
      }),
      true,
    );
    // Reject tampered payload or wrong domain
    assert.equal(
      pq.verifyOffchainPqAttestation({
        payload: 'release-receipt-99',
        envelope: att,
        publicKeyPem: sigKeys.publicKeyPem,
        expectedDomain: 'wayones:custody:receipt',
      }),
      false,
    );
    assert.equal(
      pq.verifyOffchainPqAttestation({
        payload: 'release-receipt-42',
        envelope: att,
        publicKeyPem: sigKeys.publicKeyPem,
        expectedDomain: 'wayones:other:domain',
      }),
      false,
    );
  }
});
