import 'server-only';

import crypto from 'node:crypto';
import { getOwnRecordValue } from '@/lib/security/own-record-value';

export interface ParsedSecretKeyRing {
  primaryKeyId: string;
  keys: Readonly<Record<string, Buffer>>;
}

export interface WrappedDataKey {
  keyId: string;
  wrapIv: Buffer;
  wrapAuthTag: Buffer;
  wrappedDek: Buffer;
}

export interface EnvelopeKeyProvider {
  readonly providerName: string;
  readonly isHardwareBacked: boolean;
  readonly activeKeyId: string;
  wrapDataKey(dek: Buffer, context: string): Promise<WrappedDataKey> | WrappedDataKey;
  unwrapDataKey(wrapped: WrappedDataKey, context: string): Promise<Buffer> | Buffer;
}

const ENV_V2_STRING_PREFIX = 'v2:env:aes256gcm';
const ENV_V2_BINARY_MAGIC = Buffer.from('PAXONES_ENV_V2', 'ascii');
const MAX_ENVELOPE_BINARY_BYTES = 40 * 1024 * 1024;
const MAX_KEY_ID_LEN = 48;

/**
 * Validates and decodes a dedicated 256-bit secret key from hex, 32-char UTF-8,
 * or canonical 44-char Base64 without any non-secret fallbacks.
 */
export function parseStrict256BitKeyMaterial(rawKey: string, keyLabel: string): Buffer {
  if (!rawKey || typeof rawKey !== 'string' || !rawKey.trim()) {
    throw new Error(`${keyLabel} is not configured.`);
  }
  const cleanKey = rawKey.trim();
  let keyBuffer: Buffer;
  if (/^[0-9a-fA-F]{64}$/.test(cleanKey)) {
    keyBuffer = Buffer.from(cleanKey, 'hex');
  } else if (cleanKey.length === 32) {
    keyBuffer = Buffer.from(cleanKey, 'utf8');
  } else if (cleanKey.length === 44) {
    keyBuffer = Buffer.from(cleanKey, 'base64');
    if (keyBuffer.length !== 32 || keyBuffer.toString('base64') !== cleanKey) {
      throw new Error(`${keyLabel} must be canonical Base64.`);
    }
  } else {
    throw new Error(`${keyLabel} must encode exactly 32 bytes (64 hex chars, 32 UTF-8 bytes, or canonical Base64).`);
  }
  if (keyBuffer.length !== 32) {
    throw new Error(`${keyLabel} must decode to exactly 32 bytes.`);
  }
  return keyBuffer;
}

/**
 * Builds an isolated keyring supporting a mandatory primary key plus an optional
 * comma-separated or single PREVIOUS rotation key (zero-downtime rotation).
 */
export function loadKeyRingFromEnv(params: {
  primaryEnvName: string;
  previousEnvName?: string;
  keyringEnvName?: string;
  defaultPrimaryKeyId?: string;
  env?: Readonly<Record<string, string | undefined>>;
}): ParsedSecretKeyRing {
  const env = params.env ?? process.env;
  const primaryRaw = getOwnRecordValue(env, params.primaryEnvName);
  const primaryKey = parseStrict256BitKeyMaterial(primaryRaw || '', params.primaryEnvName);
  const primaryKeyId = params.defaultPrimaryKeyId || 'k1';

  const keyMap = Object.create(null) as Record<string, Buffer>;
  Reflect.set(keyMap, primaryKeyId, primaryKey);

  if (params.previousEnvName) {
    const prevRaw = getOwnRecordValue(env, params.previousEnvName)?.trim();
    if (prevRaw) {
      const entries = prevRaw.split(',').map((s) => s.trim()).filter(Boolean);
      entries.forEach((entry, idx) => {
        const keyId = `prev${idx + 1}`;
        Reflect.set(keyMap, keyId, parseStrict256BitKeyMaterial(entry, `${params.previousEnvName}[${idx}]`));
      });
    }
  }

  if (params.keyringEnvName) {
    const jsonRaw = getOwnRecordValue(env, params.keyringEnvName)?.trim();
    if (jsonRaw) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(jsonRaw);
      } catch {
        throw new Error(`${params.keyringEnvName} must be valid JSON mapping keyId -> 256-bit key.`);
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error(`${params.keyringEnvName} must be a JSON object.`);
      }
      for (const [kid, val] of Object.entries(parsed as Record<string, unknown>)) {
        if (!/^[a-zA-Z0-9._-]{1,48}$/.test(kid) || typeof val !== 'string') {
          throw new Error(`${params.keyringEnvName} contains an invalid key entry.`);
        }
        Reflect.set(keyMap, kid, parseStrict256BitKeyMaterial(val, `${params.keyringEnvName}.${kid}`));
      }
    }
  }

  return {
    primaryKeyId,
    keys: Object.freeze(keyMap),
  };
}

