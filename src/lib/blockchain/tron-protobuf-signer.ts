import { createHash } from 'node:crypto';
import * as bitcoin from 'bitcoinjs-lib';
import { ECPairFactory } from 'ecpair';
import { ethers } from 'ethers';
import * as ecc from 'tiny-secp256k1';
import { TronWeb } from 'tronweb';
import {
  isCanonicalLowSEcdsa,
  LITECOIN_MAINNET_PARAMS,
  SECP256K1_HALF_ORDER,
  SECP256K1_ORDER,
} from '@/lib/custody/non-exportable-signer';
import { verifyTronSignedWithdrawalPayload } from '@/lib/blockchain/verify-tron-withdrawal';

bitcoin.initEccLib(ecc);
const ECPair = ECPairFactory(ecc);

export interface DigestSignatureParts {
  rHex: string;
  sHex: string;
  recoveryId: 0 | 1;
}

export interface Secp256k1DigestSigner {
  readonly signerId: string;
  readonly expectedAddress: string;
  readonly publicKeyCompressedHex: string;
  signDigest(digest32: Uint8Array): Promise<DigestSignatureParts>;
}

/**
 * Pure secp256k1 public-key -> TRON Base58Check address derivation using keccak256
 * without relying on opaque SDK defaults.
 */
export function tronAddressFromPublicKey(publicKeyHex: string): string {
  const cleanHex = publicKeyHex.replace(/^0x/i, '').toLowerCase();
  const compressedOrUncompressed = Buffer.from(cleanHex, 'hex');
  const uncompressed = Buffer.from(ecc.pointCompress(compressedOrUncompressed, false));
  if (uncompressed.length !== 65 || uncompressed[0] !== 0x04) {
    throw new Error('INVALID_SECP256K1_PUBLIC_KEY');
  }
  const evmAddressHex = ethers.keccak256(uncompressed.subarray(1)).slice(-40).toLowerCase();
  return TronWeb.address.fromHex(`41${evmAddressHex}`);
}

/**
 * Recovers the signer's TRON Base58Check address from a 32-byte SHA-256 protobuf
 * digest and a canonical 65-byte `r || s || v` signature, rejecting high-S malleability.
 */
export function recoverTronAddressFromProtobufDigest(
  digestHex: string,
  signature65Hex: string,
): { recoveredAddress: string; recoveredHex: string } {
  const cleanDigest = digestHex.replace(/^0x/i, '').toLowerCase();
  const cleanSig = signature65Hex.replace(/^0x/i, '').toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(cleanDigest)) {
    throw new Error('TRON_PROTOBUF_DIGEST_INVALID');
  }
  if (!/^[0-9a-f]{130}$/.test(cleanSig)) {
    throw new Error('TRON_SIGNATURE_NOT_65_BYTES');
  }

  const rHex = cleanSig.slice(0, 64);
  const sHex = cleanSig.slice(64, 128);
  const vByte = Number.parseInt(cleanSig.slice(128, 130), 16);
  if (!isCanonicalLowSEcdsa(rHex, sHex)) {
    throw new Error('TRON_SIGNATURE_NOT_LOW_S_CANONICAL');
  }

  const recoveryId = vByte === 27 || vByte === 0 ? 0 : vByte === 28 || vByte === 1 ? 1 : -1;
  if (recoveryId !== 0 && recoveryId !== 1) {
    throw new Error('TRON_SIGNATURE_RECOVERY_BYTE_INVALID');
  }

  const recoveredUncompressed = ethers.SigningKey.recoverPublicKey(`0x${cleanDigest}`, {
    r: `0x${rHex}`,
    s: `0x${sHex}`,
    yParity: recoveryId,
  });
  const evmAddr20 = ethers.keccak256(`0x${recoveredUncompressed.slice(4)}`).slice(-40).toLowerCase();
  const recoveredHex = `41${evmAddr20}`;
  const recoveredAddress = TronWeb.address.fromHex(recoveredHex);
  return { recoveredAddress, recoveredHex };
}

/**
 * Creates a deterministic in-memory signer ONLY for synthetic test vectors and
 * isolated testnet verification (enforcing canonical BIP-62 / EIP-2 low-S).
 */
