/**
 * LOCAL PROOF-OF-CONCEPT ONLY — DECENTRALIZED SECP256K1 THRESHOLD MPC SIGNER
 *
 * Implements a verifiable local multi-party computation (MPC) / threshold ECDSA
 * proof-of-concept over secp256k1 using:
 *   1. No-dealer Feldman Verifiable Secret Sharing (VSS) Distributed Key Generation (DKG).
 *   2. Ephemeral X25519 ECDH + HKDF-SHA256 + AES-256-GCM encrypted & authenticated peer transport
 *      with session-ID and canonical signing-intent AAD binding.
 *   3. Paillier homomorphic Multiplicative-to-Additive (MtA) t-of-n threshold ECDSA signing
 *      where neither the combined private key nor the ephemeral ECDSA nonce is ever assembled
 *      in plaintext by any peer or coordinator.
 *   4. Zero-constant-term Feldman VSS proactive share resharing/refresh.
 *   5. NonExportableSignerProvider boundary enforcement (intent digest, policy context,
 *      expiry, replay nonce protection, and chain-specific tx envelope verification).
 *
 * CRITICAL PRODUCTION RESTRICTION:
 *   A single-host TypeScript simulation is NOT independent hardware/MPC custody.
 *   This module strictly fails closed when NODE_ENV === 'production' or when
 *   PRODUCTION_FUNDS_CAPABILITIES.nonExportableSigner is enabled.
 */

import {
  createCipheriv,
  createDecipheriv,
  createHash,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  KeyObject,
  randomBytes,
  randomUUID,
} from 'node:crypto';
import * as bitcoin from 'bitcoinjs-lib';
import { ethers } from 'ethers';
import * as ecc from 'tiny-secp256k1';
import { TronWeb } from 'tronweb';
import {
  isCanonicalLowSEcdsa,
  NonExportableSignerProvider,
  SignerExecutionContext,
  SECP256K1_HALF_ORDER,
  SECP256K1_ORDER,
  SignedTransactionEnvelope,
  SigningIntentContract,
  validateBip174PsbtAgainstIntent,
  verifyReconstructedSignedEnvelope,
  verifySigningIntentPolicy,
} from '@/lib/custody/non-exportable-signer';
import { PRODUCTION_FUNDS_CAPABILITIES } from '@/lib/security/production-funds-readiness';

export const MPC_POC_ATTESTATION_STATUS =
  'NON-EXPORTABLE SIGNER NOT PRODUCTION ATTESTED' as const;

const Q = SECP256K1_ORDER;

function mod(a: bigint, m: bigint): bigint {
  const res = a % m;
  return res >= 0n ? res : res + m;
}

function modPow(base: bigint, exp: bigint, m: bigint): bigint {
  let result = 1n;
  let b = mod(base, m);
  let e = exp;
  while (e > 0n) {
    if ((e & 1n) === 1n) {
      result = (result * b) % m;
    }
    b = (b * b) % m;
    e >>= 1n;
  }
  return result;
}

function gcd(a: bigint, b: bigint): bigint {
  let x = a < 0n ? -a : a;
  let y = b < 0n ? -b : b;
  while (y !== 0n) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x;
}

function modInv(a: bigint, m: bigint): bigint {
  let t = 0n;
  let newT = 1n;
  let r = m;
  let newR = mod(a, m);
  while (newR !== 0n) {
    const quotient = r / newR;
    [t, newT] = [newT, t - quotient * newT];
    [r, newR] = [newR, r - quotient * newR];
  }
  if (r !== 1n) {
    throw new Error('CUSTODY_MPC_MODULAR_INVERSE_DOES_NOT_EXIST');
  }
  return t < 0n ? t + m : t;
}

function base64UrlToBigInt(value: string): bigint {
  const buf = Buffer.from(value, 'base64url');
  return BigInt('0x' + buf.toString('hex'));
}

function bigIntToBytes32(value: bigint): Uint8Array {
  const clean = mod(value, Q).toString(16).padStart(64, '0');
  return Uint8Array.from(Buffer.from(clean, 'hex'));
}

function bytes32ToBigInt(bytes: Uint8Array): bigint {
  if (bytes.length !== 32) {
    throw new Error('CUSTODY_MPC_INVALID_SCALAR_LENGTH');
  }
  return BigInt('0x' + Buffer.from(bytes).toString('hex'));
}

function randomNonZeroScalar(upperBound: bigint = Q): bigint {
  const byteLen = Math.ceil(upperBound.toString(2).length / 8) + 8;
  for (let attempt = 0; attempt < 32; attempt += 1) {
    const candidate = BigInt('0x' + randomBytes(byteLen).toString('hex')) % (upperBound - 1n) + 1n;
    if (candidate > 0n && candidate < upperBound) {
      return candidate;
    }
  }
  throw new Error('CUSTODY_MPC_RNG_FAILED');
}

function randomMaskBits(bitLength: number): bigint {
  const bytes = randomBytes(Math.ceil(bitLength / 8));
  return BigInt('0x' + bytes.toString('hex'));
}

function scalarToPoint(scalar: bigint, compressed = true): Uint8Array {
  const s = mod(scalar, Q);
  if (s === 0n) {
    throw new Error('CUSTODY_MPC_ZERO_SCALAR_POINT');
  }
  const pt = ecc.pointFromScalar(bigIntToBytes32(s), compressed);
  if (!pt) {
    throw new Error('CUSTODY_MPC_POINT_FROM_SCALAR_FAILED');
  }
  return pt;
}

function addPoints(points: Uint8Array[], compressed = true): Uint8Array {
  if (points.length === 0) {
    throw new Error('CUSTODY_MPC_EMPTY_POINT_SUM');
  }
  let acc = points[0];
  for (let idx = 1; idx < points.length; idx += 1) {
    const next = ecc.pointAdd(acc, points[idx], compressed);
    if (!next) {
      throw new Error('CUSTODY_MPC_POINT_AT_INFINITY');
    }
    acc = next;
  }
  return acc;
}

interface PaillierPublicKey {
  n: bigint;
  n2: bigint;
}

interface PaillierKeyPair {
  publicKey: PaillierPublicKey;
  lambda: bigint;
  mu: bigint;
}

function generatePaillierKeyPair(): PaillierKeyPair {
  // Use OpenSSL's audited 2048-bit RSA prime generator for local PoC additive-homomorphic MtA.
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = privateKey.export({ format: 'jwk' }) as { p?: string; q?: string; n?: string };
  if (!jwk.p || !jwk.q || !jwk.n) {
    throw new Error('CUSTODY_MPC_PAILLIER_KEYGEN_FAILED');
  }
  const p = base64UrlToBigInt(jwk.p);
  const qPrime = base64UrlToBigInt(jwk.q);
  const n = p * qPrime;
  const n2 = n * n;
  const p1 = p - 1n;
  const q1 = qPrime - 1n;
  const g = gcd(p1, q1);
  const lambda = (p1 / g) * q1;
  // With Damgard-Jurik g = n + 1, L((n+1)^lambda mod n^2) = lambda mod n, so mu = lambda^-1 mod n.
  const mu = modInv(lambda, n);
  return {
    publicKey: { n, n2 },
    lambda,
    mu,
  };
}

function paillierEncrypt(pub: PaillierPublicKey, plaintext: bigint): bigint {
  const m = mod(plaintext, pub.n);
  let r = randomNonZeroScalar(pub.n);
  while (gcd(r, pub.n) !== 1n) {
    r = randomNonZeroScalar(pub.n);
  }
  const gm = mod(1n + m * pub.n, pub.n2);
  const rn = modPow(r, pub.n, pub.n2);
  return mod(gm * rn, pub.n2);
}

function paillierDecrypt(kp: PaillierKeyPair, ciphertext: bigint): bigint {
  const u = modPow(ciphertext, kp.lambda, kp.publicKey.n2);
  const l = (u - 1n) / kp.publicKey.n;
  return mod(l * kp.mu, kp.publicKey.n);
}

export interface EncryptedPeerEnvelope {
  sessionId: string;
  intentDigest: string;
  phase: 'DKG' | 'MTA' | 'SIGN' | 'RESHARE';
  round: number;
  fromPeerId: string;
  toPeerId: string;
  ivHex: string;
  tagHex: string;
  ciphertextHex: string;
}

