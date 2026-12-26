import * as bitcoin from 'bitcoinjs-lib';
import { ethers } from 'ethers';
import * as ecc from 'tiny-secp256k1';
import {
  isCanonicalLowSEcdsa,
  LITECOIN_MAINNET_PARAMS,
  verifyReconstructedSignedEnvelope,
  verifySigningIntentPolicy,
  type SigningIntentContract,
} from '@/lib/custody/non-exportable-signer';
import { verifyBitcoinLikeSignedIntent } from '@/lib/blockchain/utxo-withdrawal-validation';
import type { Secp256k1DigestSigner } from '@/lib/blockchain/tron-protobuf-signer';

bitcoin.initEccLib(ecc);

export const UTXO_DUST_LIMIT_SAT = 294n;
export const UTXO_RBF_SEQUENCE = 0xfffffffd;

export interface UtxoInputPrevoutFixture {
  txid: string;
  vout: number;
  valueSat: bigint;
  rawParentTxHex: string;
}

export interface BuiltSignedUtxoResult {
  txid: string;
  rawTxHex: string;
  psbtBase64: string;
  outputs: Array<{ role: 'payout' | 'change'; address: string; valueSat: bigint; index: number }>;
  feeSat: bigint;
}

/**
 * Builds, signs with an abstract BIP174 Secp256k1DigestSigner (compatible with remote
 * KMS/HSM signing), validates every input signature + low-S DER scalar, extracts
 * final bytes, and verifies intent parity against unauthorized outputs or stolen change.
 */
