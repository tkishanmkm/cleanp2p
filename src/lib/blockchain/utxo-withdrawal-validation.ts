import { createHash } from 'node:crypto';
import { parsePlainDecimalParts } from '@/lib/security/bounded-amount';
import { isValidHexBytes } from '@/lib/security/bounded-hex';
import {
  address as bitcoinAddress,
  networks as bitcoinNetworks,
  Transaction as BitcoinTransaction,
} from 'bitcoinjs-lib';

export type UtxoNetwork = 'BTC' | 'LTC';

const LITECOIN_MAINNET = {
  messagePrefix: '\x19Litecoin Signed Message:\n',
  bech32: 'ltc',
  bip32: { public: 0x019da462, private: 0x019d9cfe },
  pubKeyHash: 0x30,
  scriptHash: 0x32,
  wif: 0xb0,
};

/** Strictly validate a Bitcoin/Litecoin withdrawal using the serialized transaction itself. */
export function decimalToBaseUnits(value: unknown, decimals: number): bigint | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const input = String(value).trim();
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 18) return null;
  const parts = parsePlainDecimalParts(input, { maxLength: 128, maxDecimals: decimals, canonicalWhole: true });
  if (!parts) return null;
  return BigInt(parts.whole) * (10n ** BigInt(decimals)) + BigInt((parts.fraction + '0'.repeat(decimals)).slice(0, decimals) || '0');
}

export function hasRequiredConfirmations(blockHeight: unknown, tipHeight: unknown, required: number): boolean {
  return Number.isSafeInteger(blockHeight) && Number(blockHeight) > 0
    && Number.isSafeInteger(tipHeight) && Number(tipHeight) >= Number(blockHeight)
    && Number.isSafeInteger(required) && required > 0
    && Number(tipHeight) - Number(blockHeight) + 1 >= required;
}

export type BitcoinLikePayoutEvidence =
  | { verified: true; outputIndex: number; amountUnits: string }
  | { verified: false; reason: string };

/**
 * Return one exact UTXO output matching the intended payout. Multiple outputs
 * to the same destination are rejected as ambiguous instead of being summed.
 */
export function verifyBitcoinLikePayoutEvidence(
  rawTransactionHex: unknown,
  expectedTxHash: string,
  destination: string,
  amount: unknown,
  network: UtxoNetwork,
): BitcoinLikePayoutEvidence {
  if (
    typeof rawTransactionHex !== 'string' ||
    rawTransactionHex.length < 20 ||
    rawTransactionHex.length > 8_000_000 ||
    rawTransactionHex.length % 2 !== 0 ||
    !isValidHexBytes(rawTransactionHex, 8_000_000) ||
    !destination ||
    !/^[a-fA-F0-9]{64}$/.test(expectedTxHash) ||
    (network !== 'BTC' && network !== 'LTC')
  ) {
    return { verified: false, reason: 'INVALID_RAW_TRANSACTION_OR_PAYOUT_IDENTITY' };
  }

  try {
    const tx = BitcoinTransaction.fromHex(rawTransactionHex);
    if (tx.toHex().toLowerCase() !== rawTransactionHex.toLowerCase()) {
      return { verified: false, reason: 'RAW_TRANSACTION_SERIALIZATION_MISMATCH' };
    }
    if (tx.getId().toLowerCase() !== expectedTxHash.toLowerCase()) {
      return { verified: false, reason: 'TRANSACTION_HASH_MISMATCH' };
    }

    const selectedNetwork = network === 'BTC' ? bitcoinNetworks.bitcoin : LITECOIN_MAINNET;
    const expectedScript = bitcoinAddress.toOutputScript(destination, selectedNetwork);
    const expectedAmount = decimalToBaseUnits(amount, 8);
    if (expectedAmount === null || expectedAmount <= 0n) {
      return { verified: false, reason: 'INVALID_EXPECTED_AMOUNT' };
    }

    const matches: Array<{ outputIndex: number; amount: bigint }> = [];
    for (let index = 0; index < tx.outs.length; index++) {
      const output = tx.outs[index];
      if (!output.script.equals(expectedScript)) continue;
      if (!Number.isSafeInteger(output.value) || output.value <= 0) {
        return { verified: false, reason: 'INVALID_MATCHING_OUTPUT_VALUE' };
      }
      matches.push({ outputIndex: index, amount: BigInt(output.value) });
    }

    if (matches.length !== 1) {
      return {
        verified: false,
        reason: matches.length === 0 ? 'EXACT_DESTINATION_OUTPUT_NOT_FOUND' : 'AMBIGUOUS_DESTINATION_OUTPUTS',
      };
    }
    if (matches[0].amount !== expectedAmount) {
      return { verified: false, reason: 'DESTINATION_OUTPUT_AMOUNT_MISMATCH' };
    }

    return {
      verified: true,
      outputIndex: matches[0].outputIndex,
      amountUnits: matches[0].amount.toString(),
    };
  } catch {
    return { verified: false, reason: 'RAW_TRANSACTION_PARSE_OR_ADDRESS_VALIDATION_FAILED' };
  }
}