export interface PeerTransportIdentity {
  peerId: string;
  x25519PrivateKey: KeyObject;
  x25519PublicKey: KeyObject;
  x25519PublicPem: string;
}

export interface SealedPeerShareEnvelope {
  version: 'wayones-mpc-share-v1';
  peerId: string;
  peerIndex: number;
  epoch: number;
  masterPublicKeyHex: string;
  publicSharePointHex: string;
  ivHex: string;
  tagHex: string;
  ciphertextHex: string;
  sealedAtIso: string;
}

const MAX_PEER_ENVELOPE_BYTES = 131_072;

/**
 * Simulates mutually authenticated, encrypted peer-to-peer transport using
 * X25519 ECDH + HKDF-SHA256 + AES-256-GCM bound to sessionId & intentDigest AAD.
 */
export class AuthenticatedPeerChannel {
  private readonly peers = new Map<string, PeerTransportIdentity>();
  private readonly revokedPeers = new Set<string>();
  private readonly seenMessageIds = new Set<string>();

  constructor(peerIds: string[]) {
    for (const peerId of peerIds) {
      this.registerPeer(peerId);
    }
  }

  registerPeer(peerId: string): PeerTransportIdentity {
    if (this.revokedPeers.has(peerId)) {
      throw new Error(`CUSTODY_MPC_PEER_REVOKED:${peerId}`);
    }
    const existing = this.peers.get(peerId);
    if (existing) {
      return existing;
    }
    const kp = generateKeyPairSync('x25519');
    const pem = kp.publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const identity: PeerTransportIdentity = {
      peerId,
      x25519PrivateKey: kp.privateKey,
      x25519PublicKey: kp.publicKey,
      x25519PublicPem: pem,
    };
    this.peers.set(peerId, identity);
    return identity;
  }

  revokePeer(peerId: string): void {
    this.revokedPeers.add(peerId);
    this.peers.delete(peerId);
  }

  isPeerRevoked(peerId: string): boolean {
    return this.revokedPeers.has(peerId);
  }

  private deriveSessionAeadKey(
    senderId: string,
    receiverId: string,
    sessionId: string,
    directionSender: string,
    directionReceiver: string,
  ): Buffer {
    const sender = this.peers.get(senderId);
    const receiver = this.peers.get(receiverId);
    if (this.revokedPeers.has(senderId) || this.revokedPeers.has(receiverId)) {
      throw new Error(`CUSTODY_MPC_PEER_REVOKED:${senderId}:${receiverId}`);
    }
    if (!sender || !receiver) {
      throw new Error(`CUSTODY_MPC_UNKNOWN_PEER:${senderId}:${receiverId}`);
    }
    const sharedSecret = diffieHellman({
      privateKey: sender.x25519PrivateKey,
      publicKey: receiver.x25519PublicKey,
    });
    const derived = hkdfSync(
      'sha256',
      sharedSecret,
      Buffer.from(sessionId, 'utf8'),
      Buffer.from(`wayones-mpc-poc-p2p-v1:${directionSender}->${directionReceiver}`, 'utf8'),
      32,
    );
    return Buffer.from(derived);
  }

  private buildAad(params: {
    sessionId: string;
    intentDigest: string;
    phase: EncryptedPeerEnvelope['phase'];
    round: number;
    fromPeerId: string;
    toPeerId: string;
  }): Buffer {
    return Buffer.from(
      JSON.stringify([
        params.sessionId,
        params.intentDigest,
        params.phase,
        params.round,
        params.fromPeerId,
        params.toPeerId,
      ]),
      'utf8',
    );
  }

  seal<T>(params: {
    sessionId: string;
    intentDigest: string;
    phase: EncryptedPeerEnvelope['phase'];
    round: number;
    fromPeerId: string;
    toPeerId: string;
    payload: T;
  }): EncryptedPeerEnvelope {
    const key = this.deriveSessionAeadKey(
      params.fromPeerId,
      params.toPeerId,
      params.sessionId,
      params.fromPeerId,
      params.toPeerId,
    );
    const iv = randomBytes(12);
    const aad = this.buildAad(params);
    const plaintext = Buffer.from(JSON.stringify(params.payload), 'utf8');
    if (plaintext.length > MAX_PEER_ENVELOPE_BYTES) {
      throw new Error('CUSTODY_MPC_MESSAGE_TOO_LARGE');
    }
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(aad);
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    plaintext.fill(0);
    const tag = cipher.getAuthTag();
    return {
      sessionId: params.sessionId,
      intentDigest: params.intentDigest,
      phase: params.phase,
      round: params.round,
      fromPeerId: params.fromPeerId,
      toPeerId: params.toPeerId,
      ivHex: iv.toString('hex'),
      tagHex: tag.toString('hex'),
      ciphertextHex: ciphertext.toString('hex'),
    };
  }

  open<T>(envelope: EncryptedPeerEnvelope, expectedReceiverId: string): T {
    if (envelope.toPeerId !== expectedReceiverId) {
      throw new Error('CUSTODY_MPC_TRANSPORT_RECEIVER_MISMATCH');
    }
    if (envelope.ciphertextHex.length / 2 > MAX_PEER_ENVELOPE_BYTES) {
      throw new Error('CUSTODY_MPC_MESSAGE_TOO_LARGE');
    }
    const replayKey = `${envelope.sessionId}:${envelope.phase}:${envelope.round}:${envelope.fromPeerId}->${envelope.toPeerId}`;
    if (this.seenMessageIds.has(replayKey)) {
      throw new Error('CUSTODY_MPC_TRANSPORT_REPLAY_DETECTED');
    }
    const key = this.deriveSessionAeadKey(
      expectedReceiverId,
      envelope.fromPeerId,
      envelope.sessionId,
      envelope.fromPeerId,
      envelope.toPeerId,
    );
    const aad = this.buildAad(envelope);
    const decipher = createDecipheriv(
      'aes-256-gcm',
      key,
      Buffer.from(envelope.ivHex, 'hex'),
    );
    decipher.setAAD(aad);
    decipher.setAuthTag(Buffer.from(envelope.tagHex, 'hex'));
    try {
      const plaintext = Buffer.concat([
        decipher.update(Buffer.from(envelope.ciphertextHex, 'hex')),
        decipher.final(),
      ]);
      const parsed = JSON.parse(plaintext.toString('utf8')) as T;
      plaintext.fill(0);
      this.seenMessageIds.add(replayKey);
      return parsed;
    } catch {
      throw new Error('CUSTODY_MPC_TRANSPORT_AUTH_FAILED');
    }
  }
}

export interface ThresholdPeerNode {
  peerId: string;
  peerIndex: number; // x_i in [1..n]
  epoch: number;
  /** Secret Shamir evaluation share f(x_i) mod Q — held isolated by this peer only. */
  privateShareScalar: bigint;
  /** Public verification point X_i = x_i * G. */
  publicSharePointHex: string;
  /** Joint secp256k1 master public key (compressed hex). */
  masterPublicKeyHex: string;
  paillierKeyPair: PaillierKeyPair;
}

export interface ThresholdClusterState {
  clusterId: string;
  threshold: number;
  totalPeers: number;
  epoch: number;
  masterPublicKeyHex: string;
  masterUncompressedPublicKeyHex: string;
  derivedAddresses: {
    evmAddress: string;
    btcP2wpkhAddress: string;
    tronAddress: string;
  };
  peers: ThresholdPeerNode[];
  revokedPeerIds?: string[];
  consumedSessionIds?: string[];
  channel: AuthenticatedPeerChannel;
}

function evalPolynomial(coeffs: readonly bigint[], x: bigint): bigint {
  let acc = 0n;
  let xPow = 1n;
  for (const coeff of coeffs) {
    acc = mod(acc + coeff * xPow, Q);
    xPow = mod(xPow * x, Q);
  }
  return acc;
}