export function createEphemeralTestSecp256k1Signer(params: {
  network: 'BTC' | 'LTC' | 'ERC20' | 'BEP20' | 'TRC20';
  privateKeyHex: string;
  signerId?: string;
}): Secp256k1DigestSigner {
  const cleanPriv = params.privateKeyHex.replace(/^0x/i, '').toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(cleanPriv)) {
    throw new Error('SYNTHETIC_PRIVATE_KEY_INVALID');
  }
  const privBuf = Buffer.from(cleanPriv, 'hex');
  const compressedPub = Buffer.from(ECPair.fromPrivateKey(privBuf).publicKey);
  const pubHex = compressedPub.toString('hex').toLowerCase();

  let expectedAddress: string;
  if (params.network === 'BTC') {
    expectedAddress = bitcoin.payments.p2wpkh({
      pubkey: compressedPub,
      network: bitcoin.networks.bitcoin,
    }).address!;
  } else if (params.network === 'LTC') {
    expectedAddress = bitcoin.payments.p2wpkh({
      pubkey: compressedPub,
      network: LITECOIN_MAINNET_PARAMS,
    }).address!;
  } else if (params.network === 'TRC20') {
    expectedAddress = tronAddressFromPublicKey(pubHex);
  } else {
    expectedAddress = new ethers.SigningKey(`0x${cleanPriv}`).compressedPublicKey
      ? ethers.computeAddress(`0x${pubHex}`)
      : '';
  }

  return {
    signerId: params.signerId || `synthetic_${params.network.toLowerCase()}`,
    expectedAddress,
    publicKeyCompressedHex: pubHex,
    async signDigest(digest32: Uint8Array): Promise<DigestSignatureParts> {
      if (!(digest32 instanceof Uint8Array) || digest32.length !== 32) {
        throw new Error('DIGEST_MUST_BE_32_BYTES');
      }
      const rawSig = Buffer.from(ecc.sign(digest32, privBuf));
      let r = BigInt('0x' + rawSig.subarray(0, 32).toString('hex'));
      let s = BigInt('0x' + rawSig.subarray(32, 64).toString('hex'));
      if (s > SECP256K1_HALF_ORDER) {
        s = SECP256K1_ORDER - s;
      }
      const rHex = r.toString(16).padStart(64, '0');
      const sHex = s.toString(16).padStart(64, '0');
      const digestHex = '0x' + Buffer.from(digest32).toString('hex');

      for (const yParity of [0, 1] as const) {
        const recPubUncomp = ethers.SigningKey.recoverPublicKey(digestHex, {
          r: `0x${rHex}`,
          s: `0x${sHex}`,
          yParity,
        });
        const recComp = Buffer.from(
          ecc.pointCompress(Buffer.from(recPubUncomp.slice(2), 'hex'), true),
        ).toString('hex').toLowerCase();
        if (recComp === pubHex) {
          return { rHex, sHex, recoveryId: yParity };
        }
      }
      throw new Error('SECP256K1_RECOVERY_PARITY_RESOLUTION_FAILED');
    },
  };
}

export interface TronSignedTransaction {
  visible?: boolean;
  txID: string;
  raw_data: Record<string, any>;
  raw_data_hex: string;
  signature: string[];
}

/**
 * Protocol-exact TRON transaction signing via raw protobuf `raw_data_hex` SHA-256 digest:
 * 1. Canonicalizes protobuf (`txJsonToPb` -> `txPbToRawDataHex` & `txPbToTxID`), refusing any mismatch.
 * 2. Validates expiration timestamp, TAPOS references, owner, USDT contract, and exact `a9059cbb` transfer calldata.
 * 3. Signs `sha256(Buffer.from(raw_data_hex, 'hex'))` via `Secp256k1DigestSigner` and emits 65-byte `r || s || v`.
 * 4. Recovers signer TRON address from the 65-byte signature and verifies equality before returning.
 */
