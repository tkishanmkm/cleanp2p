import 'server-only';

import crypto from 'node:crypto';

export type PostQuantumSignatureAlgorithm = 'ml-dsa-65' | 'slh-dsa-sha2-128s';

export interface PostQuantumRuntimeCapabilities {
  nodeVersion: string;
  opensslVersion: string | undefined;
  isBunRuntime: boolean;
  supportsMlKem768: boolean;
  supportsEncapsulateDecapsulate: boolean;
  supportsMlDsa65: boolean;
  supportsSlhDsa128s: boolean;
  hybridKemReady: boolean;
  unsupportedReason: string | null;
}

export interface HybridPqKemKeyPair {
  keyVersion: string;
  algorithm: 'HYBRID-MLKEM768-X25519-HKDF-SHA256-V1';
  mlKemPublicKeyPem: string;
  mlKemPrivateKeyPem: string;
  x25519PublicKeyPem: string;
  x25519PrivateKeyPem: string;
}

export interface HybridPqEncryptedEnvelope {
  version: 'wayones-pq-env-v1';
  algorithm: 'HYBRID-MLKEM768-X25519-HKDF-SHA256-V1';
  cipher: 'aes-256-gcm';
  keyVersion: string;
  aadSha256Hex: string;
  ephemeralX25519SpkiB64u: string;
  mlKemCiphertextB64u: string;
  ivB64u: string;
  authTagB64u: string;
  ciphertextB64u: string;
}

export interface OffchainPqSignatureEnvelope {
  version: 'wayones-pq-sig-v1';
  scope: 'OFFCHAIN_ATTESTATION_ONLY';
  algorithm: PostQuantumSignatureAlgorithm;
  keyVersion: string;
  domain: string;
  payloadSha256Hex: string;
  signatureB64u: string;
}

/**
 * Blockchain L1 consensus schemes remain classical secp256k1 (BTC/LTC/ETH/BSC/TRON).
 * WAYONES does not claim end-to-end quantum immunity on L1 broadcasts; post-quantum
 * primitives here govern off-chain key establishment, archival storage, and attestations only.
 */
export const POST_QUANTUM_CONSENSUS_LIMITATION =
  'On-chain settlement on BTC, LTC, ETH, BSC, and TRON uses upstream secp256k1 signatures controlled by each blockchain consensus protocol, not WAYONES.';

const ML_KEM_768_CIPHERTEXT_BYTES = 1088;
const X25519_SHARED_SECRET_BYTES = 32;
const ML_KEM_768_SHARED_SECRET_BYTES = 32;

/**
 * Experimental live custody financial paths MUST NOT depend on PQ primitives until
 * runtime compatibility (Node >= 24 + OpenSSL >= 3.5 everywhere) and vendor HSM PQ
 * contracts are independently verified.
 */
export function isExperimentalLiveFinancialPqBlocked(): boolean {
  return true;
}

/**
 * Probes the active JS runtime (Node 24 + OpenSSL 3.5 vs Bun, etc.) for FIPS 203/204/205 support.
 * Node v24.20.0 (OpenSSL 3.5.7) supports ML-KEM-768, encapsulate/decapsulate, ML-DSA-65, and
 * SLH-DSA-SHA2-128s, whereas Bun 1.4.4 omits crypto.encapsulate/decapsulate and slh-dsa-sha2-128s.
 */
export function getPostQuantumRuntimeCapabilities(): PostQuantumRuntimeCapabilities {
  const isBunRuntime = Boolean((process.versions as Record<string, string | undefined>).bun);
  const cryptoAny = crypto as unknown as Record<string, unknown>;
  const supportsEncapDecap =
    typeof cryptoAny.encapsulate === 'function' && typeof cryptoAny.decapsulate === 'function';

  let supportsMlKem768 = false;
  let supportsMlDsa65 = false;
  let supportsSlhDsa128s = false;

  if (supportsEncapDecap) {
    try {
      crypto.generateKeyPairSync('ml-kem-768' as any);
      supportsMlKem768 = true;
    } catch {
      supportsMlKem768 = false;
    }
  }

  try {
    crypto.generateKeyPairSync('ml-dsa-65' as any);
    supportsMlDsa65 = true;
  } catch {
    supportsMlDsa65 = false;
  }

  try {
    crypto.generateKeyPairSync('slh-dsa-sha2-128s' as any);
    supportsSlhDsa128s = true;
  } catch {
    supportsSlhDsa128s = false;
  }

  const hybridKemReady = supportsEncapDecap && supportsMlKem768;
  const unsupportedReason = hybridKemReady
    ? null
    : isBunRuntime
      ? 'PQ_RUNTIME_UNSUPPORTED: Active Bun runtime lacks native Node OpenSSL 3.5 crypto.encapsulate/decapsulate APIs.'
      : 'PQ_RUNTIME_UNSUPPORTED: Active Node/OpenSSL runtime does not expose FIPS 203 ML-KEM-768 APIs.';

  return {
    nodeVersion: process.version,
    opensslVersion: process.versions.openssl,
    isBunRuntime,
    supportsMlKem768,
    supportsEncapsulateDecapsulate: supportsEncapDecap,
    supportsMlDsa65,
    supportsSlhDsa128s,
    hybridKemReady,
    unsupportedReason,
  };
}