function evaluateFeldmanCommitmentPoint(
  commitments: readonly Uint8Array[],
  x: bigint,
): Uint8Array {
  let acc = commitments[0];
  let xPow = mod(x, Q);
  for (let k = 1; k < commitments.length; k += 1) {
    const term = ecc.pointMultiply(commitments[k], bigIntToBytes32(xPow), true);
    if (!term) {
      throw new Error('CUSTODY_MPC_VSS_POINT_MULTIPLY_FAILED');
    }
    const next = ecc.pointAdd(acc, term, true);
    if (!next) {
      throw new Error('CUSTODY_MPC_VSS_POINT_ADD_FAILED');
    }
    acc = next;
    xPow = mod(xPow * x, Q);
  }
  return acc;
}

export function deriveAddressesFromCompressedPubKey(compressedPubKeyHex: string): {
  evmAddress: string;
  btcP2wpkhAddress: string;
  tronAddress: string;
} {
  const normalizedHex = compressedPubKeyHex.startsWith('0x')
    ? compressedPubKeyHex
    : `0x${compressedPubKeyHex}`;
  const evmAddress = ethers.computeAddress(normalizedHex);
  const pubkeyBytes = Buffer.from(normalizedHex.slice(2), 'hex');
  const btcPayment = bitcoin.payments.p2wpkh({
    pubkey: pubkeyBytes,
    network: bitcoin.networks.bitcoin,
  });
  if (!btcPayment.address) {
    throw new Error('CUSTODY_MPC_BTC_ADDRESS_DERIVATION_FAILED');
  }
  const tronHex = '41' + evmAddress.slice(2).toLowerCase();
  const tronAddress = TronWeb.address.fromHex(tronHex);
  return {
    evmAddress,
    btcP2wpkhAddress: btcPayment.address,
    tronAddress,
  };
}

/**
 * Runs a decentralized no-dealer Feldman VSS DKG across N peers for threshold T.
 * Throws in production environments.
 */
export function runThresholdDkgPoc(params: {
  threshold: number;
  totalPeers: number;
  clusterId?: string;
  env?: Readonly<Record<string, string | undefined>>;
}): ThresholdClusterState {
  const env = params.env ?? process.env;
  if (env.NODE_ENV === 'production') {
    throw new Error('CUSTODY_MPC_POC_FORBIDDEN_IN_PRODUCTION');
  }
  if (PRODUCTION_FUNDS_CAPABILITIES.nonExportableSigner) {
    throw new Error('CUSTODY_MPC_POC_NOT_PRODUCTION_ATTESTED');
  }
  const { threshold, totalPeers } = params;
  if (
    !Number.isInteger(threshold) ||
    !Number.isInteger(totalPeers) ||
    threshold < 2 ||
    totalPeers < threshold ||
    totalPeers > 7
  ) {
    throw new Error('CUSTODY_MPC_INVALID_THRESHOLD_PARAMETERS');
  }

  const peerIds = Array.from({ length: totalPeers }, (_, idx) => `mpc-poc-peer-${idx + 1}`);
  const channel = new AuthenticatedPeerChannel(peerIds);
  const dkgSessionId = `dkg-${randomUUID()}`;
  const dkgIntentDigest = createHash('sha256').update(dkgSessionId).digest('hex');

  // Round 1: Each peer samples an independent degree-(t-1) polynomial and commitments C_{i,k}.
  const polynomials: bigint[][] = [];
  const commitmentsPerPeer: Uint8Array[][] = [];
  for (let i = 0; i < totalPeers; i += 1) {
    const coeffs = Array.from({ length: threshold }, () => randomNonZeroScalar(Q));
    polynomials.push(coeffs);
    commitmentsPerPeer.push(coeffs.map((c) => scalarToPoint(c, true)));
  }

  // Encrypted sub-share exchange across X25519+AES-GCM channels.
  const deliveredEnvelopes: EncryptedPeerEnvelope[][] = Array.from(
    { length: totalPeers },
    () => [],
  );
  for (let senderIdx = 0; senderIdx < totalPeers; senderIdx += 1) {
    for (let recvIdx = 0; recvIdx < totalPeers; recvIdx += 1) {
      const xRecv = BigInt(recvIdx + 1);
      const subShare = evalPolynomial(polynomials[senderIdx], xRecv);
      const envelope = channel.seal({
        sessionId: dkgSessionId,
        intentDigest: dkgIntentDigest,
        phase: 'DKG',
        round: 1,
        fromPeerId: peerIds[senderIdx],
        toPeerId: peerIds[recvIdx],
        payload: { subShareHex: subShare.toString(16) },
      });
      deliveredEnvelopes[recvIdx].push(envelope);
    }
  }

  // Round 2: Each peer decrypts sub-shares, verifies Feldman commitments, and sums its share.
  const masterPubKeyBytes = addPoints(
    commitmentsPerPeer.map((commits) => commits[0]),
    true,
  );
  const masterPublicKeyHex = Buffer.from(masterPubKeyBytes).toString('hex');
  const masterUncompressedPublicKeyHex = Buffer.from(
    ecc.pointCompress(masterPubKeyBytes, false),
  ).toString('hex');

  const peers: ThresholdPeerNode[] = [];
  for (let recvIdx = 0; recvIdx < totalPeers; recvIdx += 1) {
    const recvPeerId = peerIds[recvIdx];
    const xRecv = BigInt(recvIdx + 1);
    let combinedShare = 0n;

    for (let senderIdx = 0; senderIdx < totalPeers; senderIdx += 1) {
      const envelope = deliveredEnvelopes[recvIdx][senderIdx];
      const opened = channel.open<{ subShareHex: string }>(envelope, recvPeerId);
      const subShare = BigInt('0x' + opened.subShareHex);
      const lhsPoint = scalarToPoint(subShare, true);
      const rhsPoint = evaluateFeldmanCommitmentPoint(commitmentsPerPeer[senderIdx], xRecv);
      if (!Buffer.from(lhsPoint).equals(Buffer.from(rhsPoint))) {
        throw new Error(`CUSTODY_MPC_VSS_CHECK_FAILED:${peerIds[senderIdx]}->${recvPeerId}`);
      }
      combinedShare = mod(combinedShare + subShare, Q);
    }

    const publicSharePointHex = Buffer.from(scalarToPoint(combinedShare, true)).toString('hex');
    peers.push({
      peerId: recvPeerId,
      peerIndex: recvIdx + 1,
      epoch: 1,
      privateShareScalar: combinedShare,
      publicSharePointHex,
      masterPublicKeyHex,
      paillierKeyPair: generatePaillierKeyPair(),
    });
  }

  return {
    clusterId: params.clusterId || `poc-cluster-${randomUUID().slice(0, 8)}`,
    threshold,
    totalPeers,
    epoch: 1,
    masterPublicKeyHex,
    masterUncompressedPublicKeyHex,
    derivedAddresses: deriveAddressesFromCompressedPubKey(masterPublicKeyHex),
    peers,
    revokedPeerIds: [],
    consumedSessionIds: [],
    channel,
  };
}

/**
 * Proactive zero-sum share resharing across a quorum or full peer set.
 * Preserves the joint secp256k1 master public key while invalidating prior-epoch shares.
 */
