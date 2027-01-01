import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ethers } from 'ethers';
import { verifyEvmDepositEvidence } from '../src/lib/blockchain/verify-evm-deposit';
import { verifyEvmWithdrawalEvidence, getFinalizedEvmWithdrawalReceiptProof, ERC20_ABI } from '../src/lib/blockchain/providers';

const txHash = '0x' + 'a'.repeat(64);
const destination = '0x1111111111111111111111111111111111111111';
const sender = '0x2222222222222222222222222222222222222222';
const contract = '0xdac17f958d2ee523a2206206994597c13d831ec7';
const blockHash = '0x' + 'c'.repeat(64);
const topicAddress = (address: string) => ethers.zeroPadValue(address, 32);
const base = {
  network: 'ERC20' as const,
  chainId: 1n,
  txHash,
  destinationAddress: destination,
  expectedAmount: '12.5',
  outputIndex: 3,
  tokenContract: contract,
  transaction: { hash: txHash, from: sender, to: contract, blockNumber: 100, blockHash },
  receipt: {
    hash: txHash, status: 1, blockNumber: 100, blockHash,

    logs: [{
      address: contract,
      topics: [ethers.id('Transfer(address,address,uint256)'), topicAddress(sender), topicAddress(destination)],
      data: ethers.toBeHex(12_500_000n, 32),
      transactionHash: txHash,
      blockNumber: 100,
      blockHash,
      index: 3,
    }],
  },
  currentBlock: 111,
  canonicalBlockHash: blockHash,
};

test('verifies exact ERC20 transfer recipient, contract, amount and log index', () => {
  assert.deepEqual(verifyEvmDepositEvidence(base), {
    confirmations: 12, blockNumber: 100, blockHash, fromAddress: sender,
    fromAddresses: [sender], toAddresses: [destination],
    participantAddresses: [sender, destination], participantCoverageComplete: true,
  });
});

test('rejects EVM deposit evidence from the wrong chain or a mismatched transaction chain ID', () => {
  assert.equal(verifyEvmDepositEvidence({ ...base, chainId: 56n }), null);
  assert.equal(verifyEvmDepositEvidence({ ...base, transaction: { ...base.transaction, chainId: 56n } }), null);
  assert.equal(verifyEvmDepositEvidence({ ...base, network: 'BEP20', chainId: 1n }), null);
});

test('rejects EVM token transaction when recipient, amount, contract, or log index differs', () => {
  assert.equal(verifyEvmDepositEvidence({
    ...base,
    receipt: { ...base.receipt, logs: [{ ...base.receipt.logs[0], topics: [base.receipt.logs[0].topics[0], topicAddress(sender), topicAddress('0x3333333333333333333333333333333333333333')] }] },
  }), null);
  assert.equal(verifyEvmDepositEvidence({
    ...base,
    receipt: { ...base.receipt, logs: [{ ...base.receipt.logs[0], data: ethers.toBeHex(12_500_001n, 32) }] },
  }), null);
  assert.equal(verifyEvmDepositEvidence({ ...base, tokenContract: '0x4444444444444444444444444444444444444444' }), null);
  assert.equal(verifyEvmDepositEvidence({ ...base, outputIndex: 4 }), null);
});

test('rejects malformed or foreign receipt logs even when Transfer fields otherwise match', () => {
  const log = base.receipt.logs[0];
  assert.equal(verifyEvmDepositEvidence({
    ...base,
    receipt: { ...base.receipt, logs: [{ ...log, topics: [...log.topics, '0x' + '0'.repeat(64)] }] },
  }), null);
  assert.equal(verifyEvmDepositEvidence({
    ...base,
    receipt: { ...base.receipt, logs: [{ ...log, topics: [log.topics[0], '0x1234', log.topics[2]] }] },
  }), null);
  assert.equal(verifyEvmDepositEvidence({
    ...base,
    receipt: { ...base.receipt, logs: [{ ...log, transactionHash: '0x' + 'b'.repeat(64) }] },
  }), null);
  assert.equal(verifyEvmDepositEvidence({
    ...base,
    receipt: { ...base.receipt, logs: [{ ...log, blockHash: '0x' + 'd'.repeat(64) }] },
  }), null);
  assert.equal(verifyEvmDepositEvidence({
    ...base,
    receipt: { ...base.receipt, logs: [{ ...log, blockNumber: 101 }] },
  }), null);
  assert.equal(verifyEvmDepositEvidence({
    ...base,
    receipt: { ...base.receipt, logs: [{ ...log, removed: true }] },
  }), null);
});

test('rejects transaction hash, failed receipt and mismatched block identity', () => {
  assert.equal(verifyEvmDepositEvidence({ ...base, transaction: { ...base.transaction, hash: '0x' + 'b'.repeat(64) } }), null);
  assert.equal(verifyEvmDepositEvidence({ ...base, receipt: { ...base.receipt, status: 0 } }), null);
  assert.equal(verifyEvmDepositEvidence({ ...base, receipt: { ...base.receipt, blockNumber: 101 } }), null);
});