function deriveKeyWrappingSubkey(masterKek: Buffer, domain: string, keyId: string): Buffer {
  return Buffer.from(
    crypto.hkdfSync(
      'sha256',
      masterKek,
      Buffer.from(`WAYONES_ENVELOPE_WRAP_SALT_V2|${domain}`, 'utf8'),
      Buffer.from(`WAYONES_ENVELOPE_KEK_V2|${keyId}`, 'utf8'),
      32,
    ),
  );
}

/**
 * Local environment keyring provider implementing DEK-per-record envelope wrapping
 * with HKDF domain separation, versioned Key IDs, and AAD binding.
 */
export class LocalEnvEnvelopeKeyProvider implements EnvelopeKeyProvider {
  readonly providerName = 'local-env-keyring';
  readonly isHardwareBacked = false;
  readonly activeKeyId: string;
  private readonly domain: string;
  private readonly ring: ParsedSecretKeyRing;

  constructor(domain: string, ring: ParsedSecretKeyRing) {
    if (!/^[a-zA-Z0-9._:-]{1,64}$/.test(domain)) {
      throw new Error('Envelope key domain is invalid.');
    }
    if (!/^[a-zA-Z0-9._-]{1,48}$/.test(ring.primaryKeyId) || !getOwnRecordValue(ring.keys, ring.primaryKeyId)) {
      throw new Error('Primary envelope key ID is not present in keyring.');
    }
    this.domain = domain;
    this.ring = ring;
    this.activeKeyId = ring.primaryKeyId;
  }

  wrapDataKey(dek: Buffer, context: string): WrappedDataKey {
    if (!Buffer.isBuffer(dek) || dek.length !== 32) {
      throw new Error('Data encryption key must be exactly 32 bytes.');
    }
    const masterKek = getOwnRecordValue(this.ring.keys, this.activeKeyId);
    if (!masterKek) {
      throw new Error('Active envelope key is unavailable.');
    }
    const wrapKek = deriveKeyWrappingSubkey(masterKek, this.domain, this.activeKeyId);
    const wrapIv = crypto.randomBytes(12);
    const aad = Buffer.from(`v2|wrap|${this.domain}|${this.activeKeyId}|${context}`, 'utf8');
    const cipher = crypto.createCipheriv('aes-256-gcm', wrapKek, wrapIv);
    cipher.setAAD(aad);
    const wrappedDek = Buffer.concat([cipher.update(dek), cipher.final()]);
    return {
      keyId: this.activeKeyId,
      wrapIv,
      wrapAuthTag: cipher.getAuthTag(),
      wrappedDek,
    };
  }

  unwrapDataKey(wrapped: WrappedDataKey, context: string): Buffer {
    if (
      !wrapped ||
      !/^[a-zA-Z0-9._-]{1,48}$/.test(wrapped.keyId) ||
      wrapped.wrapIv.length !== 12 ||
      wrapped.wrapAuthTag.length !== 16 ||
      wrapped.wrappedDek.length !== 32
    ) {
      throw new Error('Wrapped data key structure is invalid.');
    }
    const masterKek = getOwnRecordValue(this.ring.keys, wrapped.keyId);
    if (!masterKek) {
      throw new Error('Envelope key version not found for decryption.');
    }
    const wrapKek = deriveKeyWrappingSubkey(masterKek, this.domain, wrapped.keyId);
    const aad = Buffer.from(`v2|wrap|${this.domain}|${wrapped.keyId}|${context}`, 'utf8');
    const decipher = crypto.createDecipheriv('aes-256-gcm', wrapKek, wrapped.wrapIv);
    decipher.setAAD(aad);
    decipher.setAuthTag(wrapped.wrapAuthTag);
    const dek = Buffer.concat([decipher.update(wrapped.wrappedDek), decipher.final()]);
    if (dek.length !== 32) {
      throw new Error('Unwrapped data key length mismatch.');
    }
    return dek;
  }
}

/**
 * Fail-closed KMS/HSM Envelope Key Provider boundary.
 * Actual vendor transport/authentication (AWS KMS, GCP KMS, Azure Key Vault HSM)
 * must be connected and vendor-tested before setting KmsTransport adapter.
 */