function assertHybridPqRuntimeReady(): PostQuantumRuntimeCapabilities {
  const caps = getPostQuantumRuntimeCapabilities();
  if (!caps.hybridKemReady) {
    throw new Error(caps.unsupportedReason || 'PQ_RUNTIME_UNSUPPORTED');
  }
  return caps;
}

function assertSafeKeyVersion(keyVersion: string): string {
  const clean = typeof keyVersion === 'string' ? keyVersion.trim() : '';
  if (!/^[a-zA-Z0-9._-]{1,48}$/.test(clean)) {
    throw new Error('PQ keyVersion must be 1..48 safe alphanumeric characters.');
  }
  return clean;
}

function deriveHybridKeyEncryptionKey(params: {
  mlKemSharedSecret: Buffer;
  x25519SharedSecret: Buffer;
  recipientMlKemSpkiDer: Buffer;
  recipientX25519SpkiDer: Buffer;
  ephemeralX25519SpkiDer: Buffer;
  mlKemCiphertext: Buffer;
  keyVersion: string;
  aadBytes: Buffer;
}): Buffer {
  // Formal concatenation + transcript-bound HKDF combiner aligned with NIST/IETF hybrid KEM specs:
  // security holds as long as EITHER ML-KEM-768 (PQ) OR X25519 (classical) remains uncompromised.
  // The full transcript (>1 KB due to ML-KEM-768 1088B ciphertext) is SHA-256 hashed into HKDF
  // salt while info carries the fixed-length domain label and keyVersion (staying <1024B Node cap).
  const ikm = Buffer.concat([params.mlKemSharedSecret, params.x25519SharedSecret]);
  const salt = crypto
    .createHash('sha256')
    .update(params.recipientMlKemSpkiDer)
    .update(params.recipientX25519SpkiDer)
    .update(params.ephemeralX25519SpkiDer)
    .update(params.mlKemCiphertext)
    .update(params.aadBytes)
    .digest();
  const info = Buffer.from(
    `WAYONES-HYBRID-MLKEM768-X25519-AES256GCM-V1|${params.keyVersion}`,
    'utf8',
  );
  try {
    return Buffer.from(crypto.hkdfSync('sha256', ikm, salt, info, 32));
  } finally {
    ikm.fill(0);
  }
}

export function generateHybridPqKemKeyPair(keyVersion = 'pq-k1'): HybridPqKemKeyPair {
  assertHybridPqRuntimeReady();
  const validVersion = assertSafeKeyVersion(keyVersion);
  const mlKem = crypto.generateKeyPairSync('ml-kem-768' as any);
  const x25519 = crypto.generateKeyPairSync('x25519');
  return {
    keyVersion: validVersion,
    algorithm: 'HYBRID-MLKEM768-X25519-HKDF-SHA256-V1',
    mlKemPublicKeyPem: mlKem.publicKey.export({ format: 'pem', type: 'spki' }).toString(),
    mlKemPrivateKeyPem: mlKem.privateKey.export({ format: 'pem', type: 'pkcs8' }).toString(),
    x25519PublicKeyPem: x25519.publicKey.export({ format: 'pem', type: 'spki' }).toString(),
    x25519PrivateKeyPem: x25519.privateKey.export({ format: 'pem', type: 'pkcs8' }).toString(),
  };
}

/**
 * Establishes a hybrid ML-KEM-768 + X25519 shared key and seals plaintext with AES-256-GCM
 * bound to AAD and key version. Strictly fail-closed on unsupported runtimes or malformed keys.
 */