test('rejects orphaned EVM receipts whose block hash is not canonical', () => {
  assert.equal(verifyEvmDepositEvidence({
    ...base,
    canonicalBlockHash: '0x' + 'd'.repeat(64),
  }), null);
  assert.equal(verifyEvmDepositEvidence({
    ...base,
    transaction: { ...base.transaction, blockHash: '0x' + 'e'.repeat(64) },
  }), null);
});

test('native ETH deposits require exact recipient and wei amount', () => {
  const eth = {
    network: 'ETH' as const, chainId: 1n, txHash, destinationAddress: destination,
    expectedAmount: '0.25', outputIndex: 0,
    transaction: { hash: txHash, from: sender, to: destination, value: ethers.parseEther('0.25'), data: '0x', blockNumber: 100, blockHash },
    receipt: { hash: txHash, status: 1, blockNumber: 100, blockHash, logs: [] },
    currentBlock: 100,
    canonicalBlockHash: blockHash,
  };
  assert.equal(verifyEvmDepositEvidence(eth)?.confirmations, 1);
  assert.equal(verifyEvmDepositEvidence({ ...eth, transaction: { ...eth.transaction, value: ethers.parseEther('0.26') } }), null);
  assert.equal(verifyEvmDepositEvidence({ ...eth, transaction: { ...eth.transaction, to: sender } }), null);
});

test('EVM withdrawal evidence verifies chain, sender, token contract, exact recipient and amount in one receipt block', async () => {
  const iface = new ethers.Interface(ERC20_ABI);
  const encoded = iface.encodeEventLog(iface.getEvent('Transfer')!, [sender, destination, 12_500_000n]);
  const tx = { hash: txHash, chainId: 1n, from: sender, to: contract, value: 0n, data: '0xa9059cbb', blockNumber: 100, blockHash };
  const receipt = {
    hash: txHash, status: 1, blockNumber: 100, blockHash,
    logs: [{
      address: contract, topics: encoded.topics, data: encoded.data,
      transactionHash: txHash, blockNumber: 100, blockHash, index: 3, removed: false,
    }],
  };
  const provider: any = { getNetwork: async () => ({ chainId: 1n }), getTransaction: async () => tx, getTransactionReceipt: async () => receipt };
  const verified = await verifyEvmWithdrawalEvidence({ provider, txHash, network: 'ERC20', assetSymbol: 'USDT', destinationAddress: destination, amount: '12.5', expectedSender: sender });
  assert.equal(verified.verified, true);
  if (verified.verified) {
    assert.equal(verified.kind, 'erc20_transfer');
    assert.equal(verified.txHash, txHash);
    assert.equal(verified.blockNumber, 100);
    assert.equal(verified.blockHash, blockHash);
    assert.equal(verified.eventIndex, 3);
    assert.equal(verified.tokenContract?.toLowerCase(), contract.toLowerCase());
    assert.equal(verified.fromAddress.toLowerCase(), sender.toLowerCase());
    assert.equal(verified.toAddress.toLowerCase(), destination.toLowerCase());
    assert.equal(verified.amountUnits, '12500000');
  }

  const wrongRecipient = { ...receipt, logs: [{ ...receipt.logs[0], topics: iface.encodeEventLog(iface.getEvent('Transfer')!, [sender, '0x3333333333333333333333333333333333333333', 12_500_000n]).topics }] };
  provider.getTransactionReceipt = async () => wrongRecipient;
  assert.equal((await verifyEvmWithdrawalEvidence({ provider, txHash, network: 'ERC20', assetSymbol: 'USDT', destinationAddress: destination, amount: '12.5', expectedSender: sender })).verified, false);

  provider.getTransactionReceipt = async () => ({ ...receipt, hash: '0x' + 'b'.repeat(64) });
  assert.equal((await verifyEvmWithdrawalEvidence({ provider, txHash, network: 'ERC20', assetSymbol: 'USDT', destinationAddress: destination, amount: '12.5', expectedSender: sender })).reason, 'receipt_block_or_transaction_identity_mismatch');

  provider.getTransactionReceipt = async () => ({ ...receipt, logs: [{ ...receipt.logs[0], blockHash: '0x' + 'd'.repeat(64) }] });
  assert.equal((await verifyEvmWithdrawalEvidence({ provider, txHash, network: 'ERC20', assetSymbol: 'USDT', destinationAddress: destination, amount: '12.5', expectedSender: sender })).reason, 'receipt_log_identity_mismatch');

  provider.getTransactionReceipt = async () => receipt;
  provider.getTransaction = async () => ({ ...tx, blockHash: '0x' + 'd'.repeat(64) });
  assert.equal((await verifyEvmWithdrawalEvidence({ provider, txHash, network: 'ERC20', assetSymbol: 'USDT', destinationAddress: destination, amount: '12.5', expectedSender: sender })).reason, 'receipt_block_or_transaction_identity_mismatch');
  provider.getTransaction = async () => tx;
  provider.getNetwork = async () => ({ chainId: 56n });
  assert.equal((await verifyEvmWithdrawalEvidence({ provider, txHash, network: 'ERC20', assetSymbol: 'USDT', destinationAddress: destination, amount: '12.5', expectedSender: sender })).reason, 'provider_chain_id_mismatch');
  provider.getNetwork = async () => ({ chainId: 1n });
  assert.equal((await verifyEvmWithdrawalEvidence({ provider, txHash, network: 'ERC20', assetSymbol: 'USDT', destinationAddress: destination, amount: '12.5' })).reason, 'expected_hot_wallet_unavailable');
});