export async function buildAndSignUtxoPsbtWithDigestSigner(params: {
  network: 'BTC' | 'LTC';
  signer: Secp256k1DigestSigner;
  inputs: UtxoInputPrevoutFixture[];
  destinationAddress: string;
  amountSat: bigint;
  feeSat: bigint;
  intent: SigningIntentContract;
}): Promise<BuiltSignedUtxoResult> {
  const { network, signer, inputs, destinationAddress, amountSat, feeSat, intent } = params;
  const btcNet = network === 'BTC' ? bitcoin.networks.bitcoin : LITECOIN_MAINNET_PARAMS;
  if (!inputs.length) {
    throw new Error('UTXO_INPUTS_EMPTY');
  }
  if (amountSat < UTXO_DUST_LIMIT_SAT || feeSat <= 0n) {
    throw new Error('UTXO_AMOUNT_OR_FEE_BELOW_DUST_OR_ZERO');
  }

  const policy = verifySigningIntentPolicy(intent);
  if (!policy.valid || !policy.intentDigest) {
    throw new Error(`UTXO_POLICY_REJECTED: ${policy.reason}`);
  }

  const pubKeyBuf = Buffer.from(signer.publicKeyCompressedHex, 'hex');
  const expectedP2wpkh = bitcoin.payments.p2wpkh({ pubkey: pubKeyBuf, network: btcNet });
  if (!expectedP2wpkh.output || expectedP2wpkh.address !== signer.expectedAddress) {
    throw new Error('UTXO_SIGNER_PUBKEY_ADDRESS_MISMATCH');
  }

  const psbt = new bitcoin.Psbt({ network: btcNet });
  psbt.setVersion(2);
  psbt.setLocktime(0);

  let inputTotal = 0n;
  for (const inp of inputs) {
    const parentTx = bitcoin.Transaction.fromHex(inp.rawParentTxHex);
    if (parentTx.getId().toLowerCase() !== inp.txid.toLowerCase()) {
      throw new Error('UTXO_PARENT_TXID_MISMATCH');
    }
    const prevOut = parentTx.outs[inp.vout];
    if (
      !prevOut ||
      BigInt(prevOut.value) !== inp.valueSat ||
      !prevOut.script.equals(expectedP2wpkh.output)
    ) {
      throw new Error('UTXO_PREVOUT_SCRIPT_OR_VALUE_MISMATCH');
    }

    inputTotal += inp.valueSat;
    psbt.addInput({
      hash: inp.txid.toLowerCase(),
      index: inp.vout,
      sequence: UTXO_RBF_SEQUENCE,
      witnessUtxo: {
        script: Buffer.from(prevOut.script),
        value: Number(inp.valueSat),
      },
    });
  }

  const changeSat = inputTotal - amountSat - feeSat;
  if (changeSat < 0n) {
    throw new Error('UTXO_INSUFFICIENT_INPUT_VALUE');
  }
  if (changeSat > 0n && changeSat < UTXO_DUST_LIMIT_SAT) {
    throw new Error('UTXO_CHANGE_BELOW_DUST');
  }

  psbt.addOutput({
    address: destinationAddress,
    value: Number(amountSat),
  });
  if (changeSat > 0n) {
    psbt.addOutput({
      address: signer.expectedAddress,
      value: Number(changeSat),
    });
  }

  // Asynchronous remote-KMS/HSM signer wrapper for bitcoinjs-lib BIP174 PSBT inputs
  const signaturesPerInput: Buffer[] = [];
  for (let i = 0; i < inputs.length; i++) {
    const txForDigest = (psbt as any).__CACHE.__TX as bitcoin.Transaction;
    const prevOutScripts = [expectedP2wpkh.output];
    const hashForSig = txForDigest.hashForWitnessV0(
      i,
      bitcoin.payments.p2pkh({ hash: bitcoin.crypto.hash160(pubKeyBuf), network: btcNet }).output!,
      Number(inputs[i].valueSat),
      bitcoin.Transaction.SIGHASH_ALL,
    );
    void prevOutScripts;
    const sigParts = await signer.signDigest(hashForSig);
    if (!isCanonicalLowSEcdsa(sigParts.rHex, sigParts.sHex)) {
      throw new Error('UTXO_SIGNATURE_NOT_LOW_S');
    }
    signaturesPerInput.push(
      Buffer.concat([Buffer.from(sigParts.rHex, 'hex'), Buffer.from(sigParts.sHex, 'hex')]),
    );
  }

  for (let i = 0; i < inputs.length; i++) {
    psbt.signInput(i, {
      publicKey: pubKeyBuf,
      sign: () => signaturesPerInput[i],
    });
  }

  if (
    !psbt.validateSignaturesOfAllInputs((publicKey, messageHash, signature) =>
      ecc.verify(messageHash, publicKey, signature),
    )
  ) {
    throw new Error('UTXO_PSBT_SIGNATURE_VALIDATION_FAILED');
  }

  const psbtBase64 = psbt.toBase64();
  psbt.finalizeAllInputs();
  const tx = psbt.extractTransaction();
  const rawTxHex = tx.toHex().toLowerCase();
  const txid = tx.getId().toLowerCase();

  // Verify BIP-62 low-S on every serialized witness signature item
  for (const inp of tx.ins) {
    const derWithHashType = inp.witness[0];
    if (!derWithHashType || derWithHashType.length < 9) {
      throw new Error('UTXO_WITNESS_SIGNATURE_MISSING');
    }
    const decoded = bitcoin.script.signature.decode(derWithHashType);
    const compactR = Buffer.from(decoded.signature.subarray(0, 32)).toString('hex');
    const compactS = Buffer.from(decoded.signature.subarray(32, 64)).toString('hex');
    if (!isCanonicalLowSEcdsa(compactR, compactS)) {
      throw new Error('UTXO_SERIALIZED_WITNESS_NOT_LOW_S');
    }
  }

  const parsedOutputs = tx.outs.map((out, index) => ({
    role: (index === 0 ? 'payout' : 'change') as 'payout' | 'change',
    address: bitcoin.address.fromOutputScript(out.script, btcNet),
    valueSat: BigInt(out.value),
    index,
  }));

  const intentEvidence = verifyBitcoinLikeSignedIntent({
    rawTransactionHex: rawTxHex,
    expectedTxHash: txid,
    expectedChangeAddress: changeSat > 0n ? signer.expectedAddress : null,
    intent: {
      format_version: 1,
      network,
      destination_address: destinationAddress,
      input_total_sat: inputTotal.toString(),
      output_total_sat: (inputTotal - feeSat).toString(),
      fee_sat: feeSat.toString(),
      inputs: inputs.map((inp) => ({
        txid: inp.txid.toLowerCase(),
        vout: inp.vout,
        value_sat: inp.valueSat.toString(),
      })),
      outputs: parsedOutputs.map((out) => ({
        role: out.role,
        index: out.index,
        address: out.address,
        script_hex: tx.outs[out.index].script.toString('hex'),
        value_sat: out.valueSat.toString(),
      })),
    },
  });
  if (!intentEvidence.verified) {
    throw new Error(`UTXO_SIGNED_INTENT_MISMATCH: ${intentEvidence.reason}`);
  }

  const envCheck = verifyReconstructedSignedEnvelope(intent, {
    signerProvider: signer.signerId,
    keyId: signer.signerId,
    intentDigest: policy.intentDigest,
    rawSignedTxHex: rawTxHex,
    txHash: txid,
    attestedAtIso: new Date().toISOString(),
  });
  if (!envCheck.valid) {
    throw new Error(`UTXO_ENVELOPE_CHECK_FAILED: ${envCheck.reason}`);
  }

  return {
    txid,
    rawTxHex,
    psbtBase64,
    outputs: parsedOutputs,
    feeSat,
  };
}