export class UnconfiguredExternalKmsEnvelopeProvider implements EnvelopeKeyProvider {
  readonly providerName = 'external-kms-unconfigured';
  readonly isHardwareBacked = false;
  readonly activeKeyId: string;

  constructor(keyId = process.env.CUSTODY_KMS_KEK_ID?.trim() || 'kms-unconfigured') {
    this.activeKeyId = keyId;
  }

  wrapDataKey(): never {
    throw new Error('KMS_ENVELOPE_UNCONFIGURED: Non-exportable external KMS/HSM envelope provider is not provisioned.');
  }

  unwrapDataKey(): never {
    throw new Error('KMS_ENVELOPE_UNCONFIGURED: Non-exportable external KMS/HSM envelope provider is not provisioned.');
  }
}

function zeroBuffer(buf: Buffer | null | undefined): void {
  if (Buffer.isBuffer(buf)) buf.fill(0);
}

/**
 * Encrypts a UTF-8 secret into a versioned DEK-per-record AAD-bound AES-256-GCM envelope string:
 * `v2:env:aes256gcm:<kid>:<wrappedDekB64u>:<wrapIvB64u>:<wrapTagB64u>:<dataIvB64u>:<dataTagB64u>:<ctB64u>`
 */
export async function sealEnvelopeString(
  plaintext: string,
  context: string,
  provider: EnvelopeKeyProvider,
): Promise<string> {
  if (typeof plaintext !== 'string' || plaintext.length === 0) {
    throw new Error('Envelope plaintext must be a non-empty string.');
  }
  const dek = crypto.randomBytes(32);
  try {
    const wrapped = await provider.wrapDataKey(dek, context);
    const dataIv = crypto.randomBytes(12);
    const dataAad = Buffer.from(`v2|data|${wrapped.keyId}|${context}`, 'utf8');
    const cipher = crypto.createCipheriv('aes-256-gcm', dek, dataIv);
    cipher.setAAD(dataAad);
    const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const dataTag = cipher.getAuthTag();
    return [
      ENV_V2_STRING_PREFIX,
      wrapped.keyId,
      wrapped.wrappedDek.toString('base64url'),
      wrapped.wrapIv.toString('base64url'),
      wrapped.wrapAuthTag.toString('base64url'),
      dataIv.toString('base64url'),
      dataTag.toString('base64url'),
      ciphertext.toString('base64url'),
    ].join(':');
  } finally {
    zeroBuffer(dek);
  }
}

export function isV2EnvelopeString(value: string | null | undefined): boolean {
  if (!value || typeof value !== 'string') return false;
  const parts = value.trim().split(':');
  return (
    parts.length === 10 &&
    `${parts[0]}:${parts[1]}:${parts[2]}` === ENV_V2_STRING_PREFIX &&
    /^[a-zA-Z0-9._-]{1,48}$/.test(parts[3]) &&
    parts[4].length > 0 &&
    parts[5].length > 0 &&
    parts[6].length > 0 &&
    parts[7].length > 0 &&
    parts[8].length > 0 &&
    parts[9].length > 0
  );
}

export async function openEnvelopeString(
  envelope: string,
  expectedContext: string,
  provider: EnvelopeKeyProvider,
): Promise<{ plaintext: string; keyId: string }> {
  if (!isV2EnvelopeString(envelope)) {
    throw new Error('Envelope string is invalid or unsupported.');
  }
  const parts = envelope.trim().split(':');
  const keyId = parts[3];
  const wrappedDek = Buffer.from(parts[4], 'base64url');
  const wrapIv = Buffer.from(parts[5], 'base64url');
  const wrapAuthTag = Buffer.from(parts[6], 'base64url');
  const dataIv = Buffer.from(parts[7], 'base64url');
  const dataTag = Buffer.from(parts[8], 'base64url');
  const ciphertext = Buffer.from(parts[9], 'base64url');

  if (dataIv.length !== 12 || dataTag.length !== 16 || ciphertext.length === 0) {
    throw new Error('Envelope payload parameters are invalid.');
  }

  let dek: Buffer | null = null;
  try {
    dek = await provider.unwrapDataKey(
      { keyId, wrappedDek, wrapIv, wrapAuthTag },
      expectedContext,
    );
    const dataAad = Buffer.from(`v2|data|${keyId}|${expectedContext}`, 'utf8');
    const decipher = crypto.createDecipheriv('aes-256-gcm', dek, dataIv);
    decipher.setAAD(dataAad);
    decipher.setAuthTag(dataTag);
    const plainBuf = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return { plaintext: plainBuf.toString('utf8'), keyId };
  } finally {
    zeroBuffer(dek);
  }
}