test('EVM native withdrawal evidence requires exact destination, value and receipt block identity', async () => {
  const nativeTx = { hash: txHash, chainId: 1n, from: sender, to: destination, value: ethers.parseEther('0.25'), data: '0x', blockNumber: 100, blockHash };
  const nativeReceipt = { hash: txHash, status: 1, blockNumber: 100, blockHash, logs: [] };
  const provider: any = { getNetwork: async () => ({ chainId: 1n }), getTransaction: async () => nativeTx, getTransactionReceipt: async () => nativeReceipt };
  const verified = await verifyEvmWithdrawalEvidence({ provider, txHash, network: 'ERC20', assetSymbol: 'ETH', destinationAddress: destination, amount: '0.25', expectedSender: sender });
  assert.equal(verified.verified, true);
  if (verified.verified) {
    assert.equal(verified.kind, 'native');
    assert.equal(verified.blockHash, blockHash);
    assert.equal(verified.blockNumber, 100);
    assert.equal(verified.amountUnits, ethers.parseEther('0.25').toString());
  }
  provider.getTransaction = async () => ({ ...nativeTx, value: ethers.parseEther('0.26') });
  assert.equal((await verifyEvmWithdrawalEvidence({ provider, txHash, network: 'ERC20', assetSymbol: 'ETH', destinationAddress: destination, amount: '0.25', expectedSender: sender })).reason, 'native_transfer_mismatch');
});


test('finalized EVM receipt proof binds transaction hash, canonical block hash and configured confirmation depth', async () => {
  const tx = {
    hash: txHash, chainId: 1n, from: sender, nonce: 7,
    gasPrice: 2n, blockNumber: 100, blockHash,
  };
  const receipt = {
    hash: txHash, status: 1, blockNumber: 100, blockHash,
    gasUsed: 21_000n, gasPrice: 2n,
  };
  const provider: any = {
    getNetwork: async () => ({ chainId: 1n }),
    getTransaction: async () => tx,
    getTransactionReceipt: async () => receipt,
    getBlockNumber: async () => 111,
    getBlock: async () => ({ hash: blockHash }),
  };

  const proof = await getFinalizedEvmWithdrawalReceiptProof({
    provider, txHash, network: 'ERC20', expectedSender: sender, expectedNonce: 7,
  });
  assert.equal(proof.verified, true);
  if (proof.verified) {
    assert.equal(proof.txHash, txHash);
    assert.equal(proof.blockNumber, 100);
    assert.equal(proof.blockHash, blockHash);
    assert.equal(proof.confirmations, 12);
    assert.equal(proof.receiptStatus, 1);
  }

  provider.getTransactionReceipt = async () => ({ ...receipt, hash: '0x' + 'b'.repeat(64) });
  assert.equal((await getFinalizedEvmWithdrawalReceiptProof({
    provider, txHash, network: 'ERC20', expectedSender: sender, expectedNonce: 7,
  })).reason, 'receipt_block_or_transaction_identity_mismatch');

  provider.getTransactionReceipt = async () => receipt;
  provider.getTransaction = async () => ({ ...tx, blockNumber: 99 });
  assert.equal((await getFinalizedEvmWithdrawalReceiptProof({
    provider, txHash, network: 'ERC20', expectedSender: sender, expectedNonce: 7,
  })).reason, 'receipt_block_or_transaction_identity_mismatch');

  provider.getTransaction = async () => tx;
  provider.getBlock = async () => ({ hash: '0x' + 'd'.repeat(64) });
  assert.equal((await getFinalizedEvmWithdrawalReceiptProof({
    provider, txHash, network: 'ERC20', expectedSender: sender, expectedNonce: 7,
  })).reason, 'receipt_block_not_canonical');

  provider.getBlock = async () => ({ hash: blockHash });
  provider.getBlockNumber = async () => 110;
  assert.equal((await getFinalizedEvmWithdrawalReceiptProof({
    provider, txHash, network: 'ERC20', expectedSender: sender, expectedNonce: 7,
  })).reason, 'receipt_finality_threshold_not_met');
});