export function sealHybridPqEnvelope(params: {
  plaintext: Buffer | string;
  mlKemPublicKeyPem: string;
  x25519PublicKeyPem: string;
  keyVersion: string;
  aad?: Buffer | string;
}): HybridPqEncryptedEnvelope {
  assertHybridPqRuntimeReady();
  const keyVersion = assertSafeKeyVersion(params.keyVersion);
  const plaintextBuf = Buffer.isBuffer(params.plaintext)
    ? params.plaintext
    : Buffer.from(params.plaintext, 'utf8');
  const aadBytes = params.aad
    ? (Buffer.isBuffer(params.aad) ? params.aad : Buffer.from(params.aad, 'utf8'))
    : Buffer.alloc(0);

  const recipientMlKemPub = crypto.createPublicKey(params.mlKemPublicKeyPem);
  const recipientX25519Pub = crypto.createPublicKey(params.x25519PublicKeyPem);
  if ((recipientMlKemPub.asymmetricKeyType as string) !== 'ml-kem-768') {
    throw new Error('Recipient ML-KEM public key must use ml-kem-768.');
  }
  if (recipientX25519Pub.asymmetricKeyType !== 'x25519') {
    throw new Error('Recipient classical key must use x25519.');
  }

  const ephemeralX25519 = crypto.generateKeyPairSync('x25519');
  const encapResult = (crypto as any).encapsulate(recipientMlKemPub) as {
    sharedKey: Buffer;
    ciphertext: Buffer;
  };
  if (
    !Buffer.isBuffer(encapResult?.ciphertext) ||
    encapResult.ciphertext.length !== ML_KEM_768_CIPHERTEXT_BYTES ||
    !Buffer.isBuffer(encapResult?.sharedKey) ||
    encapResult.sharedKey.length !== ML_KEM_768_SHARED_SECRET_BYTES
  ) {
    throw new Error('ML-KEM-768 encapsulation produced unexpected lengths.');
  }

  const x25519Shared = crypto.diffieHellman({
    privateKey: ephemeralX25519.privateKey,
    publicKey: recipientX25519Pub,
  });
  if (x25519Shared.length !== X25519_SHARED_SECRET_BYTES) {
    x25519Shared.fill(0);
    encapResult.sharedKey.fill(0);
    throw new Error('X25519 ECDH shared secret length mismatch.');
  }

  const recipientMlKemSpkiDer = recipientMlKemPub.export({ format: 'der', type: 'spki' });
  const recipientX25519SpkiDer = recipientX25519Pub.export({ format: 'der', type: 'spki' });
  const ephemeralX25519SpkiDer = ephemeralX25519.publicKey.export({ format: 'der', type: 'spki' });

  let aesKey: Buffer | null = null;
  try {
    aesKey = deriveHybridKeyEncryptionKey({
      mlKemSharedSecret: encapResult.sharedKey,
      x25519SharedSecret: x25519Shared,
      recipientMlKemSpkiDer,
      recipientX25519SpkiDer,
      ephemeralX25519SpkiDer,
      mlKemCiphertext: encapResult.ciphertext,
      keyVersion,
      aadBytes,
    });

    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', aesKey, iv);
    const fullAad = Buffer.concat([
      Buffer.from(`wayones-pq-env-v1|${keyVersion}|`, 'utf8'),
      aadBytes,
    ]);
    cipher.setAAD(fullAad);
    const ciphertext = Buffer.concat([cipher.update(plaintextBuf), cipher.final()]);

    return {
      version: 'wayones-pq-env-v1',
      algorithm: 'HYBRID-MLKEM768-X25519-HKDF-SHA256-V1',
      cipher: 'aes-256-gcm',
      keyVersion,
      aadSha256Hex: crypto.createHash('sha256').update(aadBytes).digest('hex'),
      ephemeralX25519SpkiB64u: ephemeralX25519SpkiDer.toString('base64url'),
      mlKemCiphertextB64u: encapResult.ciphertext.toString('base64url'),
      ivB64u: iv.toString('base64url'),
      authTagB64u: cipher.getAuthTag().toString('base64url'),
      ciphertextB64u: ciphertext.toString('base64url'),
    };
  } finally {
    encapResult.sharedKey.fill(0);
    x25519Shared.fill(0);
    if (aesKey) aesKey.fill(0);
  }
}