export function isV2EnvelopeBuffer(value: Buffer | null | undefined): boolean {
  return (
    Buffer.isBuffer(value) &&
    value.length > ENV_V2_BINARY_MAGIC.length + 2 + 1 + 12 + 16 + 32 + 12 + 16 &&
    value.subarray(0, ENV_V2_BINARY_MAGIC.length).equals(ENV_V2_BINARY_MAGIC)
  );
}

/**
 * Encrypts a binary object into compact `PAXONES_ENV_V2` format with per-object random DEK,
 * key-version ID, and SHA-256(context) AAD commitment.
 */
export async function sealEnvelopeBuffer(
  plaintext: Buffer,
  context: string,
  provider: EnvelopeKeyProvider,
): Promise<Buffer> {
  if (!Buffer.isBuffer(plaintext) || plaintext.length > MAX_ENVELOPE_BINARY_BYTES) {
    throw new Error('Envelope binary payload is invalid or exceeds limit.');
  }
  const dek = crypto.randomBytes(32);
  try {
    const wrapped = await provider.wrapDataKey(dek, context);
    const kidBytes = Buffer.from(wrapped.keyId, 'utf8');
    if (kidBytes.length < 1 || kidBytes.length > MAX_KEY_ID_LEN) {
      throw new Error('Key ID length exceeds bounds.');
    }
    const dataIv = crypto.randomBytes(12);
    const dataAad = Buffer.from(`v2|bin|${wrapped.keyId}|${context}`, 'utf8');
    const cipher = crypto.createCipheriv('aes-256-gcm', dek, dataIv);
    cipher.setAAD(dataAad);
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const dataTag = cipher.getAuthTag();
    const kidLenBuf = Buffer.allocUnsafe(2);
    kidLenBuf.writeUInt16BE(kidBytes.length, 0);

    return Buffer.concat([
      ENV_V2_BINARY_MAGIC,
      kidLenBuf,
      kidBytes,
      wrapped.wrapIv,
      wrapped.wrapAuthTag,
      wrapped.wrappedDek,
      dataIv,
      dataTag,
      ciphertext,
    ]);
  } finally {
    zeroBuffer(dek);
  }
}

export async function openEnvelopeBuffer(
  envelope: Buffer,
  expectedContext: string,
  provider: EnvelopeKeyProvider,
): Promise<{ plaintext: Buffer; keyId: string }> {
  if (!isV2EnvelopeBuffer(envelope)) {
    throw new Error('Binary envelope format is invalid.');
  }
  let pos = ENV_V2_BINARY_MAGIC.length;
  const kidLen = envelope.readUInt16BE(pos);
  pos += 2;
  if (kidLen < 1 || kidLen > MAX_KEY_ID_LEN || pos + kidLen + 12 + 16 + 32 + 12 + 16 >= envelope.length + 1) {
    throw new Error('Binary envelope header is malformed.');
  }
  const keyId = envelope.subarray(pos, pos + kidLen).toString('utf8');
  pos += kidLen;
  const wrapIv = envelope.subarray(pos, pos + 12);
  pos += 12;
  const wrapAuthTag = envelope.subarray(pos, pos + 16);
  pos += 16;
  const wrappedDek = envelope.subarray(pos, pos + 32);
  pos += 32;
  const dataIv = envelope.subarray(pos, pos + 12);
  pos += 12;
  const dataTag = envelope.subarray(pos, pos + 16);
  pos += 16;
  const ciphertext = envelope.subarray(pos);

  let dek: Buffer | null = null;
  try {
    dek = await provider.unwrapDataKey(
      { keyId, wrappedDek, wrapIv, wrapAuthTag },
      expectedContext,
    );
    const dataAad = Buffer.from(`v2|bin|${keyId}|${expectedContext}`, 'utf8');
    const decipher = crypto.createDecipheriv('aes-256-gcm', dek, dataIv);
    decipher.setAAD(dataAad);
    decipher.setAuthTag(dataTag);
    const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return { plaintext, keyId };
  } finally {
    zeroBuffer(dek);
  }
}

/**
 * Re-wraps an existing envelope string under a rotated key provider/keyId while verifying
 * the original AAD context. Throws if authentication fails under the prior key.
 */
export async function rotateEnvelopeStringKey(
  envelope: string,
  expectedContext: string,
  currentProvider: EnvelopeKeyProvider,
  nextProvider: EnvelopeKeyProvider,
): Promise<string> {
  const { plaintext } = await openEnvelopeString(envelope, expectedContext, currentProvider);
  return sealEnvelopeString(plaintext, expectedContext, nextProvider);
}