export function reshareThresholdSharesPoc(
  cluster: ThresholdClusterState,
): ThresholdClusterState {
  const sessionId = `reshare-${randomUUID()}`;
  const intentDigest = createHash('sha256').update(sessionId).digest('hex');
  const nextEpoch = cluster.epoch + 1;
  const { totalPeers, threshold, channel, peers } = cluster;

  // Each peer samples g_i(x) = 0 + b_{i,1} x + ... + b_{i,t-1} x^{t-1} (zero constant term!).
  const refreshPolys: bigint[][] = [];
  const refreshCommitments: Uint8Array[][] = [];
  for (let i = 0; i < totalPeers; i += 1) {
    const coeffs: bigint[] = [0n];
    for (let k = 1; k < threshold; k += 1) {
      coeffs.push(randomNonZeroScalar(Q));
    }
    refreshPolys.push(coeffs);
    // C_{i,0} is identity; commit starting from k=1.
    refreshCommitments.push(coeffs.slice(1).map((c) => scalarToPoint(c, true)));
  }

  const nextPeers: ThresholdPeerNode[] = peers.map((peer) => ({
    ...peer,
    epoch: nextEpoch,
  }));

  for (let recvIdx = 0; recvIdx < totalPeers; recvIdx += 1) {
    const recvPeer = nextPeers[recvIdx];
    const xRecv = BigInt(recvPeer.peerIndex);
    let deltaSum = 0n;

    for (let senderIdx = 0; senderIdx < totalPeers; senderIdx += 1) {
      const delta = evalPolynomial(refreshPolys[senderIdx], xRecv);
      const sealed = channel.seal({
        sessionId,
        intentDigest,
        phase: 'RESHARE',
        round: 1,
        fromPeerId: peers[senderIdx].peerId,
        toPeerId: recvPeer.peerId,
        payload: { deltaHex: delta.toString(16) },
      });
      const opened = channel.open<{ deltaHex: string }>(sealed, recvPeer.peerId);
      const parsedDelta = BigInt('0x' + opened.deltaHex);

      // Verify Feldman commitment for zero-constant polynomial: sum_{k>=1} x^k C_{i,k}.
      const lhs = scalarToPoint(parsedDelta, true);
      let rhs: Uint8Array | null = null;
      let xPow = mod(xRecv, Q);
      for (const cPoint of refreshCommitments[senderIdx]) {
        const term = ecc.pointMultiply(cPoint, bigIntToBytes32(xPow), true);
        if (!term) throw new Error('CUSTODY_MPC_RESHARE_POINT_FAILED');
        rhs = rhs ? ecc.pointAdd(rhs, term, true) : term;
        xPow = mod(xPow * xRecv, Q);
      }
      if (!rhs || !Buffer.from(lhs).equals(Buffer.from(rhs))) {
        throw new Error('CUSTODY_MPC_RESHARE_VSS_FAILED');
      }
      deltaSum = mod(deltaSum + parsedDelta, Q);
    }

    recvPeer.privateShareScalar = mod(recvPeer.privateShareScalar + deltaSum, Q);
    recvPeer.publicSharePointHex = Buffer.from(
      scalarToPoint(recvPeer.privateShareScalar, true),
    ).toString('hex');
  }

  return {
    ...cluster,
    epoch: nextEpoch,
    peers: nextPeers,
  };
}

function buildShareStorageAad(meta: {
  peerId: string;
  peerIndex: number;
  epoch: number;
  masterPublicKeyHex: string;
}): Buffer {
  return Buffer.from(
    JSON.stringify([
      'wayones-mpc-share-v1',
      meta.peerId,
      meta.peerIndex,
      meta.epoch,
      meta.masterPublicKeyHex.toLowerCase(),
    ]),
    'utf8',
  );
}

/**
 * Seals an individual peer share + Paillier private trapdoor with AES-256-GCM.
 * Never returns plaintext scalar or key material in unencrypted fields.
 */
export function sealPeerShareAtRest(
  peer: ThresholdPeerNode,
  wrappingKey32: Buffer,
): SealedPeerShareEnvelope {
  if (wrappingKey32.length !== 32) {
    throw new Error('CUSTODY_MPC_SHARE_WRAPPING_KEY_MUST_BE_32_BYTES');
  }
  const iv = randomBytes(12);
  const aad = buildShareStorageAad(peer);
  const payloadBuf = Buffer.from(
    JSON.stringify({
      privateShareHex: peer.privateShareScalar.toString(16),
      paillier: {
        nHex: peer.paillierKeyPair.publicKey.n.toString(16),
        n2Hex: peer.paillierKeyPair.publicKey.n2.toString(16),
        lambdaHex: peer.paillierKeyPair.lambda.toString(16),
        muHex: peer.paillierKeyPair.mu.toString(16),
      },
    }),
    'utf8',
  );
  const cipher = createCipheriv('aes-256-gcm', wrappingKey32, iv);
  cipher.setAAD(aad);
  const ciphertext = Buffer.concat([cipher.update(payloadBuf), cipher.final()]);
  payloadBuf.fill(0);
  const tag = cipher.getAuthTag();
  return {
    version: 'wayones-mpc-share-v1',
    peerId: peer.peerId,
    peerIndex: peer.peerIndex,
    epoch: peer.epoch,
    masterPublicKeyHex: peer.masterPublicKeyHex,
    publicSharePointHex: peer.publicSharePointHex,
    ivHex: iv.toString('hex'),
    tagHex: tag.toString('hex'),
    ciphertextHex: ciphertext.toString('hex'),
    sealedAtIso: new Date().toISOString(),
  };
}

export function openPeerShareFromStorage(
  sealed: SealedPeerShareEnvelope,
  wrappingKey32: Buffer,
): ThresholdPeerNode {
  if (wrappingKey32.length !== 32) {
    throw new Error('CUSTODY_MPC_SHARE_WRAPPING_KEY_MUST_BE_32_BYTES');
  }
  const aad = buildShareStorageAad(sealed);
  const decipher = createDecipheriv('aes-256-gcm', wrappingKey32, Buffer.from(sealed.ivHex, 'hex'));
  decipher.setAAD(aad);
  decipher.setAuthTag(Buffer.from(sealed.tagHex, 'hex'));
  let parsed: {
    privateShareHex: string;
    paillier: { nHex: string; n2Hex: string; lambdaHex: string; muHex: string };
  };
  try {
    const plaintext = Buffer.concat([
      decipher.update(Buffer.from(sealed.ciphertextHex, 'hex')),
      decipher.final(),
    ]);
    parsed = JSON.parse(plaintext.toString('utf8'));
    plaintext.fill(0);
  } catch {
    throw new Error('CUSTODY_MPC_SHARE_CORRUPTED');
  }

  const privateShareScalar = BigInt(`0x${parsed.privateShareHex}`);
  const computedPointHex = Buffer.from(scalarToPoint(privateShareScalar, true)).toString('hex');
  if (computedPointHex.toLowerCase() !== sealed.publicSharePointHex.toLowerCase()) {
    throw new Error('CUSTODY_MPC_SHARE_CORRUPTED');
  }

  return {
    peerId: sealed.peerId,
    peerIndex: sealed.peerIndex,
    epoch: sealed.epoch,
    privateShareScalar,
    publicSharePointHex: sealed.publicSharePointHex,
    masterPublicKeyHex: sealed.masterPublicKeyHex,
    paillierKeyPair: {
      publicKey: {
        n: BigInt(`0x${parsed.paillier.nHex}`),
        n2: BigInt(`0x${parsed.paillier.n2Hex}`),
      },
      lambda: BigInt(`0x${parsed.paillier.lambdaHex}`),
      mu: BigInt(`0x${parsed.paillier.muHex}`),
    },
  };
}

export function zeroizePeerShare(peer: ThresholdPeerNode): void {
  peer.privateShareScalar = 0n;
  peer.paillierKeyPair.lambda = 0n;
  peer.paillierKeyPair.mu = 0n;
}

/**
 * Dynamic quorum resharing with participant revocation & replacement peer enrollment.
 * Surviving quorum of >= threshold peers converts shares to additive shares, samples fresh
 * threshold polynomials g_s(0) = w_s, verifies Feldman commitments, and distributes new
 * epoch shares across surviving peers + replacementPeerId without any trusted dealer.
 */