export function openHybridPqEnvelope(params: {
  envelope: HybridPqEncryptedEnvelope;
  mlKemPrivateKeyPem: string;
  x25519PrivateKeyPem: string;
  expectedKeyVersion?: string;
  expectedAad?: Buffer | string;
}): Buffer {
  assertHybridPqRuntimeReady();
  const env = params.envelope;
  if (
    !env ||
    env.version !== 'wayones-pq-env-v1' ||
    env.algorithm !== 'HYBRID-MLKEM768-X25519-HKDF-SHA256-V1' ||
    env.cipher !== 'aes-256-gcm'
  ) {
    throw new Error('Unsupported or malformed PQ envelope header.');
  }
  const keyVersion = assertSafeKeyVersion(env.keyVersion);
  if (params.expectedKeyVersion && params.expectedKeyVersion !== keyVersion) {
    throw new Error('PQ envelope keyVersion does not match expected key version.');
  }

  const aadBytes = params.expectedAad
    ? (Buffer.isBuffer(params.expectedAad) ? params.expectedAad : Buffer.from(params.expectedAad, 'utf8'))
    : Buffer.alloc(0);
  const actualAadHash = crypto.createHash('sha256').update(aadBytes).digest('hex');
  if (!/^[0-9a-f]{64}$/i.test(env.aadSha256Hex) || actualAadHash !== env.aadSha256Hex.toLowerCase()) {
    throw new Error('PQ envelope AAD commitment mismatch.');
  }

  const mlKemCiphertext = Buffer.from(env.mlKemCiphertextB64u, 'base64url');
  const ephemeralX25519SpkiDer = Buffer.from(env.ephemeralX25519SpkiB64u, 'base64url');
  const iv = Buffer.from(env.ivB64u, 'base64url');
  const authTag = Buffer.from(env.authTagB64u, 'base64url');
  const ciphertext = Buffer.from(env.ciphertextB64u, 'base64url');

  if (
    mlKemCiphertext.length !== ML_KEM_768_CIPHERTEXT_BYTES ||
    iv.length !== 12 ||
    authTag.length !== 16 ||
    ephemeralX25519SpkiDer.length === 0
  ) {
    throw new Error('Malformed PQ KEM ciphertext or AES-GCM parameters.');
  }

  const mlKemPriv = crypto.createPrivateKey(params.mlKemPrivateKeyPem);
  const x25519Priv = crypto.createPrivateKey(params.x25519PrivateKeyPem);
  if ((mlKemPriv.asymmetricKeyType as string) !== 'ml-kem-768') {
    throw new Error('Private ML-KEM key must use ml-kem-768.');
  }
  if (x25519Priv.asymmetricKeyType !== 'x25519') {
    throw new Error('Private classical key must use x25519.');
  }

  const ephemPub = crypto.createPublicKey({ key: ephemeralX25519SpkiDer, format: 'der', type: 'spki' });
  if (ephemPub.asymmetricKeyType !== 'x25519') {
    throw new Error('Ephemeral key inside PQ envelope must use x25519.');
  }

  const mlKemShared = (crypto as any).decapsulate(mlKemPriv, mlKemCiphertext) as Buffer;
  const x25519Shared = crypto.diffieHellman({ privateKey: x25519Priv, publicKey: ephemPub });
  if (
    !Buffer.isBuffer(mlKemShared) ||
    mlKemShared.length !== ML_KEM_768_SHARED_SECRET_BYTES ||
    x25519Shared.length !== X25519_SHARED_SECRET_BYTES
  ) {
    if (Buffer.isBuffer(mlKemShared)) mlKemShared.fill(0);
    x25519Shared.fill(0);
    throw new Error('Hybrid KEM decapsulation failed.');
  }

  const recipientMlKemSpkiDer = crypto.createPublicKey(mlKemPriv).export({ format: 'der', type: 'spki' });
  const recipientX25519SpkiDer = crypto.createPublicKey(x25519Priv).export({ format: 'der', type: 'spki' });

  let aesKey: Buffer | null = null;
  try {
    aesKey = deriveHybridKeyEncryptionKey({
      mlKemSharedSecret: mlKemShared,
      x25519SharedSecret: x25519Shared,
      recipientMlKemSpkiDer,
      recipientX25519SpkiDer,
      ephemeralX25519SpkiDer,
      mlKemCiphertext,
      keyVersion,
      aadBytes,
    });
    const decipher = crypto.createDecipheriv('aes-256-gcm', aesKey, iv);
    const fullAad = Buffer.concat([
      Buffer.from(`wayones-pq-env-v1|${keyVersion}|`, 'utf8'),
      aadBytes,
    ]);
    decipher.setAAD(fullAad);
    decipher.setAuthTag(authTag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } finally {
    mlKemShared.fill(0);
    x25519Shared.fill(0);
    if (aesKey) aesKey.fill(0);
  }
}

export function generateOffchainPqSigningKeyPair(
  algorithm: PostQuantumSignatureAlgorithm = 'ml-dsa-65',
  keyVersion = 'sig-k1',
): { algorithm: PostQuantumSignatureAlgorithm; keyVersion: string; publicKeyPem: string; privateKeyPem: string } {
  const caps = getPostQuantumRuntimeCapabilities();
  if (algorithm === 'ml-dsa-65' && !caps.supportsMlDsa65) {
    throw new Error('PQ_RUNTIME_UNSUPPORTED: Active runtime does not support FIPS 204 ml-dsa-65.');
  }
  if (algorithm === 'slh-dsa-sha2-128s' && !caps.supportsSlhDsa128s) {
    throw new Error('PQ_RUNTIME_UNSUPPORTED: Active runtime does not support FIPS 205 slh-dsa-sha2-128s.');
  }
  const validVersion = assertSafeKeyVersion(keyVersion);
  const kp = crypto.generateKeyPairSync(algorithm as any);
  return {
    algorithm,
    keyVersion: validVersion,
    publicKeyPem: kp.publicKey.export({ format: 'pem', type: 'spki' }).toString(),
    privateKeyPem: kp.privateKey.export({ format: 'pem', type: 'pkcs8' }).toString(),
  };
}

/**
 * Signs an off-chain attestation/receipt payload using NIST FIPS 204 (ML-DSA-65) or
 * FIPS 205 (SLH-DSA-SHA2-128s) with domain separation. Off-chain use only.
 */
export function signOffchainPqAttestation(params: {
  payload: Buffer | string;
  privateKeyPem: string;
  algorithm: PostQuantumSignatureAlgorithm;
  domain: string;
  keyVersion: string;
}): OffchainPqSignatureEnvelope {
  const keyVersion = assertSafeKeyVersion(params.keyVersion);
  if (!/^[a-zA-Z0-9._:-]{1,64}$/.test(params.domain)) {
    throw new Error('Invalid off-chain attestation domain.');
  }
  const privKey = crypto.createPrivateKey(params.privateKeyPem);
  if ((privKey.asymmetricKeyType as string) !== params.algorithm) {
    throw new Error(`Private key type does not match requested algorithm ${params.algorithm}.`);
  }
  const payloadBuf = Buffer.isBuffer(params.payload)
    ? params.payload
    : Buffer.from(params.payload, 'utf8');
  const payloadSha256Hex = crypto.createHash('sha256').update(payloadBuf).digest('hex');
  const signedMessage = Buffer.from(
    `WAYONES-PQ-OFFCHAIN-SIG-V1|${params.algorithm}|${params.domain}|${keyVersion}|${payloadSha256Hex}`,
    'utf8',
  );
  const sig = crypto.sign(null, signedMessage, privKey);
  return {
    version: 'wayones-pq-sig-v1',
    scope: 'OFFCHAIN_ATTESTATION_ONLY',
    algorithm: params.algorithm,
    keyVersion,
    domain: params.domain,
    payloadSha256Hex,
    signatureB64u: sig.toString('base64url'),
  };
}

export function verifyOffchainPqAttestation(params: {
  payload: Buffer | string;
  envelope: OffchainPqSignatureEnvelope;
  publicKeyPem: string;
  expectedDomain: string;
  expectedAlgorithm?: PostQuantumSignatureAlgorithm;
  expectedKeyVersion?: string;
}): boolean {
  try {
    const env = params.envelope;
    if (
      !env ||
      env.version !== 'wayones-pq-sig-v1' ||
      env.scope !== 'OFFCHAIN_ATTESTATION_ONLY' ||
      env.domain !== params.expectedDomain
    ) {
      return false;
    }
    if (params.expectedAlgorithm && env.algorithm !== params.expectedAlgorithm) return false;
    if (params.expectedKeyVersion && env.keyVersion !== params.expectedKeyVersion) return false;

    const pubKey = crypto.createPublicKey(params.publicKeyPem);
    if ((pubKey.asymmetricKeyType as string) !== env.algorithm) return false;

    const payloadBuf = Buffer.isBuffer(params.payload)
      ? params.payload
      : Buffer.from(params.payload, 'utf8');
    const actualSha = crypto.createHash('sha256').update(payloadBuf).digest('hex');
    if (actualSha !== env.payloadSha256Hex.toLowerCase()) return false;

    const signedMessage = Buffer.from(
      `WAYONES-PQ-OFFCHAIN-SIG-V1|${env.algorithm}|${env.domain}|${env.keyVersion}|${actualSha}`,
      'utf8',
    );
    const sig = Buffer.from(env.signatureB64u, 'base64url');
    if (sig.length === 0) return false;
    return crypto.verify(null, signedMessage, pubKey, sig);
  } catch {
    return false;
  }
}