/** Boolean predicate for callers that only need pass/fail over exact raw transaction bytes. */
export function bitcoinLikePayoutMatches(
  rawTransactionHex: unknown,
  expectedTxHash: string,
  destination: string,
  amount: unknown,
  network: UtxoNetwork,
): boolean {
  return verifyBitcoinLikePayoutEvidence(rawTransactionHex, expectedTxHash, destination, amount, network).verified;
}

export type UtxoMerkleInclusionProof =
  | { verified: true; merkleRoot: string; blockHeaderHash: string }
  | { verified: false; reason: string };

function doubleSha256(value: Buffer): Buffer {
  const first = createHash('sha256').update(value).digest();
  return createHash('sha256').update(first).digest();
}

/**
 * Verify an Electrum-style Bitcoin/Litecoin Merkle branch against the merkle
 * root in an 80-byte block header, and verify that header hashes to the
 * canonical block ID. All API hashes are display-order hex; wire bytes are
 * reversed as required by the UTXO block format.
 */
export function verifyUtxoMerkleInclusionProof(params: {
  txHash: string;
  blockHash: string;
  blockHeaderHex: string;
  expectedBlockHeight: number;
  proof: { block_height?: unknown; merkle?: unknown; pos?: unknown };
}): UtxoMerkleInclusionProof {
  const txHash = params.txHash.toLowerCase();
  const blockHash = params.blockHash.toLowerCase();
  const headerHex = params.blockHeaderHex.trim().toLowerCase();

  if (
    !/^[a-f0-9]{64}$/.test(txHash) ||
    !/^[a-f0-9]{64}$/.test(blockHash) ||
    !/^[a-f0-9]{160}$/.test(headerHex) ||
    !Number.isSafeInteger(params.expectedBlockHeight) ||
    params.expectedBlockHeight <= 0 ||
    Number(params.proof?.block_height) !== params.expectedBlockHeight ||
    !Array.isArray(params.proof?.merkle) ||
    params.proof.merkle.length > 32 ||
    !Number.isSafeInteger(params.proof?.pos) ||
    Number(params.proof.pos) < 0
  ) {
    return { verified: false, reason: 'UTXO_MERKLE_PROOF_FIELDS_INVALID' };
  }

  const branch = params.proof.merkle as unknown[];
  if (branch.some((item) => typeof item !== 'string' || !/^[a-f0-9]{64}$/i.test(item))) {
    return { verified: false, reason: 'UTXO_MERKLE_BRANCH_INVALID' };
  }

  const header = Buffer.from(headerHex, 'hex');
  const computedBlockHash = Buffer.from(doubleSha256(header)).reverse().toString('hex');
  if (computedBlockHash !== blockHash) {
    return { verified: false, reason: 'UTXO_BLOCK_HEADER_HASH_MISMATCH' };
  }

  const headerMerkleRoot = Buffer.from(header.subarray(36, 68)).reverse().toString('hex');
  let currentHash: ReturnType<typeof doubleSha256> = Buffer.from(txHash, 'hex').reverse();
  let position = Number(params.proof.pos);

  for (const siblingHex of branch as string[]) {
    const sibling = Buffer.from(siblingHex, 'hex').reverse();
    const combined = (position & 1) === 1
      ? Buffer.concat([sibling, currentHash])
      : Buffer.concat([currentHash, sibling]);
    currentHash = doubleSha256(combined);
    position = Math.floor(position / 2);
  }

  if (position !== 0) {
    return { verified: false, reason: 'UTXO_MERKLE_POSITION_EXCEEDS_PROOF_DEPTH' };
  }

  const computedMerkleRoot = Buffer.from(currentHash).reverse().toString('hex');
  if (computedMerkleRoot !== headerMerkleRoot) {
    return { verified: false, reason: 'UTXO_MERKLE_ROOT_MISMATCH' };
  }

  return {
    verified: true,
    merkleRoot: computedMerkleRoot,
    blockHeaderHash: computedBlockHash,
  };
}