export function replaceAndReshareParticipantPoc(params: {
  cluster: ThresholdClusterState;
  survivingPeerIds: string[];
  revokedPeerId: string;
  replacementPeerId: string;
}): ThresholdClusterState {
  const { cluster, survivingPeerIds, revokedPeerId, replacementPeerId } = params;
  if (cluster.channel.isPeerRevoked(revokedPeerId)) {
    throw new Error(`CUSTODY_MPC_PEER_ALREADY_REVOKED:${revokedPeerId}`);
  }
  const uniqueSurvivingIds = [...new Set(survivingPeerIds)].filter((id) => id !== revokedPeerId);
  if (uniqueSurvivingIds.length < cluster.threshold) {
    throw new Error('CUSTODY_MPC_RESHARE_INSUFFICIENT_QUORUM');
  }
  const revokedPeer = cluster.peers.find((p) => p.peerId === revokedPeerId);
  if (!revokedPeer) {
    throw new Error(`CUSTODY_MPC_REVOKED_PEER_NOT_FOUND:${revokedPeerId}`);
  }

  const senders = uniqueSurvivingIds.map((id) => {
    const peer = cluster.peers.find((p) => p.peerId === id);
    if (!peer || peer.epoch !== cluster.epoch) {
      throw new Error(`CUSTODY_MPC_RESHARE_INVALID_SENDER:${id}`);
    }
    return peer;
  });

  // Zeroize revoked peer share and permanently revoke its transport credentials.
  zeroizePeerShare(revokedPeer);
  cluster.channel.revokePeer(revokedPeerId);
  cluster.channel.registerPeer(replacementPeerId);

  const nextEpoch = cluster.epoch + 1;
  const sessionId = `replace-reshare-${randomUUID()}`;
  const intentDigest = createHash('sha256').update(sessionId).digest('hex');

  const senderIndices = senders.map((s) => s.peerIndex);
  const newMemberSpecs: Array<{
    peerId: string;
    peerIndex: number;
    paillierKeyPair: PaillierKeyPair;
  }> = [
    ...senders.map((s) => ({
      peerId: s.peerId,
      peerIndex: s.peerIndex,
      paillierKeyPair: s.paillierKeyPair,
    })),
    {
      peerId: replacementPeerId,
      peerIndex: revokedPeer.peerIndex,
      paillierKeyPair: generatePaillierKeyPair(),
    },
  ];
  for (const existing of cluster.peers) {
    if (
      existing.peerId !== revokedPeerId &&
      !newMemberSpecs.some((m) => m.peerId === existing.peerId)
    ) {
      newMemberSpecs.push({
        peerId: existing.peerId,
        peerIndex: existing.peerIndex,
        paillierKeyPair: existing.paillierKeyPair,
      });
    }
  }

  const polynomials = new Map<string, bigint[]>();
  const commitments = new Map<string, Uint8Array[]>();
  for (const sender of senders) {
    const lambda = lagrangeCoefficientAtZero(sender.peerIndex, senderIndices);
    const w = mod(lambda * sender.privateShareScalar, Q);
    const coeffs: bigint[] = [w];
    for (let k = 1; k < cluster.threshold; k += 1) {
      coeffs.push(randomNonZeroScalar(Q));
    }
    polynomials.set(sender.peerId, coeffs);
    commitments.set(sender.peerId, coeffs.map((c) => scalarToPoint(c, true)));
  }

  const newPeers: ThresholdPeerNode[] = [];
  for (const member of newMemberSpecs) {
    const xRecv = BigInt(member.peerIndex);
    let combinedNewShare = 0n;

    for (const sender of senders) {
      const coeffs = polynomials.get(sender.peerId)!;
      const subShare = evalPolynomial(coeffs, xRecv);
      const sealed = cluster.channel.seal({
        sessionId,
        intentDigest,
        phase: 'RESHARE',
        round: 1,
        fromPeerId: sender.peerId,
        toPeerId: member.peerId,
        payload: { subShareHex: subShare.toString(16) },
      });
      const opened = cluster.channel.open<{ subShareHex: string }>(sealed, member.peerId);
      const parsed = BigInt(`0x${opened.subShareHex}`);
      const lhsPoint = scalarToPoint(parsed, true);
      const rhsPoint = evaluateFeldmanCommitmentPoint(commitments.get(sender.peerId)!, xRecv);
      if (!Buffer.from(lhsPoint).equals(Buffer.from(rhsPoint))) {
        throw new Error(`CUSTODY_MPC_REPLACE_RESHARE_VSS_FAILED:${sender.peerId}->${member.peerId}`);
      }
      const expectedZeroCommit = ecc.pointMultiply(
        Buffer.from(sender.publicSharePointHex, 'hex'),
        bigIntToBytes32(lagrangeCoefficientAtZero(sender.peerIndex, senderIndices)),
        true,
      );
      if (
        !expectedZeroCommit ||
        !Buffer.from(commitments.get(sender.peerId)![0]).equals(Buffer.from(expectedZeroCommit))
      ) {
        throw new Error('CUSTODY_MPC_REPLACE_RESHARE_BASE_COMMIT_MISMATCH');
      }
      combinedNewShare = mod(combinedNewShare + parsed, Q);
    }

    newPeers.push({
      peerId: member.peerId,
      peerIndex: member.peerIndex,
      epoch: nextEpoch,
      privateShareScalar: combinedNewShare,
      publicSharePointHex: Buffer.from(scalarToPoint(combinedNewShare, true)).toString('hex'),
      masterPublicKeyHex: cluster.masterPublicKeyHex,
      paillierKeyPair: member.paillierKeyPair,
    });
  }

  return {
    ...cluster,
    epoch: nextEpoch,
    totalPeers: newPeers.length,
    peers: newPeers,
    revokedPeerIds: [...(cluster.revokedPeerIds || []), revokedPeerId],
  };
}

function lagrangeCoefficientAtZero(peerIndex: number, allIndices: number[]): bigint {
  const xi = BigInt(peerIndex);
  let num = 1n;
  let den = 1n;
  for (const other of allIndices) {
    if (other === peerIndex) continue;
    const xj = BigInt(other);
    num = mod(num * xj, Q);
    den = mod(den * (xj - xi), Q);
  }
  return mod(num * modInv(den, Q), Q);
}

function runPairwiseMta(params: {
  sessionId: string;
  intentDigest: string;
  alice: ThresholdPeerNode;
  bob: ThresholdPeerNode;
  aliceFactor: bigint;
  bobFactor: bigint;
  channel: AuthenticatedPeerChannel;
  round: number;
}): { alpha: bigint; beta: bigint } {
  const { sessionId, intentDigest, alice, bob, aliceFactor, bobFactor, channel, round } = params;
  const pub = alice.paillierKeyPair.publicKey;
  const cA = paillierEncrypt(pub, aliceFactor);

  const sealedRequest = channel.seal({
    sessionId,
    intentDigest,
    phase: 'MTA',
    round,
    fromPeerId: alice.peerId,
    toPeerId: bob.peerId,
    payload: { cAHex: cA.toString(16) },
  });

  const openedReq = channel.open<{ cAHex: string }>(sealedRequest, bob.peerId);
  const cAReceived = BigInt('0x' + openedReq.cAHex);
  // Mask in [0, 2^768): ensures bobFactor * q + betaPrime < n (approx 2^2048) with zero modulo wrap.
  const betaPrime = randomMaskBits(768);
  const cScaled = modPow(cAReceived, mod(bobFactor, Q), pub.n2);
  const cMasked = paillierEncrypt(pub, betaPrime);
  const cB = mod(cScaled * cMasked, pub.n2);
  const beta = mod(-betaPrime, Q);

  const sealedResp = channel.seal({
    sessionId,
    intentDigest,
    phase: 'MTA',
    round: round + 1,
    fromPeerId: bob.peerId,
    toPeerId: alice.peerId,
    payload: { cBHex: cB.toString(16) },
  });
  const openedResp = channel.open<{ cBHex: string }>(sealedResp, alice.peerId);
  const plaintext = paillierDecrypt(alice.paillierKeyPair, BigInt('0x' + openedResp.cBHex));
  const alpha = mod(plaintext, Q);

  return { alpha, beta };
}

export interface ThresholdEcdsaSignatureResult {
  rHex: string;
  sHex: string;
  compact64Hex: string;
  recoveryId: 0 | 1 | 2 | 3;
  signers: string[];
  epoch: number;
  sessionId: string;
}

/**
 * Produces a standard secp256k1 ECDSA signature using t-of-n threshold Paillier MtA
 * without reconstructing the joint private key or ephemeral nonce anywhere in memory.
 */
