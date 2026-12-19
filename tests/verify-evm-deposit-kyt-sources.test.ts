import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ethers } from 'ethers';
import { verifyEvmDepositEvidence } from '../src/lib/blockchain/verify-evm-deposit';

const txHash = '0x' + 'a'.repeat(64);
const tokenSender = '0x2222222222222222222222222222222222222222';
const relayer = '0x3333333333333333333333333333333333333333';
const destination = '0x1111111111111111111111111111111111111111';
const contract = '0xdac17f958d2ee523a2206206994597c13d831ec7';
const blockHash = '0x' + 'c'.repeat(64);
const topicAddress = (address: string) => ethers.zeroPadValue(address, 32);

test('KYT source set includes both ERC20 Transfer sender and separate EVM transaction relayer', () => {
  const result = verifyEvmDepositEvidence({
    network: 'ERC20',
    chainId: 1n,
    txHash,
    destinationAddress: destination,
    expectedAmount: '12.5',
    outputIndex: 3,
    tokenContract: contract,
    transaction: {
      hash: txHash,
      from: relayer,
      to: contract,
      blockNumber: 100,
      blockHash,
    },
    receipt: {
      hash: txHash,
      status: 1,
      blockNumber: 100,
      blockHash,
      logs: [{
        address: contract,
        topics: [
          ethers.id('Transfer(address,address,uint256)'),
          topicAddress(tokenSender),
          topicAddress(destination),
        ],
        data: ethers.toBeHex(12_500_000n, 32),
        transactionHash: txHash,
        blockNumber: 100,
        blockHash,
        index: 3,
      }],
    },
    currentBlock: 111,
    canonicalBlockHash: blockHash,
  });

  assert.ok(result);
  assert.equal(result.fromAddress, tokenSender);
  assert.deepEqual(result.fromAddresses, [relayer, tokenSender]);
});
