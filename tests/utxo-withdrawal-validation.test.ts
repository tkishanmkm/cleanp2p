import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { address, networks, Transaction } from 'bitcoinjs-lib';
import {
  decimalToBaseUnits,
  hasRequiredConfirmations,
  verifyBitcoinLikePayoutEvidence,
  verifyUtxoMerkleInclusionProof,
} from '../src/lib/blockchain/utxo-withdrawal-validation';

const LITECOIN_MAINNET = {
  messagePrefix: '\\x19Litecoin Signed Message:\\n',
  bech32: 'ltc',
  bip32: { public: 0x019da462, private: 0x019d9cfe },
  pubKeyHash: 0x30,
  scriptHash: 0x32,
  wif: 0xb0,
};

function makeRawPayout(network: 'BTC' | 'LTC', destinationHash = Buffer.alloc(20, 0x22)) {
  const selectedNetwork = network === 'BTC' ? networks.bitcoin : LITECOIN_MAINNET;
  const destination = address.toBase58Check(destinationHash, selectedNetwork.pubKeyHash);
  const changeHash = Buffer.alloc(20, 0x33);
  const changeAddress = address.toBase58Check(changeHash, selectedNetwork.pubKeyHash);
  const tx = new Transaction();
  tx.addInput(Buffer.alloc(32, 0x55), 0);
  tx.addOutput(address.toOutputScript(destination, selectedNetwork), 125000000);
  tx.addOutput(address.toOutputScript(changeAddress, selectedNetwork), 500000);
  return { network, destination, tx, rawHex: tx.toHex(), txid: tx.getId() };
}

test('strict satoshi parser rejects coercion, exponents, signs and excess precision', () => {
  assert.equal(decimalToBaseUnits('1.25', 8), 125000000n);
  assert.equal(decimalToBaseUnits('1e-8', 8), null);
  assert.equal(decimalToBaseUnits('1.000000001', 8), null);
  assert.equal(decimalToBaseUnits('-1', 8), null);
  assert.equal(decimalToBaseUnits(Number.NaN, 8), null);
  assert.equal(decimalToBaseUnits('0', 8), 0n);
});

test('BTC payout output is derived from raw serialized transaction bytes and exact txid', () => {
  const payout = makeRawPayout('BTC');
  const segwit = Transaction.fromHex(payout.rawHex);
  segwit.setWitness(0, [Buffer.from('010203', 'hex')]);
  const segwitHex = segwit.toHex();
  assert.deepEqual(
    verifyBitcoinLikePayoutEvidence(segwitHex, segwit.getId(), payout.destination, '1.25', 'BTC'),
    { verified: true, outputIndex: 0, amountUnits: '125000000' },
  );
  assert.equal(verifyBitcoinLikePayoutEvidence(payout.rawHex, payout.txid, payout.destination, '1.25000001', 'BTC').verified, false);
  assert.equal(verifyBitcoinLikePayoutEvidence(payout.rawHex, payout.txid, '1BoatSLRHtKNngkdXEeobR76b53LETtpyT', '1.25', 'BTC').verified, false);
});

test('LTC payout output uses Litecoin address prefixes and the raw transaction id', () => {
  const payout = makeRawPayout('LTC');
  assert.deepEqual(
    verifyBitcoinLikePayoutEvidence(payout.rawHex, payout.txid, payout.destination, '1.25', 'LTC'),
    { verified: true, outputIndex: 0, amountUnits: '125000000' },
  );
  assert.equal(verifyBitcoinLikePayoutEvidence(payout.rawHex, payout.txid, payout.destination, '1.25', 'BTC').verified, false);
});