export type SignedUtxoIntent = {
  format_version: 1;
  network: UtxoNetwork;
  destination_address: string;
  input_total_sat: string;
  output_total_sat: string;
  fee_sat: string;
  inputs: Array<{ txid: string; vout: string | number; value_sat: string }>;
  outputs: Array<{ role: 'payout' | 'change'; index: string | number; address: string; script_hex: string; value_sat: string }>;
};

export type SignedUtxoIntentEvidence =
  | { verified: true; txid: string; inputTotalSat: string; outputTotalSat: string; feeSat: string }
  | { verified: false; reason: string };

/**
 * Independently deserialize the signed bytes and compare every serialized
 * input/output against the immutable manifest. A change address is mandatory
 * whenever a change output exists; callers must obtain it from trusted custody
 * configuration, never from the manifest itself.
 *
 * This does not prove the value/script of previous outputs. Those must be
 * checked against trusted chain-provider UTXO data before signing/reserving.
 */
export function verifyBitcoinLikeSignedIntent(params: {
  rawTransactionHex: unknown;
  expectedTxHash: string;
  intent: SignedUtxoIntent;
  expectedChangeAddress: string | null;
}): SignedUtxoIntentEvidence {
  const { rawTransactionHex, expectedTxHash, intent, expectedChangeAddress } = params;
  if (
    typeof rawTransactionHex !== 'string' ||
    rawTransactionHex.length < 20 ||
    rawTransactionHex.length > 8_000_000 ||
    rawTransactionHex.length % 2 !== 0 ||
    !/^[0-9a-f]+$/.test(rawTransactionHex) ||
    !/^[0-9a-f]{64}$/.test(expectedTxHash) ||
    !intent || intent.format_version !== 1 ||
    !['BTC', 'LTC'].includes(intent.network) ||
    !Array.isArray(intent.inputs) || intent.inputs.length < 1 || intent.inputs.length > 100 ||
    !Array.isArray(intent.outputs) || intent.outputs.length < 1 || intent.outputs.length > 2
  ) return { verified: false, reason: 'UTXO_SIGNED_INTENT_FIELDS_INVALID' };

  try {
    const selectedNetwork = intent.network === 'BTC' ? bitcoinNetworks.bitcoin : LITECOIN_MAINNET;
    const tx = BitcoinTransaction.fromHex(rawTransactionHex);
    if (tx.toHex() !== rawTransactionHex) return { verified: false, reason: 'UTXO_SIGNED_BYTES_NOT_CANONICAL' };
    const txid = tx.getId().toLowerCase();
    if (txid !== expectedTxHash) return { verified: false, reason: 'UTXO_SIGNED_INTENT_TXID_MISMATCH' };
    if (tx.ins.length !== intent.inputs.length || tx.outs.length !== intent.outputs.length) {
      return { verified: false, reason: 'UTXO_SIGNED_INTENT_IO_COUNT_MISMATCH' };
    }

    const inputOutpoints = new Set<string>();
    let inputTotal = 0n;
    for (let i = 0; i < tx.ins.length; i++) {
      const manifestInput = intent.inputs[i];
      if (!manifestInput || !/^[0-9a-f]{64}$/.test(manifestInput.txid) ||
          !/^(0|[1-9][0-9]*)$/.test(String(manifestInput.vout)) ||
          !/^[1-9][0-9]*$/.test(manifestInput.value_sat)) {
        return { verified: false, reason: 'UTXO_MANIFEST_INPUT_INVALID' };
      }
      const actualTxid = Buffer.from(tx.ins[i].hash).reverse().toString('hex');
      const actualVout = tx.ins[i].index;
      const key = actualTxid + ':' + actualVout;
      if (inputOutpoints.has(key) || actualTxid !== manifestInput.txid ||
          actualVout !== Number(manifestInput.vout)) {
        return { verified: false, reason: 'UTXO_SERIALIZED_INPUT_MISMATCH' };
      }
      inputOutpoints.add(key);
      inputTotal += BigInt(manifestInput.value_sat);
    }

    let outputTotal = 0n;
    let payoutCount = 0;
    let changeCount = 0;
    for (let i = 0; i < tx.outs.length; i++) {
      const manifestOutput = intent.outputs[i];
      if (!manifestOutput || Number(manifestOutput.index) !== i ||
          !/^[0-9a-f]+$/.test(manifestOutput.script_hex) ||
          !/^[1-9][0-9]*$/.test(manifestOutput.value_sat)) {
        return { verified: false, reason: 'UTXO_MANIFEST_OUTPUT_INVALID' };
      }
      const actualOutput = tx.outs[i];
      const value = BigInt(actualOutput.value);
      const expectedScript = Buffer.from(manifestOutput.script_hex, 'hex');
      if (!actualOutput.script.equals(expectedScript) || value !== BigInt(manifestOutput.value_sat)) {
        return { verified: false, reason: 'UTXO_SERIALIZED_OUTPUT_MISMATCH' };
      }
      let addressFromScript: string;
      try {
        addressFromScript = bitcoinAddress.fromOutputScript(actualOutput.script, selectedNetwork);
      } catch {
        return { verified: false, reason: 'UTXO_OUTPUT_SCRIPT_NOT_STANDARD_ADDRESS' };
      }
      if (addressFromScript !== manifestOutput.address) {
        return { verified: false, reason: 'UTXO_OUTPUT_ADDRESS_MISMATCH' };
      }
      if (manifestOutput.role === 'payout') {
        payoutCount++;
        if (addressFromScript !== intent.destination_address) {
          return { verified: false, reason: 'UTXO_PAYOUT_DESTINATION_MISMATCH' };
        }
      } else if (manifestOutput.role === 'change') {
        changeCount++;
        if (!expectedChangeAddress || addressFromScript !== expectedChangeAddress ||
            addressFromScript === intent.destination_address) {
          return { verified: false, reason: 'UTXO_CHANGE_ADDRESS_NOT_AUTHORIZED' };
        }
      } else {
        return { verified: false, reason: 'UTXO_OUTPUT_ROLE_INVALID' };
      }
      outputTotal += value;
    }

    const declaredInput = BigInt(intent.input_total_sat);
    const declaredOutput = BigInt(intent.output_total_sat);
    const declaredFee = BigInt(intent.fee_sat);
    if (payoutCount !== 1 || changeCount > 1 ||
        inputTotal !== declaredInput || outputTotal !== declaredOutput ||
        inputTotal !== outputTotal + declaredFee || declaredFee <= 0n) {
      return { verified: false, reason: 'UTXO_SIGNED_INTENT_ACCOUNTING_MISMATCH' };
    }
    return {
      verified: true,
      txid,
      inputTotalSat: inputTotal.toString(),
      outputTotalSat: outputTotal.toString(),
      feeSat: declaredFee.toString(),
    };
  } catch {
    return { verified: false, reason: 'UTXO_SIGNED_INTENT_PARSE_FAILED' };
  }
}