export function signDigestThresholdEcdsaPoc(params: {
  cluster: ThresholdClusterState;
  digest32: Uint8Array;
  participatingPeerIds: string[];
  sessionId?: string;
  intentDigest?: string;
  faultInjection?: {
    tamperPeerChannel?: boolean;
    timeoutPeerId?: string;
    abortRound?: number;
    maliciousGammaPeerId?: string;
  };
}): ThresholdEcdsaSignatureResult {
  const { cluster, digest32, participatingPeerIds, faultInjection } = params;
  if (digest32.length !== 32) {
    throw new Error('CUSTODY_MPC_DIGEST_MUST_BE_32_BYTES');
  }

  const sessionId = params.sessionId || `sign-${randomUUID()}`;
  const consumedSessions = cluster.consumedSessionIds ?? [];
  if (consumedSessions.includes(sessionId)) {
    throw new Error(`CUSTODY_MPC_SESSION_REPLAY_DETECTED:${sessionId}`);
  }

  if (faultInjection?.timeoutPeerId && participatingPeerIds.includes(faultInjection.timeoutPeerId)) {
    throw new Error(`CUSTODY_MPC_SIGNING_TIMEOUT:${faultInjection.timeoutPeerId}`);
  }

  const uniqueIds = [...new Set(participatingPeerIds)];
  const participants = uniqueIds.map((id) => {
    if (cluster.channel.isPeerRevoked(id) || cluster.revokedPeerIds?.includes(id)) {
      throw new Error(`CUSTODY_MPC_PEER_REVOKED:${id}`);
    }
    const found = cluster.peers.find((p) => p.peerId === id);
    if (!found) {
      throw new Error(`CUSTODY_MPC_PEER_OFFLINE_OR_UNKNOWN:${id}`);
    }
    return found;
  });

  if (participants.length < cluster.threshold) {
    throw new Error(
      `CUSTODY_MPC_QUORUM_UNAVAILABLE: need ${cluster.threshold}, got ${participants.length}`,
    );
  }

  const epochs = new Set(participants.map((p) => p.epoch));
  if (epochs.size !== 1 || !epochs.has(cluster.epoch)) {
    throw new Error('CUSTODY_MPC_SHARE_EPOCH_MISMATCH');
  }

  if (faultInjection?.abortRound === 1) {
    throw new Error('CUSTODY_MPC_PROTOCOL_ABORTED:ROUND_1');
  }

  const intentDigest =
    params.intentDigest || createHash('sha256').update(digest32).digest('hex');
  const participantIndices = participants.map((p) => p.peerIndex);

  // Step 1: Convert Shamir shares to additive shares w_i = lambda_i * x_i mod Q; sample k_i, gamma_i.
  const kShares = new Map<string, bigint>();
  const gammaShares = new Map<string, bigint>();
  const wShares = new Map<string, bigint>();
  const gammaCommitments = new Map<string, string>();
  const gammaPoints = new Map<string, Uint8Array>();

  for (const peer of participants) {
    const lambda = lagrangeCoefficientAtZero(peer.peerIndex, participantIndices);
    wShares.set(peer.peerId, mod(lambda * peer.privateShareScalar, Q));
    const ki = randomNonZeroScalar(Q);
    const gi = randomNonZeroScalar(Q);
    kShares.set(peer.peerId, ki);
    gammaShares.set(peer.peerId, gi);
    const Gi = scalarToPoint(gi, true);
    gammaPoints.set(peer.peerId, Gi);
    gammaCommitments.set(
      peer.peerId,
      createHash('sha256')
        .update(`${sessionId}:${peer.peerId}:${Buffer.from(Gi).toString('hex')}`)
        .digest('hex'),
    );
  }

  // Step 2: Pairwise Paillier MtA for delta = k * gamma and sigma = k * w.
  const deltaShares = new Map<string, bigint>();
  const sigmaShares = new Map<string, bigint>();
  for (const peer of participants) {
    const ki = kShares.get(peer.peerId)!;
    const gi = gammaShares.get(peer.peerId)!;
    const wi = wShares.get(peer.peerId)!;
    deltaShares.set(peer.peerId, mod(ki * gi, Q));
    sigmaShares.set(peer.peerId, mod(ki * wi, Q));
  }

  let mtaRound = 1;
  for (let i = 0; i < participants.length; i += 1) {
    for (let j = i + 1; j < participants.length; j += 1) {
      const pI = participants[i];
      const pJ = participants[j];

      // k_i * gamma_j and k_j * gamma_i -> delta shares
      const mtaIJ_gamma = runPairwiseMta({
        sessionId,
        intentDigest,
        alice: pI,
        bob: pJ,
        aliceFactor: kShares.get(pI.peerId)!,
        bobFactor: gammaShares.get(pJ.peerId)!,
        channel: cluster.channel,
        round: mtaRound,
      });
      mtaRound += 2;
      const mtaJI_gamma = runPairwiseMta({
        sessionId,
        intentDigest,
        alice: pJ,
        bob: pI,
        aliceFactor: kShares.get(pJ.peerId)!,
        bobFactor: gammaShares.get(pI.peerId)!,
        channel: cluster.channel,
        round: mtaRound,
      });
      mtaRound += 2;

      deltaShares.set(
        pI.peerId,
        mod(deltaShares.get(pI.peerId)! + mtaIJ_gamma.alpha + mtaJI_gamma.beta, Q),
      );
      deltaShares.set(
        pJ.peerId,
        mod(deltaShares.get(pJ.peerId)! + mtaIJ_gamma.beta + mtaJI_gamma.alpha, Q),
      );

      // k_i * w_j and k_j * w_i -> sigma shares
      const mtaIJ_w = runPairwiseMta({
        sessionId,
        intentDigest,
        alice: pI,
        bob: pJ,
        aliceFactor: kShares.get(pI.peerId)!,
        bobFactor: wShares.get(pJ.peerId)!,
        channel: cluster.channel,
        round: mtaRound,
      });
      mtaRound += 2;
      const mtaJI_w = runPairwiseMta({
        sessionId,
        intentDigest,
        alice: pJ,
        bob: pI,
        aliceFactor: kShares.get(pJ.peerId)!,
        bobFactor: wShares.get(pI.peerId)!,
        channel: cluster.channel,
        round: mtaRound,
      });
      mtaRound += 2;

      sigmaShares.set(
        pI.peerId,
        mod(sigmaShares.get(pI.peerId)! + mtaIJ_w.alpha + mtaJI_w.beta, Q),
      );
      sigmaShares.set(
        pJ.peerId,
        mod(sigmaShares.get(pJ.peerId)! + mtaIJ_w.beta + mtaJI_w.alpha, Q),
      );
    }
  }

  // Optional negative fault-injection test against encrypted peer transport.
  if (faultInjection?.tamperPeerChannel && participants.length >= 2) {
    const sealed = cluster.channel.seal({
      sessionId,
      intentDigest,
      phase: 'SIGN',
      round: 99,
      fromPeerId: participants[0].peerId,
      toPeerId: participants[1].peerId,
      payload: { gammaHex: Buffer.from(gammaPoints.get(participants[0].peerId)!).toString('hex') },
    });
    const flipped =
      (sealed.ciphertextHex.slice(0, 2) === 'ff' ? '00' : 'ff') + sealed.ciphertextHex.slice(2);
    cluster.channel.open({ ...sealed, ciphertextHex: flipped }, participants[1].peerId);
  }

  if (faultInjection?.maliciousGammaPeerId && gammaPoints.has(faultInjection.maliciousGammaPeerId)) {
    gammaPoints.set(
      faultInjection.maliciousGammaPeerId,
      scalarToPoint(randomNonZeroScalar(Q), true),
    );
  }

  if (faultInjection?.abortRound === 2) {
    throw new Error('CUSTODY_MPC_PROTOCOL_ABORTED:ROUND_2');
  }

  // Step 3: Reveal Gamma_i and delta_i, verify commitments, compute R = delta^-1 * sum(Gamma_i) = k^-1 * G.
  let delta = 0n;
  const verifiedGammaPoints: Uint8Array[] = [];
  for (const peer of participants) {
    const Gi = gammaPoints.get(peer.peerId)!;
    const expectedCommit = createHash('sha256')
      .update(`${sessionId}:${peer.peerId}:${Buffer.from(Gi).toString('hex')}`)
      .digest('hex');
    if (expectedCommit !== gammaCommitments.get(peer.peerId)) {
      throw new Error(`CUSTODY_MPC_GAMMA_COMMITMENT_MISMATCH:${peer.peerId}`);
    }
    verifiedGammaPoints.push(Gi);
    delta = mod(delta + deltaShares.get(peer.peerId)!, Q);
  }
  if (delta === 0n) {
    throw new Error('CUSTODY_MPC_DEGENERATE_DELTA');
  }

  const gammaSumPoint = addPoints(verifiedGammaPoints, true);
  const deltaInv = modInv(delta, Q);
  const rPointUncompressed = ecc.pointMultiply(
    gammaSumPoint,
    bigIntToBytes32(deltaInv),
    false,
  );
  if (!rPointUncompressed || rPointUncompressed.length !== 65) {
    throw new Error('CUSTODY_MPC_R_POINT_FAILED');
  }
  const rX = BigInt('0x' + Buffer.from(rPointUncompressed.slice(1, 33)).toString('hex'));
  const r = mod(rX, Q);
  if (r === 0n) {
    throw new Error('CUSTODY_MPC_ZERO_R');
  }

  // Step 4: Each peer computes partial signature s_i = k_i * z + r * sigma_i mod Q.
  const z = mod(bytes32ToBigInt(digest32), Q);
  let s = 0n;
  for (const peer of participants) {
    const si = mod(kShares.get(peer.peerId)! * z + r * sigmaShares.get(peer.peerId)!, Q);
    s = mod(s + si, Q);
  }
  if (s === 0n) {
    throw new Error('CUSTODY_MPC_ZERO_S');
  }

  // Step 5: Enforce BIP-62 / EIP-2 canonical low-S and verify against joint public key.
  if (s > SECP256K1_HALF_ORDER) {
    s = Q - s;
  }

  const rHex = r.toString(16).padStart(64, '0');
  const sHex = s.toString(16).padStart(64, '0');
  if (!isCanonicalLowSEcdsa(rHex, sHex)) {
    throw new Error('CUSTODY_MPC_NON_CANONICAL_LOW_S');
  }

  const compact64Hex = rHex + sHex;
  const sigBytes = Uint8Array.from(Buffer.from(compact64Hex, 'hex'));
  const masterPubBytes = Uint8Array.from(Buffer.from(cluster.masterPublicKeyHex, 'hex'));
  if (!ecc.verify(digest32, masterPubBytes, sigBytes, true)) {
    throw new Error('CUSTODY_MPC_SIGNATURE_SELF_VERIFICATION_FAILED');
  }

  let recoveryId: 0 | 1 | 2 | 3 | null = null;
  for (const candidateRec of [0, 1, 2, 3] as const) {
    const recovered = ecc.recover(digest32, sigBytes, candidateRec, true);
    if (recovered && Buffer.from(recovered).equals(Buffer.from(masterPubBytes))) {
      recoveryId = candidateRec;
      break;
    }
  }
  if (recoveryId === null) {
    throw new Error('CUSTODY_MPC_RECOVERY_ID_NOT_FOUND');
  }

  // Zeroize ephemeral signing scalars and record consumed session ID to prevent replay.
  kShares.forEach((_v, k) => kShares.set(k, 0n));
  gammaShares.forEach((_v, k) => gammaShares.set(k, 0n));
  deltaShares.forEach((_v, k) => deltaShares.set(k, 0n));
  sigmaShares.forEach((_v, k) => sigmaShares.set(k, 0n));
  wShares.forEach((_v, k) => wShares.set(k, 0n));
  cluster.consumedSessionIds = [...consumedSessions, sessionId];

  return {
    rHex,
    sHex,
    compact64Hex,
    recoveryId,
    signers: participants.map((p) => p.peerId),
    epoch: cluster.epoch,
    sessionId,
  };
}