test('raw transaction bytes reject txid tampering, malformed serialization and ambiguous matching outputs', () => {
  const payout = makeRawPayout('BTC');
  assert.equal(verifyBitcoinLikePayoutEvidence(payout.rawHex, 'aa'.repeat(32), payout.destination, '1.25', 'BTC').reason, 'TRANSACTION_HASH_MISMATCH');
  assert.equal(verifyBitcoinLikePayoutEvidence('zz', payout.txid, payout.destination, '1.25', 'BTC').verified, false);
  const duplicate = new Transaction();
  duplicate.addInput(Buffer.alloc(32, 0x55), 0);
  const script = address.toOutputScript(payout.destination, networks.bitcoin);
  duplicate.addOutput(script, 125000000);
  duplicate.addOutput(script, 1);
  assert.equal(verifyBitcoinLikePayoutEvidence(duplicate.toHex(), duplicate.getId(), payout.destination, '1.25', 'BTC').reason, 'AMBIGUOUS_DESTINATION_OUTPUTS');
  const mutated = payout.tx.clone();
  mutated.outs[0].value = 125000001;
  assert.equal(verifyBitcoinLikePayoutEvidence(mutated.toHex(), payout.txid, payout.destination, '1.25', 'BTC').reason, 'TRANSACTION_HASH_MISMATCH');
});

test('confirmation arithmetic uses inclusive block height and rejects unsafe inputs', () => {
  assert.equal(hasRequiredConfirmations(100, 102, 3), true);
  assert.equal(hasRequiredConfirmations(100, 101, 3), false);
  assert.equal(hasRequiredConfirmations(0, 102, 3), false);
  assert.equal(hasRequiredConfirmations(100, 102, Number.NaN), false);
});

test('UTXO Merkle inclusion proof verifies the transaction, block header hash and header merkle root', () => {
  const txid = '11'.repeat(32);
  const sibling = '22'.repeat(32);
  const doubleSha = (data: Buffer) => {
    const first = createHash('sha256').update(data).digest();
    return createHash('sha256').update(first).digest();
  };
  const txInternal = Buffer.from(txid, 'hex').reverse();
  const siblingInternal = Buffer.from(sibling, 'hex').reverse();
  const merkleRoot = Buffer.from(doubleSha(Buffer.concat([siblingInternal, txInternal]))).reverse().toString('hex');
  const header = Buffer.alloc(80);
  Buffer.from(merkleRoot, 'hex').reverse().copy(header, 36);
  const blockHash = Buffer.from(doubleSha(header)).reverse().toString('hex');

  assert.deepEqual(verifyUtxoMerkleInclusionProof({
    txHash: txid,
    blockHash,
    blockHeaderHex: header.toString('hex'),
    expectedBlockHeight: 123,
    proof: { block_height: 123, merkle: [sibling], pos: 1 },
  }), { verified: true, merkleRoot, blockHeaderHash: blockHash });
});

test('UTXO Merkle verification rejects tampered transaction, branch, position, height and block header', () => {
  const txid = '11'.repeat(32);
  const sibling = '22'.repeat(32);
  const doubleSha = (data: Buffer) => {
    const first = createHash('sha256').update(data).digest();
    return createHash('sha256').update(first).digest();
  };
  const merkleRoot = Buffer.from(doubleSha(Buffer.concat([
    Buffer.from(sibling, 'hex').reverse(),
    Buffer.from(txid, 'hex').reverse(),
  ]))).reverse().toString('hex');
  const header = Buffer.alloc(80);
  Buffer.from(merkleRoot, 'hex').reverse().copy(header, 36);
  const blockHash = Buffer.from(doubleSha(header)).reverse().toString('hex');
  const base = {
    txHash: txid,
    blockHash,
    blockHeaderHex: header.toString('hex'),
    expectedBlockHeight: 123,
    proof: { block_height: 123, merkle: [sibling], pos: 1 },
  };

  assert.equal(verifyUtxoMerkleInclusionProof({ ...base, txHash: '33'.repeat(32) }).verified, false);
  assert.equal(verifyUtxoMerkleInclusionProof({
    ...base, proof: { block_height: 123, merkle: ['44'.repeat(32)], pos: 1 },
  }).reason, 'UTXO_MERKLE_ROOT_MISMATCH');
  assert.equal(verifyUtxoMerkleInclusionProof({
    ...base, proof: { block_height: 122, merkle: [sibling], pos: 1 },
  }).reason, 'UTXO_MERKLE_PROOF_FIELDS_INVALID');
  assert.equal(verifyUtxoMerkleInclusionProof({
    ...base, proof: { block_height: 123, merkle: [sibling], pos: 3 },
  }).reason, 'UTXO_MERKLE_POSITION_EXCEEDS_PROOF_DEPTH');
  assert.equal(verifyUtxoMerkleInclusionProof({
    ...base, blockHeaderHex: header.toString('hex').slice(0, -2) + '01',
  }).reason, 'UTXO_BLOCK_HEADER_HASH_MISMATCH');
});

