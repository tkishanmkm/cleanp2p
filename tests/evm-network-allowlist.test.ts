import assert from 'node:assert/strict';
import test from 'node:test';
import {
  getEvmProvider,
  getTokenContractAddress,
  getTokenDecimals,
  normalizeNetworkCode,
  SUPPORTED_EVM_CHAINS,
} from '../src/lib/blockchain/providers';
import { getUsdtConfig, USDT_CONFIGS } from '../src/lib/constants';

test('canonical aliases resolve only to the explicitly configured EVM networks', () => {
  assert.equal(normalizeNetworkCode('ETH'), 'ERC20');
  assert.equal(normalizeNetworkCode('ethereum'), 'ERC20');
  assert.equal(normalizeNetworkCode('BSC'), 'BEP20');
  assert.equal(normalizeNetworkCode('BNB'), 'BEP20');
  assert.equal(Object.hasOwn(SUPPORTED_EVM_CHAINS, 'ERC20'), true);
  assert.equal(Object.hasOwn(SUPPORTED_EVM_CHAINS, 'BEP20'), true);
  assert.equal(Object.getPrototypeOf(SUPPORTED_EVM_CHAINS), null);
});

test('inherited JavaScript object property names are not treated as network aliases', () => {
  for (const value of ['constructor', 'toString', 'hasOwnProperty', '__proto__']) {
    assert.equal(normalizeNetworkCode(value), value.toUpperCase());
  }
  assert.equal(SUPPORTED_EVM_CHAINS.constructor, undefined);
  assert.equal(SUPPORTED_EVM_CHAINS.toString, undefined);
  assert.equal(SUPPORTED_EVM_CHAINS.__proto__, undefined);
});

test('supported chain aliases still create their matching configured EVM providers', () => {
  const ethereum = getEvmProvider('ETH');
  const bsc = getEvmProvider('BSC');
  assert.equal(typeof ethereum.getNetwork, 'function');
  assert.equal(typeof bsc.getNetwork, 'function');
  ethereum.destroy();
  bsc.destroy();
});

test('unsupported networks never fall through to the default Ethereum RPC provider', () => {
  for (const value of ['BTC', 'LTC', 'TRC20', 'POLYGON', 'constructor', '__proto__', '']) {
    assert.throws(() => getEvmProvider(value), /Unsupported EVM network/);
  }
});

test('USDT contract and decimal resolution remains bound to the configured EVM chain', () => {
  assert.equal(getTokenDecimals('ERC20', 'USDT'), 6);
  assert.equal(getTokenDecimals('BEP20', 'USDT'), 18);
  assert.equal(getTokenContractAddress('ERC20', 'USDT'), '0xdAC17F958D2ee523a2206206994597C13D831ec7');
  assert.equal(getTokenContractAddress('BEP20', 'USDT'), '0x55d398326f99059fF775485246999027B3197955');
  assert.equal(getTokenContractAddress('constructor', 'USDT'), null);
});

test('USDT config resolution rejects inherited object keys and preserves canonical contracts', () => {
  assert.equal(Object.getPrototypeOf(USDT_CONFIGS), null);
  assert.deepEqual(getUsdtConfig('ETH'), getUsdtConfig('ERC20'));
  assert.deepEqual(getUsdtConfig('BSC'), getUsdtConfig('BEP20'));
  assert.deepEqual(getUsdtConfig('TRON'), getUsdtConfig('TRC20'));
  for (const network of ['constructor', 'toString', 'hasOwnProperty', '__proto__']) {
    assert.throws(() => getUsdtConfig(network), /Unsupported network for USDT/);
  }
});