/**
 * Isolated non-production NonExportableSignerProvider backed by Local Threshold MPC PoC.
 * Strictly blocked in NODE_ENV === 'production' and when nonExportableSigner is released.
 */
export class LocalThresholdMpcPocSignerAdapter implements NonExportableSignerProvider {
  readonly providerName = 'LOCAL_THRESHOLD_MPC_POC_NON_PRODUCTION';
  private readonly consumedOperations = new Map<string, string>();
  private onlinePeerIds: string[];

  constructor(
    private cluster: ThresholdClusterState,
    private readonly env: Readonly<Record<string, string | undefined>> = process.env,
    onlinePeerIds?: string[],
  ) {
    if (env.NODE_ENV === 'production') {
      throw new Error('CUSTODY_MPC_POC_FORBIDDEN_IN_PRODUCTION');
    }
    if (PRODUCTION_FUNDS_CAPABILITIES.nonExportableSigner) {
      throw new Error('CUSTODY_MPC_POC_NOT_PRODUCTION_ATTESTED');
    }
    this.onlinePeerIds = onlinePeerIds ?? cluster.peers.map((p) => p.peerId);
  }

  setOnlinePeers(peerIds: string[]): void {
    this.onlinePeerIds = [...peerIds];
  }

  setCluster(nextCluster: ThresholdClusterState): void {
    this.cluster = nextCluster;
  }

