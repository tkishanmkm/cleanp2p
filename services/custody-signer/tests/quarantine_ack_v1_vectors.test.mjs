import assert from 'node:assert/strict';
import { createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const vector = JSON.parse(
  readFileSync(new URL('./quarantine_ack_v1_vector.json', import.meta.url), 'utf8'),
);

const DOMAIN = Buffer.from('WAYONES-PEER-QUARANTINE-ACK-V1', 'ascii');
const PRIVATE_KEY_DER_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');

function canonicalBytes(payload) {
  if (
    payload.protocol !== 'wayones-peer-quarantine-ack-v1' ||
    !payload.incidentId.trim() ||
    !payload.keyId.trim() ||
    !/^[0-9a-fA-F]{64}$/.test(payload.incidentDigest) ||
    !Number.isInteger(payload.partyIndex) ||
    payload.partyIndex < 1 ||
    payload.partyIndex > 255 ||
    payload.locked !== true ||
    !payload.requestNonce.trim() ||
    !payload.sessionKey.trim() ||
    !Number.isSafeInteger(payload.issuedAt) ||
    payload.issuedAt <= 0
  ) {
    throw new Error('PEER_QUARANTINE_ACK_PAYLOAD_INVALID');
  }

  const fields = [
    Buffer.from(payload.protocol, 'utf8'),
    Buffer.from(payload.incidentId, 'utf8'),
    Buffer.from(payload.keyId, 'utf8'),
    Buffer.from(payload.incidentDigest.toLowerCase(), 'utf8'),
    Buffer.from([payload.partyIndex]),
    Buffer.from([payload.locked ? 1 : 0]),
    Buffer.from(payload.requestNonce, 'utf8'),
    Buffer.from(payload.sessionKey, 'utf8'),
    (() => {
      const issuedAt = Buffer.alloc(8);
      issuedAt.writeBigInt64BE(BigInt(payload.issuedAt));
      return issuedAt;
    })(),
  ];

  const chunks = [DOMAIN];
  for (const field of fields) {
    if (field.length > 4096) {
      throw new Error('PEER_QUARANTINE_ACK_FIELD_TOO_LARGE');
    }
    const length = Buffer.alloc(4);
    length.writeUInt32BE(field.length);
    chunks.push(length, field);
  }
  return Buffer.concat(chunks);
}

test('Rust and Node agree on canonical quarantine ACK bytes and Ed25519 signature', () => {
  const bytes = canonicalBytes(vector.payload);
  assert.equal(bytes.length, vector.byteLength);
  assert.equal(bytes.toString('hex'), vector.canonicalBytesHex);

  const seed = Buffer.from(vector.testOnlyPrivateSeedHex, 'hex');
  assert.equal(seed.length, 32);
  const privateKey = createPrivateKey({
    key: Buffer.concat([PRIVATE_KEY_DER_PREFIX, seed]),
    format: 'der',
    type: 'pkcs8',
  });
  const publicKey = createPublicKey(privateKey);
  const publicKeyHex = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('hex');
  assert.equal(publicKeyHex, vector.publicKeyHex);

  const signature = sign(null, bytes, privateKey);
  assert.equal(signature.toString('hex'), vector.signatureHex);
  assert.equal(verify(null, bytes, publicKey, Buffer.from(vector.signatureHex, 'hex')), true);

  const tampered = Buffer.from(bytes);
  tampered[tampered.length - 1] ^= 1;
  assert.equal(verify(null, tampered, publicKey, signature), false);
});