test('signed UTXO intent matches every serialized input/output and authorized change address', async () => {
  const { verifyBitcoinLikeSignedIntent } = await import('../src/lib/blockchain/utxo-withdrawal-validation');
  const payout = makeRawPayout('BTC');
  const changeAddress = address.toBase58Check(Buffer.alloc(20, 0x33), networks.bitcoin.pubKeyHash);
  const intent = {
    format_version: 1 as const,
    network: 'BTC' as const,
    destination_address: payout.destination,
    input_total_sat: '126000000',
    output_total_sat: '125500000',
    fee_sat: '500000',
    inputs: [{ txid: '55'.repeat(32), vout: '0', value_sat: '126000000' }],
    outputs: [
      { role: 'payout' as const, index: '0', address: payout.destination,
        script_hex: payout.tx.outs[0].script.toString('hex'), value_sat: '125000000' },
      { role: 'change' as const, index: '1', address: changeAddress,
        script_hex: payout.tx.outs[1].script.toString('hex'), value_sat: '500000' },
    ],
  };
  assert.deepEqual(
    verifyBitcoinLikeSignedIntent({
      rawTransactionHex: payout.rawHex,
      expectedTxHash: payout.txid,
      intent,
      expectedChangeAddress: changeAddress,
    }),
    { verified: true, txid: payout.txid, inputTotalSat: '126000000',
      outputTotalSat: '125500000', feeSat: '500000' },
  );
});

test('signed UTXO intent fails closed for changed input, unauthorized change and fee mismatch', async () => {
  const { verifyBitcoinLikeSignedIntent } = await import('../src/lib/blockchain/utxo-withdrawal-validation');
  const payout = makeRawPayout('BTC');
  const changeAddress = address.toBase58Check(Buffer.alloc(20, 0x33), networks.bitcoin.pubKeyHash);
  const intent = {
    format_version: 1 as const,
    network: 'BTC' as const,
    destination_address: payout.destination,
    input_total_sat: '126000000',
    output_total_sat: '125500000',
    fee_sat: '500000',
    inputs: [{ txid: '55'.repeat(32), vout: '0', value_sat: '126000000' }],
    outputs: [
      { role: 'payout' as const, index: '0', address: payout.destination,
        script_hex: payout.tx.outs[0].script.toString('hex'), value_sat: '125000000' },
      { role: 'change' as const, index: '1', address: changeAddress,
        script_hex: payout.tx.outs[1].script.toString('hex'), value_sat: '500000' },
    ],
  };
  assert.equal(verifyBitcoinLikeSignedIntent({
    rawTransactionHex: payout.rawHex, expectedTxHash: payout.txid,
    intent: { ...intent, inputs: [{ ...intent.inputs[0], txid: '66'.repeat(32) }] },
    expectedChangeAddress: changeAddress,
  }).reason, 'UTXO_SERIALIZED_INPUT_MISMATCH');
  assert.equal(verifyBitcoinLikeSignedIntent({
    rawTransactionHex: payout.rawHex, expectedTxHash: payout.txid,
    intent, expectedChangeAddress: null,
  }).reason, 'UTXO_CHANGE_ADDRESS_NOT_AUTHORIZED');
  assert.equal(verifyBitcoinLikeSignedIntent({
    rawTransactionHex: payout.rawHex, expectedTxHash: payout.txid,
    intent: { ...intent, fee_sat: '499999' }, expectedChangeAddress: changeAddress,
  }).reason, 'UTXO_SIGNED_INTENT_ACCOUNTING_MISMATCH');
});