  async signCanonicalIntent(
    intent: SigningIntentContract,
    expectedIntentDigest: string,
    executionContext?: SignerExecutionContext,
  ): Promise<SignedTransactionEnvelope> {
    if (this.env.NODE_ENV === 'production' || process.env.NODE_ENV === 'production') {
      throw new Error('CUSTODY_MPC_POC_FORBIDDEN_IN_PRODUCTION');
    }
    if (PRODUCTION_FUNDS_CAPABILITIES.nonExportableSigner) {
      throw new Error('CUSTODY_MPC_POC_NOT_PRODUCTION_ATTESTED');
    }

    const policy = verifySigningIntentPolicy(intent, expectedIntentDigest);
    if (!policy.valid || !policy.intentDigest) {
      throw new Error(`CUSTODY_MPC_POLICY_REJECTED:${policy.reason || 'UNKNOWN'}`);
    }

    const expectedPub = intent.policyContext?.expectedSignerPublicKeyHex?.trim().toLowerCase();
    if (expectedPub && expectedPub !== this.cluster.masterPublicKeyHex.toLowerCase()) {
      throw new Error('CUSTODY_MPC_SIGNER_PUBKEY_MISMATCH');
    }

    const replayKey = `${intent.operationId}:${policy.intentDigest}`;
    if (this.consumedOperations.has(replayKey)) {
      throw new Error('CUSTODY_MPC_REPLAY_DETECTED');
    }

    const activePeers = this.onlinePeerIds.slice(0, this.cluster.threshold);
    if (activePeers.length < this.cluster.threshold) {
      throw new Error(
        `CUSTODY_MPC_QUORUM_UNAVAILABLE: need ${this.cluster.threshold}, got ${activePeers.length}`,
      );
    }
    if (executionContext && executionContext.thresholdRequired !== this.cluster.threshold) {
      throw new Error('CUSTODY_MPC_EXECUTION_THRESHOLD_MISMATCH');
    }
    const participatingPeers = activePeers.map((peerId) => {
      const peer = this.cluster.peers.find((candidate) => candidate.peerId === peerId);
      if (!peer) throw new Error('CUSTODY_MPC_PARTICIPATING_PEER_UNKNOWN');
      return peer.peerIndex;
    });
    if (
      participatingPeers.length < this.cluster.threshold ||
      participatingPeers.some((peer) => !Number.isSafeInteger(peer) || peer <= 0) ||
      new Set(participatingPeers).size !== participatingPeers.length
    ) {
      throw new Error('CUSTODY_MPC_PARTICIPATING_PEER_SET_INVALID');
    }

    this.consumedOperations.set(replayKey, new Date().toISOString());
    const sessionId = executionContext?.signingSessionId || `mpc-intent-${randomUUID()}`;

    if (intent.networkCode === 'ERC20' || intent.networkCode === 'BEP20') {
      const txData = intent.policyContext?.calldataHex
        ? intent.policyContext.calldataHex.startsWith('0x')
          ? intent.policyContext.calldataHex
          : `0x${intent.policyContext.calldataHex}`
        : '0x';
      const toAddress =
        intent.tokenContract !== null ? intent.tokenContract : intent.destinationAddress;
      const value = intent.tokenContract !== null ? 0n : BigInt(intent.amountBaseUnits);
      const gasParams = intent.policyContext?.gasParameters;
      const gasLimit = gasParams
        ? BigInt(gasParams.gasLimit)
        : intent.tokenContract !== null
          ? 65_000n
          : 21_000n;
      const maxFeePerGas = gasParams?.maxFeePerGas
        ? BigInt(gasParams.maxFeePerGas)
        : gasParams?.gasPrice
          ? BigInt(gasParams.gasPrice)
          : BigInt(intent.maxFeeBaseUnits) / gasLimit;
      const maxPriorityFeePerGas = gasParams?.maxPriorityFeePerGas
        ? BigInt(gasParams.maxPriorityFeePerGas)
        : 1_000_000_000n < maxFeePerGas
          ? 1_000_000_000n
          : maxFeePerGas;
      const unsignedTx = ethers.Transaction.from({
        type: gasParams?.type ?? 2,
        chainId: intent.chainId,
        nonce: intent.txNonce ?? 0,
        gasLimit,
        ...(gasParams?.type === 0
          ? { gasPrice: maxFeePerGas }
          : { maxPriorityFeePerGas, maxFeePerGas }),
        to: toAddress,
        value,
        data: txData,
      });
      const digest32 = Uint8Array.from(Buffer.from(unsignedTx.unsignedHash.slice(2), 'hex'));
      const sig = signDigestThresholdEcdsaPoc({
        cluster: this.cluster,
        digest32,
        participatingPeerIds: activePeers,
        sessionId,
        intentDigest: policy.intentDigest,
      });
      unsignedTx.signature = {
        r: `0x${sig.rHex}`,
        s: `0x${sig.sHex}`,
        yParity: sig.recoveryId === 1 ? 1 : 0,
      };
      const rawSignedTxHex = unsignedTx.serialized;
      const txHash = ethers.keccak256(rawSignedTxHex);
      const envelope: SignedTransactionEnvelope = {
        signerProvider: this.providerName,
        keyId: executionContext?.keyId || this.cluster.clusterId,
        intentDigest: policy.intentDigest,
        rawSignedTxHex,
        txHash,
        signingSessionId: sessionId,
        participatingPeers,
        attestedAtIso: new Date().toISOString(),
      };
      const verified = verifyReconstructedSignedEnvelope(intent, envelope);
      if (!verified.valid) {
        throw new Error(`CUSTODY_MPC_ENVELOPE_REJECTED:${verified.reason}`);
      }
      return envelope;
    }

    if (intent.networkCode === 'TRC20') {
      const rawHex = (intent.policyContext?.tronRawDataHex || '').replace(/^0x/i, '');
      const rawBytes = Buffer.from(rawHex, 'hex');
      const digest32 = createHash('sha256').update(rawBytes).digest();
      const sig = signDigestThresholdEcdsaPoc({
        cluster: this.cluster,
        digest32,
        participatingPeerIds: activePeers,
        sessionId: `${sessionId}-tron`,
        intentDigest: policy.intentDigest,
      });
      const vByte = (sig.recoveryId === 1 ? 28 : 27).toString(16).padStart(2, '0');
      const primarySigHex = `${sig.rHex}${sig.sHex}${vByte}`;
      const envelope: SignedTransactionEnvelope = {
        signerProvider: this.providerName,
        keyId: executionContext?.keyId || this.cluster.clusterId,
        intentDigest: policy.intentDigest,
        rawSignedTxHex: primarySigHex,
        txHash: digest32.toString('hex'),
        signingSessionId: sessionId,
        participatingPeers,
        tronSignaturesHex: [primarySigHex],
        tronPermissionId: intent.policyContext?.tronMetadata?.permissionId,
        attestedAtIso: new Date().toISOString(),
      };
      const verified = verifyReconstructedSignedEnvelope(intent, envelope);
      if (!verified.valid) {
        throw new Error(`CUSTODY_MPC_ENVELOPE_REJECTED:${verified.reason}`);
      }
      return envelope;
    }

    if (intent.networkCode === 'BTC') {
      const psbtBase64 = intent.policyContext?.psbtBase64;
      if (psbtBase64) {
        const psbtCheck = validateBip174PsbtAgainstIntent(intent);
        if (!psbtCheck.valid) {
          throw new Error(`CUSTODY_MPC_PSBT_REJECTED:${psbtCheck.reason}`);
        }
        const psbt = bitcoin.Psbt.fromBase64(psbtBase64, { network: bitcoin.networks.bitcoin });
        const pubkeyBuf = Buffer.from(this.cluster.masterPublicKeyHex, 'hex');
        const signerWrapper: bitcoin.Signer = {
          publicKey: pubkeyBuf,
          sign: (hash: Buffer): Buffer => {
            const sig = signDigestThresholdEcdsaPoc({
              cluster: this.cluster,
              digest32: Uint8Array.from(hash),
              participatingPeerIds: activePeers,
              sessionId: `${sessionId}-psbt-${randomUUID().slice(0, 8)}`,
              intentDigest: policy.intentDigest,
            });
            return Buffer.from(sig.compact64Hex, 'hex');
          },
        };
        for (let idx = 0; idx < psbt.inputCount; idx += 1) {
          psbt.signInput(idx, signerWrapper, [bitcoin.Transaction.SIGHASH_ALL]);
        }
        psbt.finalizeAllInputs();
        const extractedTx = psbt.extractTransaction();
        const envelope: SignedTransactionEnvelope = {
          signerProvider: this.providerName,
          keyId: executionContext?.keyId || this.cluster.clusterId,
          intentDigest: policy.intentDigest,
          rawSignedTxHex: extractedTx.toHex(),
          txHash: extractedTx.getId(),
          signingSessionId: sessionId,
          participatingPeers,
          signedPsbtBase64: psbt.toBase64(),
          attestedAtIso: new Date().toISOString(),
        };
        const verified = verifyReconstructedSignedEnvelope(intent, envelope);
        if (!verified.valid) {
          throw new Error(`CUSTODY_MPC_ENVELOPE_REJECTED:${verified.reason}`);
        }
        return envelope;
      }

      const tx = new bitcoin.Transaction();
      tx.version = 2;
      const inputs = intent.policyContext?.utxoInputs || [];
      const outputs = intent.policyContext?.utxoOutputs || [];
      for (const inp of inputs) {
        tx.addInput(Buffer.from(inp.txid, 'hex').reverse(), inp.vout);
      }
      for (const out of outputs) {
        const valueNum = Number(out.valueSat);
        if (!Number.isSafeInteger(valueNum) || valueNum <= 0) {
          throw new Error('CUSTODY_MPC_BTC_INVALID_OUTPUT_SATOSHI');
        }
        tx.addOutput(
          bitcoin.address.toOutputScript(out.address, bitcoin.networks.bitcoin),
          valueNum,
        );
      }
      // Per BIP-143, P2WPKH witness scriptCode equals the standard P2PKH 25-byte script.
      const p2wpkhScript = bitcoin.payments.p2pkh({
        pubkey: Buffer.from(this.cluster.masterPublicKeyHex, 'hex'),
        network: bitcoin.networks.bitcoin,
      }).output!;
      for (let idx = 0; idx < inputs.length; idx += 1) {
        const inputVal = Number(inputs[idx].valueSat);
        if (!Number.isSafeInteger(inputVal) || inputVal <= 0) {
          throw new Error('CUSTODY_MPC_BTC_INVALID_INPUT_SATOSHI');
        }
        const sighash = tx.hashForWitnessV0(
          idx,
          p2wpkhScript,
          inputVal,
          bitcoin.Transaction.SIGHASH_ALL,
        );
        const sig = signDigestThresholdEcdsaPoc({
          cluster: this.cluster,
          digest32: sighash,
          participatingPeerIds: activePeers,
          sessionId: `${sessionId}-in-${idx}`,
          intentDigest: policy.intentDigest,
        });
        const scriptSig = bitcoin.script.signature.encode(
          Buffer.from(sig.compact64Hex, 'hex'),
          bitcoin.Transaction.SIGHASH_ALL,
        );
        tx.setWitness(idx, [scriptSig, Buffer.from(this.cluster.masterPublicKeyHex, 'hex')]);
      }
      const rawSignedTxHex = tx.toHex();
      const envelope: SignedTransactionEnvelope = {
        signerProvider: this.providerName,
        keyId: executionContext?.keyId || this.cluster.clusterId,
        intentDigest: policy.intentDigest,
        rawSignedTxHex,
        txHash: tx.getId(),
        signingSessionId: sessionId,
        participatingPeers,
        attestedAtIso: new Date().toISOString(),
      };
      const verified = verifyReconstructedSignedEnvelope(intent, envelope);
      if (!verified.valid) {
        throw new Error(`CUSTODY_MPC_ENVELOPE_REJECTED:${verified.reason}`);
      }
      return envelope;
    }

    throw new Error(`CUSTODY_MPC_UNSUPPORTED_NETWORK:${intent.networkCode}`);
  }
}