/**
 * Builds an EIP-1559 (type 2) EVM transaction for ETH / USDT ERC20 / USDT BEP20,
 * signs its keccak unsigned hash via an abstract Secp256k1DigestSigner, verifies low-S
 * and recovered sender, and validates full payload reconstruction against policy.
 */
export async function buildAndSignEvmTxWithDigestSigner(params: {
  intent: SigningIntentContract;
  signer: Secp256k1DigestSigner;
  nonce: number;
  gasLimit: bigint;
  maxPriorityFeePerGas: bigint;
  maxFeePerGas: bigint;
  dataHex?: string;
}): Promise<{ txHash: string; rawSignedTxHex: string; recoveredFrom: string }> {
  const { intent, signer, nonce, gasLimit, maxPriorityFeePerGas, maxFeePerGas, dataHex } = params;
  const policy = verifySigningIntentPolicy(intent);
  if (!policy.valid || !policy.intentDigest) {
    throw new Error(`EVM_POLICY_REJECTED: ${policy.reason}`);
  }
  if (!Number.isSafeInteger(nonce) || nonce < 0) {
    throw new Error('EVM_NONCE_INVALID');
  }

  const maxFeeAllowed = BigInt(intent.maxFeeBaseUnits);
  if (gasLimit * maxFeePerGas > maxFeeAllowed) {
    throw new Error('EVM_GAS_FEE_EXCEEDS_MAX_FEE_CAP');
  }

  let to: string;
  let value: bigint;
  let data: string;

  if (intent.tokenContract === null) {
    to = intent.destinationAddress.trim();
    value = BigInt(intent.amountBaseUnits);
    data = dataHex ?? '0x';
    if (data !== '0x' && data !== '') {
      throw new Error('EVM_NATIVE_TRANSFER_FORBIDS_CALLDATA');
    }
  } else {
    to = intent.tokenContract.trim();
    value = 0n;
    const iface = new ethers.Interface(['function transfer(address to, uint256 value)']);
    data = dataHex ?? iface.encodeFunctionData('transfer', [intent.destinationAddress.trim(), BigInt(intent.amountBaseUnits)]);
  }

  const tx = ethers.Transaction.from({
    type: 2,
    chainId: intent.chainId,
    nonce,
    to,
    value,
    data,
    gasLimit,
    maxPriorityFeePerGas,
    maxFeePerGas,
  });

  const digestBytes = ethers.getBytes(tx.unsignedHash);
  const sig = await signer.signDigest(digestBytes);
  if (!isCanonicalLowSEcdsa(sig.rHex, sig.sHex)) {
    throw new Error('EVM_SIGNATURE_NOT_LOW_S');
  }

  tx.signature = ethers.Signature.from({
    r: `0x${sig.rHex}`,
    s: `0x${sig.sHex}`,
    yParity: sig.recoveryId,
  });

  const rawSignedTxHex = tx.serialized;
  const txHash = ethers.keccak256(rawSignedTxHex).toLowerCase();
  const parsed = ethers.Transaction.from(rawSignedTxHex);
  const recoveredFrom = parsed.from || '';

  if (recoveredFrom.toLowerCase() !== signer.expectedAddress.toLowerCase()) {
    throw new Error(`EVM_RECOVERED_SIGNER_MISMATCH: expected ${signer.expectedAddress}, got ${recoveredFrom}`);
  }

  const envCheck = verifyReconstructedSignedEnvelope(intent, {
    signerProvider: signer.signerId,
    keyId: signer.signerId,
    intentDigest: policy.intentDigest,
    rawSignedTxHex,
    txHash,
    attestedAtIso: new Date().toISOString(),
  });
  if (!envCheck.valid) {
    throw new Error(`EVM_RECONSTRUCTED_TX_REJECTED: ${envCheck.reason}`);
  }

  return { txHash, rawSignedTxHex, recoveredFrom };
}