export async function signTronProtobufTransactionWithDigestSigner(params: {
  unsignedTransaction: Record<string, any>;
  signer: Secp256k1DigestSigner;
  expectedDestinationBase58: string;
  expectedAmountRawUnits: string;
  expectedTokenContractBase58: string;
  nowMs?: number;
}): Promise<TronSignedTransaction> {
  const {
    unsignedTransaction,
    signer,
    expectedDestinationBase58,
    expectedAmountRawUnits,
    expectedTokenContractBase58,
    nowMs = Date.now(),
  } = params;

  const tronWeb = new TronWeb({ fullHost: 'https://api.trongrid.io' });
  const txUtils = (tronWeb as any).utils?.transaction;
  if (
    typeof txUtils?.txJsonToPb !== 'function' ||
    typeof txUtils?.txPbToRawDataHex !== 'function' ||
    typeof txUtils?.txPbToTxID !== 'function'
  ) {
    throw new Error('TRON_PROTOBUF_UTILS_UNAVAILABLE');
  }

  const pb = txUtils.txJsonToPb(unsignedTransaction);
  const canonicalRawDataHex = String(txUtils.txPbToRawDataHex(pb) || '').replace(/^0x/i, '').toLowerCase();
  const canonicalTxID = String(txUtils.txPbToTxID(pb) || '').replace(/^0x/i, '').toLowerCase();
  const suppliedRawDataHex = String(unsignedTransaction.raw_data_hex || '').replace(/^0x/i, '').toLowerCase();
  const suppliedTxID = String(unsignedTransaction.txID || '').replace(/^0x/i, '').toLowerCase();

  if (
    !/^[0-9a-f]{16,}$/.test(canonicalRawDataHex) ||
    canonicalRawDataHex !== suppliedRawDataHex ||
    canonicalTxID !== suppliedTxID
  ) {
    throw new Error('TRON_PROTOBUF_RAW_DATA_HEX_MISMATCH');
  }

  const digestBytes = createHash('sha256').update(Buffer.from(canonicalRawDataHex, 'hex')).digest();
  const digestHex = digestBytes.toString('hex').toLowerCase();
  if (digestHex !== canonicalTxID) {
    throw new Error('TRON_TXID_SHA256_MISMATCH');
  }

  const rawData = unsignedTransaction.raw_data;
  if (!rawData || typeof rawData !== 'object') {
    throw new Error('TRON_RAW_DATA_MISSING');
  }
  const expiration = Number(rawData.expiration);
  if (!Number.isSafeInteger(expiration) || expiration <= nowMs) {
    throw new Error('TRON_TRANSACTION_EXPIRED');
  }
  if (!String(rawData.ref_block_bytes || '') || !String(rawData.ref_block_hash || '')) {
    throw new Error('TRON_TAPOS_REFERENCE_MISSING');
  }

  const sigParts = await signer.signDigest(digestBytes);
  if (!isCanonicalLowSEcdsa(sigParts.rHex, sigParts.sHex)) {
    throw new Error('TRON_SIGNED_DIGEST_NOT_LOW_S');
  }
  const vHex = sigParts.recoveryId === 0 ? '00' : '01';
  const signature65Hex = `${sigParts.rHex.toLowerCase()}${sigParts.sHex.toLowerCase()}${vHex}`;

  const recovered = recoverTronAddressFromProtobufDigest(digestHex, signature65Hex);
  if (recovered.recoveredAddress !== signer.expectedAddress) {
    throw new Error(
      `TRON_RECOVERED_SIGNER_MISMATCH: expected ${signer.expectedAddress}, got ${recovered.recoveredAddress}`,
    );
  }

  const signedTx: TronSignedTransaction = {
    visible: unsignedTransaction.visible,
    txID: canonicalTxID,
    raw_data: rawData,
    raw_data_hex: canonicalRawDataHex,
    signature: [signature65Hex],
  };

  const payloadCheck = verifyTronSignedWithdrawalPayload({
    signedTransaction: signedTx,
    txHash: canonicalTxID,
    expectedSenderHex: tronWeb.address.toHex(signer.expectedAddress),
    expectedDestinationHex: tronWeb.address.toHex(expectedDestinationBase58),
    expectedTokenContractHex: tronWeb.address.toHex(expectedTokenContractBase58),
    expectedAmountUnits: expectedAmountRawUnits,
  });
  if (!payloadCheck.verified) {
    throw new Error(`TRON_SIGNED_INTENT_REJECTED: ${payloadCheck.reason}`);
  }

  return signedTx;
}
